/**
 * NYC ACRIS, unattended (DF-0R).
 *
 *   discover   five metadata reads (four relational tables + control codes)
 *   plan       release fingerprint vs the acquisition ledger: NOOP when this
 *              exact publication was already ingested
 *   preflight  disk, scratch and memory sized from the publisher's own row
 *              counts and measured bytes per row; refuse before a byte is read
 *   acquire    per table: reuse a retained export whose (rowsUpdatedAt,
 *              schema) is unchanged — incremental at table granularity — else
 *              stream the SODA3 export into the artifact store (sha256)
 *   consistency  the four tables must be one publication: no table moved
 *              while read, rowsUpdatedAt within one refresh window, the same
 *              maximum GOOD THROUGH DATE, and every child row's document has
 *              a Master row (orphans are measured and quarantined)
 *   derive     stage → prefix buckets → bounded sorts → document groups
 *   normalize  public instruments / lots / references; restricted parties
 *   activate   one instrument-plane generation per county, atomic per county
 *   link       every lot's BBL → the New York canonical property id, checked
 *              against the live NY property partitions (read-only)
 *   diff       document-level change detection against the previous generation
 *
 * Replay reads only retained artifacts, verified by sha256, and touches no
 * network: same bytes in, byte-identical generation digests out.
 */
import { access, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { ArchivedArtifact, StreamingArtifactStore } from '../../archive/artifact-store.ts';
import { commitDurable, type DurableStore } from '../../archive/durable-artifacts.ts';
import { fail } from '../../core/errors.ts';
import { canonicalJson, deterministicId, sha256 } from '../../core/hash.ts';
import type { Logger } from '../../core/logging.ts';
import { silentLogger } from '../../core/logging.ts';
import { countyPartition } from '../../canonical/partitions.ts';
import { createAcquisitionLedger } from '../../runtime/bulk-acquisition.ts';
import { preflightCapacity, assertCapacity, type CapacityProbe, type CapacityVerdict } from '../../runtime/capacity.ts';
import { createInstrumentStore, type InstrumentScopeManifest } from '../../runtime/instrument-store.ts';
import { createPartitionStore } from '../../runtime/partition-store.ts';
import { claimScratch } from '../../runtime/scratch.ts';
import { createRateLimiter } from '../../runtime/retry.ts';
import {
  checkSnapshotConsistency,
  countSocrataRows,
  downloadSocrataExport,
  downloadSocrataPaged,
  fetchViewMetadata,
  socrataReleaseFingerprint,
  SOCRATA_MIN_INTERVAL_MS,
  type SocrataDeps,
  type SocrataExport,
  type SocrataPagedExport,
  type SocrataRowCount,
  type SocrataViewMeta,
} from '../../runtime/socrata.ts';
import { createBucketSet, documentGroups, sortedJoinLines, stageTable, type TableStageStats } from './derive.ts';
import {
  ACRIS_NORMALIZATION_VERSION,
  ACRIS_SOURCE_ID,
  copiedPublicText,
  documentResolutionKeys,
  normalizeAcrisDocument,
  referenceResolutionKey,
  type AcrisReferenceResolution,
} from './normalize.ts';
import {
  ACRIS_ALL_TABLES,
  ACRIS_DOMAIN,
  ACRIS_RECORDING_COUNTIES,
  ACRIS_RELATIONAL_TABLES,
  ACRIS_SCHEMA_DIGEST,
  ACRIS_SCHEMA_VERSION,
  ACRIS_TABLES,
  assertHeader,
  headerForm,
  splitCsvRecord,
  type AcrisTableName,
} from './tables.ts';
import { ACRIS_DOC_TYPE_FAMILY } from './taxonomy.ts';

export const ACRIS_CONNECTOR_VERSION = 'nyc_acris_connector_1';
export const ACRIS_PARSER_VERSION = 'nyc_acris_parser_1';
export const ACRIS_MAPPING_ID = 'nyc_acris__nyc_recording_counties';

/** One publication refresh writes the four tables minutes apart (2026-11-10: 17:34–17:38). */
export const ACRIS_PUBLICATION_WINDOW_SECONDS = 6 * 3600;

/**
 * Measured bytes per row (DF-0R), from the pinned 2026-11-10 artifacts in the
 * form each table is acquired in: Master by export (2,014,945,250 B / 17,143,212
 * = 117.5), the rest by paged CSV, which carries `:id` (Legals 2,895,323,291 B /
 * 22,833,692 = 126.8; Parties 6,305,180,500 B / 46,772,868 = 134.8; References
 * 907,341,445 B / 8,766,106 = 103.5; Control Codes 13,587 B / 126 = 107.8). The
 * first plan, from 1,000-row export samples, put the total at 11.15 GB against
 * 12.12 GB measured; only the 10% margin covered it. Scratch is the gzip-1
 * buckets plus one bucket's sort spills (measured peak 3.12 GB, ≈ 0.26 of the
 * exports); outputs are gzip NDJSON. Rounded up.
 */
export const ACRIS_FOOTPRINT = {
  exportBytesPerRow: { master: 118, legals: 127, parties: 135, references: 104, control_codes: 108 } as Record<AcrisTableName, number>,
  bucketBytesPerExportByte: 0.35,
  /** One bucket's spills, worst case: the largest prefix bucket is < 6% of all rows. */
  sortSpillFraction: 0.06,
  /**
   * Measured at certification: 4,321,067,625 B of public plane, reference
   * resolutions included, for 17,143,212 Master rows (252 B).
   */
  outputBytesPerMasterRow: 280,
  /** Measured: 1,628,844,571 B / 46,772,868 Parties rows = 34.8 B. */
  restrictedBytesPerPartyRow: 45,
  /** Resolution keys (≈2.6 short lines per Master row, gzip-1) plus one bucket's spills. */
  resolveScratchBytesPerMasterRow: 60,
};

export type AcrisRelease = {
  readonly fingerprint: string;
  readonly referencePeriod: string;
  readonly tables: Readonly<Record<AcrisTableName, SocrataViewMeta>>;
};

export type AcrisTableAcquisition = {
  readonly table: AcrisTableName;
  readonly viewId: string;
  readonly url: string;
  readonly sha256: string;
  readonly byteLength: number;
  readonly storagePath: string;
  readonly rowsUpdatedAt: string;
  readonly columnsDigest: string;
  /** The metadata's cached count: advisory, it lags (sizes the preflight only). */
  readonly cachedRowCount: number | null;
  /**
   * The publisher's count(*) for the state that was read: same rowsUpdatedAt
   * and schema before and after the count, and — for a paged table — the same
   * truth timestamp the pages carried. Null when the table moved before it
   * could be counted. Reconciliation is against this, never the cache.
   */
  readonly publisherRowCount?: SocrataRowCount | null;
  readonly retrievedAt: string;
  /** REUSED: an unchanged table's retained export, not downloaded again. */
  readonly action: 'DOWNLOADED' | 'REUSED' | 'REPLAYED';
  readonly ms: number;
  readonly changedDuringRead: boolean;
  /** export: one SODA3 export; paged: SODA2 keyset pages (see socrata.ts). */
  readonly mode?: 'export' | 'paged';
  /**
   * The durable store's receipt for these bytes, recorded when the run that
   * acquired or reused them committed them (absent: no durable store was
   * configured). A replay under required durability insists on it, offline.
   */
  readonly durable?: { readonly key: string; readonly sha256: string } | null;
  /** Paged only: the X-SODA2-Truth-Last-Modified every page stated, and the page ledger. */
  readonly truthLastModified?: string | null;
  readonly pages?: readonly { readonly index: number; readonly rows: number; readonly bytes: number; readonly sha256: string; readonly lastId: string }[];
};

/** The pinned, repository-safe record of one release's bytes. */
export type AcrisReleaseManifest = {
  readonly sourceId: string;
  readonly fingerprint: string;
  readonly referencePeriod: string;
  readonly schemaVersion: string;
  readonly schemaDigest: string;
  readonly tables: Readonly<Record<AcrisTableName, AcrisTableAcquisition>>;
  readonly metadata: Readonly<Record<AcrisTableName, SocrataViewMeta>>;
};

export type AcrisLinkage = {
  readonly countyFips: string;
  readonly lotRows: number;
  readonly lotRowsWithBbl: number;
  readonly lotRowsInEstate: number;
  readonly distinctBbls: number;
  readonly distinctBblsInEstate: number;
  /** Condominium unit lots (lot ≥ 1001) are units, not the billing lots the parcel layer carries. */
  readonly condoUnitLotRows: number;
  readonly condoUnitLotRowsInEstate: number;
  readonly estatePropertyIds: number;
};

export type AcrisChangeSummary = {
  readonly countyFips: string;
  readonly previousGeneration: string | null;
  readonly newDocuments: number;
  readonly revisedDocuments: number;
  readonly unchangedDocuments: number;
  readonly removedDocuments: number;
};

export type AcrisRunReport = {
  readonly runId: string;
  readonly outcome: 'INGESTED' | 'NOOP_SAME_RELEASE' | 'DISCOVERED' | 'ACQUIRED' | 'REFUSED_INCONSISTENT_SNAPSHOT' | 'REFUSED_UNRECONCILED' | 'QUARANTINED_SCHEMA_DRIFT';
  readonly reason: string;
  readonly release: AcrisReleaseManifest | null;
  readonly consistency: {
    readonly consistent: boolean;
    readonly reasons: readonly string[];
    readonly updateSpreadSeconds: number;
    readonly maxGoodThroughByTable: Readonly<Record<string, string | null>>;
  } | null;
  readonly stage: Readonly<Record<string, Omit<TableStageStats, 'goodThroughHistogram'> & { goodThroughDistinct: number }>> | null;
  /**
   * Rows read per table against the publisher's count(*) for the same state.
   * Every relational table must reconcile exactly (difference 0), or the run
   * is refused. The metadata's cached count is reported beside it, unused.
   */
  readonly reconciliation: Readonly<Record<string, {
    readonly publisherCount: number | null;
    readonly countTruthLastModified: string | null;
    readonly cachedRowCount: number | null;
    readonly exportRows: number;
    readonly difference: number | null;
  }>> | null;
  readonly documents: {
    readonly groups: number;
    readonly emitted: number;
    readonly quarantined: Readonly<Record<string, number>>;
    readonly byFamily: Readonly<Record<string, number>>;
    readonly byCapability: Readonly<Record<string, number>>;
    readonly unmappedDocTypes: Readonly<Record<string, number>>;
    readonly byCounty: Readonly<Record<string, number>>;
    readonly lotRows: number;
    readonly partyRows: number;
    readonly referenceRows: number;
    readonly orphanChildRows: number;
  } | null;
  /**
   * Restricted-data audit over every emitted document, two independent tests.
   *
   * Sentinel (the proof): EVERY document with parties is normalized a second
   * time with every party column (name, address lines, city, state, zip,
   * country) replaced, and its public rows must be byte-identical. A public
   * field that depended on a party value in any way would differ.
   *
   * Search: each party value of 4+ characters is looked for in the document's
   * COPIED public fields (see ACRIS_PUBLIC_FIELD_ORIGIN). A hit must be
   * explained by the document's own public source columns (a lot's street
   * that is also an owner's mailing line); unexplained hits are leaks. Derived
   * fields (codes, dates, ids, digests) are not text a value could be copied
   * into; a short value that happens to occur inside one ("2019" in a date,
   * a vocabulary word) is counted as coincidental, visibly, not hidden.
   *
   * Both `leaks` and `sentinelLeaks` must be zero.
   */
  readonly leakAudit: {
    readonly documentsInspected: number;
    readonly partyValuesSearched: number;
    readonly foundInCopiedFields: number;
    readonly explainedByPublicColumns: number;
    readonly leaks: number;
    readonly coincidentalInDerivedFields: number;
    readonly sentinelDocuments: number;
    readonly sentinelLeaks: number;
  } | null;
  /** Durable commits of the exports, by table; null when no durable store is configured (or on replay). */
  readonly durable: Readonly<Record<string, { readonly sha256: string; readonly key: string; readonly created: boolean } | { readonly failed: string }>> | null;
  /** Reference resolution: counts by method and state; satisfactions by target family. */
  readonly referenceResolution: {
    readonly references: number;
    readonly byMethod: Readonly<Record<string, Readonly<Record<string, number>>>>;
    readonly byType: Readonly<Record<string, Readonly<Record<string, number>>>>;
    readonly satisfiesResolvedByTargetFamily: Readonly<Record<string, number>>;
  } | null;
  readonly controlCodes: { readonly published: number; readonly mapped: number; readonly unmappedPublished: readonly string[] } | null;
  readonly generation: string | null;
  readonly manifests: readonly InstrumentScopeManifest[];
  /** Order-independent digest over every county's output digest: the run's determinism fingerprint. */
  readonly outputDigest: string | null;
  readonly linkage: readonly AcrisLinkage[];
  readonly changes: readonly AcrisChangeSummary[];
  readonly capacity: CapacityVerdict | null;
  readonly timings: Readonly<Record<string, number>>;
  readonly memory: { readonly peakHeapBytes: number; readonly peakRssBytes: number };
};

export type AcrisPipelineOptions = {
  readonly varRoot: string;
  readonly artifactStore: StreamingArtifactStore;
  /**
   * The durable artifact store, from DF_ARTIFACT_* (null: none configured).
   * When present, every acquired export is committed there, re-read and
   * re-hashed, BEFORE anything is derived or activated. With `required` (the
   * S3 default) a failed commit fails the run: nothing is activated on bytes
   * that are only in the workspace. A replay reads; it never writes there.
   */
  readonly durable?: DurableStore | null;
  readonly logger?: Logger;
  readonly now?: () => string;
  readonly http?: SocrataDeps;
  readonly mode?: 'scheduled' | 'force';
  readonly discoverOnly?: boolean;
  /**
   * Acquire and pin the exports, check the metadata half of snapshot
   * consistency, and stop. Nothing is derived or activated and the release is
   * NOT marked ingested; the next run reuses the pinned exports by sha256.
   */
  readonly acquireOnly?: boolean;
  /** Tables downloaded at once (default 2: one request in flight per table). */
  readonly acquisitionConcurrency?: number;
  /** Network-off: rebuild from a pinned release manifest's retained artifacts. */
  readonly replayManifest?: AcrisReleaseManifest;
  /** Lines per sort chunk; bounds heap, never changes output. */
  readonly sortChunkLines?: number;
  /** Characters per sort chunk (default 64 Mi). */
  readonly sortChunkChars?: number;
  readonly capacityProbe?: CapacityProbe;
  /** Injected discovery (tests). */
  readonly discovered?: AcrisRelease;
  /** Generation name override (replay into a separate root keeps the original's). */
  readonly generationSuffix?: string;
};

function referencePeriodOf(tables: Readonly<Record<AcrisTableName, SocrataViewMeta>>): string {
  // The latest rows update among the relational tables, as a date: the publisher's refresh.
  const latest = ACRIS_RELATIONAL_TABLES.map((t) => tables[t].rowsUpdatedAt).sort().at(-1) as string;
  return latest.slice(0, 10);
}

function isPaged(e: SocrataExport | SocrataPagedExport): e is SocrataPagedExport {
  return (e as SocrataPagedExport).mode === 'paged';
}

/**
 * The run's Socrata dependencies with ONE rate limiter shared by every request
 * of the run (discovery, metadata, counts, exports, pages). Without it each
 * request made its own limiter, whose first acquire never waits, so sequential
 * metadata requests went back to back instead of a second apart.
 */
export function withSharedRateLimiter(http: SocrataDeps): SocrataDeps {
  return http.rateLimiter !== undefined ? http : {
    ...http,
    rateLimiter: createRateLimiter(SOCRATA_MIN_INTERVAL_MS, { ...(http.sleep ? { sleep: http.sleep } : {}), ...(http.now ? { now: http.now } : {}) }),
  };
}

export async function discoverAcris(httpIn: SocrataDeps = {}): Promise<AcrisRelease> {
  const http = withSharedRateLimiter(httpIn);
  const tables = {} as Record<AcrisTableName, SocrataViewMeta>;
  for (const t of ACRIS_ALL_TABLES) tables[t] = await fetchViewMetadata(ACRIS_DOMAIN, ACRIS_TABLES[t].viewId, http);
  return { fingerprint: socrataReleaseFingerprint(Object.values(tables)), referencePeriod: referencePeriodOf(tables), tables };
}

/** Pinned release manifests live beside the ledger; reused tables are found here. */
function releaseManifestPath(varRoot: string, fingerprint: string): string {
  return join(varRoot, 'acquisition', ACRIS_SOURCE_ID, `release-${fingerprint}.json`);
}

/**
 * Every table export pinned on this worker: from complete release manifests,
 * and from per-table pins written the moment a table's sha256 is known — so a
 * run interrupted after two tables resumes without downloading them again.
 */
/** Runs `fn` over `items` with at most `limit` in flight; rejects on the first failure after in-flight work settles. */
async function withConcurrency<T>(items: readonly T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  if (!Number.isInteger(limit) || limit < 1) fail('CONFIG', `acquisition concurrency must be a positive integer, got ${limit}`);
  let next = 0;
  let failure: unknown = null;
  const worker = async (): Promise<void> => {
    while (failure === null && next < items.length) {
      const item = items[next++] as T;
      try { await fn(item); } catch (e) { if (failure === null) failure = e; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (failure !== null) throw failure;
}

async function previousAcquisitions(varRoot: string): Promise<readonly AcrisTableAcquisition[]> {
  const dir = join(varRoot, 'acquisition', ACRIS_SOURCE_ID);
  const names = (await readdir(dir).catch(() => [] as string[])).sort();
  const out: AcrisTableAcquisition[] = [];
  for (const n of names) {
    if (/^release-[0-9a-f]{64}\.json$/.test(n)) {
      out.push(...Object.values((JSON.parse(await readFile(join(dir, n), 'utf8')) as AcrisReleaseManifest).tables));
    } else if (/^table-[a-z0-9-]+-[0-9a-f]{64}\.json$/.test(n)) {
      out.push(JSON.parse(await readFile(join(dir, n), 'utf8')) as AcrisTableAcquisition);
    }
  }
  return out;
}

/** Deterministic over the release, the five artifacts and every version that shapes the output. */
export function acrisRunId(fingerprint: string, tables: Readonly<Record<AcrisTableName, { readonly sha256: string }>>): string {
  return deterministicId('run', ACRIS_SOURCE_ID, fingerprint,
    ...ACRIS_ALL_TABLES.map((t) => tables[t].sha256),
    ACRIS_CONNECTOR_VERSION, ACRIS_PARSER_VERSION, ACRIS_NORMALIZATION_VERSION, ACRIS_SCHEMA_VERSION);
}

async function readPinnedRelease(varRoot: string, fingerprint: string): Promise<AcrisReleaseManifest | null> {
  const text = await readFile(releaseManifestPath(varRoot, fingerprint), 'utf8').catch(() => null);
  return text === null ? null : (JSON.parse(text) as AcrisReleaseManifest);
}

async function pinTable(varRoot: string, a: AcrisTableAcquisition): Promise<void> {
  const dir = join(varRoot, 'acquisition', ACRIS_SOURCE_ID);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(join(dir, `table-${a.viewId}-${a.sha256}.json`), `${canonicalJson(a)}\n`, { mode: 0o600 });
}

export function acrisCapacityPlan(release: AcrisRelease): { exportBytes: number; exportBytesByTable: Record<AcrisTableName, number>; scratchBytes: number; outputBytes: number; restrictedBytes: number } {
  const f = ACRIS_FOOTPRINT;
  let exportBytes = 0;
  const exportBytesByTable = {} as Record<AcrisTableName, number>;
  for (const t of ACRIS_ALL_TABLES) {
    exportBytesByTable[t] = Math.ceil((release.tables[t].cachedRowCount ?? 0) * f.exportBytesPerRow[t]);
    exportBytes += (release.tables[t].cachedRowCount ?? 0) * f.exportBytesPerRow[t];
  }
  const buckets = exportBytes * f.bucketBytesPerExportByte;
  const scratchBytes = Math.ceil(buckets + exportBytes * f.sortSpillFraction + (release.tables.master.cachedRowCount ?? 0) * f.resolveScratchBytesPerMasterRow);
  const outputBytes = (release.tables.master.cachedRowCount ?? 0) * f.outputBytesPerMasterRow;
  const restrictedBytes = (release.tables.parties.cachedRowCount ?? 0) * f.restrictedBytesPerPartyRow;
  return { exportBytes: Math.ceil(exportBytes), exportBytesByTable, scratchBytes, outputBytes, restrictedBytes };
}

function peakTracker() {
  let heap = 0; let rss = 0;
  const sample = () => { const m = process.memoryUsage(); heap = Math.max(heap, m.heapUsed); rss = Math.max(rss, m.rss); };
  const timer = setInterval(sample, 1000);
  timer.unref();
  return { sample, stop: () => { clearInterval(timer); sample(); return { peakHeapBytes: heap, peakRssBytes: rss }; } };
}

export async function runAcrisPipeline(options: AcrisPipelineOptions): Promise<AcrisRunReport> {
  const logger = options.logger ?? silentLogger();
  const now = options.now ?? (() => new Date().toISOString());
  const http = withSharedRateLimiter(options.http ?? {});
  const timings: Record<string, number> = {};
  const mem = peakTracker();
  const time = async <T>(label: string, f: () => Promise<T>): Promise<T> => {
    const t0 = Date.now();
    try { return await f(); } finally { timings[label] = (timings[label] ?? 0) + (Date.now() - t0); }
  };
  let durable: Record<string, { sha256: string; key: string; created: boolean } | { failed: string }> | null = null;
  const empty = (outcome: AcrisRunReport['outcome'], reason: string, release: AcrisReleaseManifest | null = null, capacity: CapacityVerdict | null = null): AcrisRunReport => ({
    runId: '', outcome, reason, release, consistency: null, stage: null, reconciliation: null, documents: null, leakAudit: null, durable, referenceResolution: null, controlCodes: null,
    generation: null, manifests: [], outputDigest: null, linkage: [], changes: [], capacity, timings, memory: mem.stop(),
  });

  // --- discover ------------------------------------------------------------
  const replay = options.replayManifest ?? null;
  const release: AcrisRelease = replay !== null
    ? { fingerprint: replay.fingerprint, referencePeriod: replay.referencePeriod, tables: replay.metadata }
    : options.discovered ?? await time('discover', () => discoverAcris(http));
  logger.info('acris.discovered', { fingerprint: release.fingerprint, referencePeriod: release.referencePeriod });

  // --- plan ----------------------------------------------------------------
  const ledger = createAcquisitionLedger(options.varRoot, ACRIS_SOURCE_ID);
  if (replay === null && options.mode !== 'force') {
    const done = await ledger.completedFor(release.fingerprint);
    if (done !== null) {
      // Same publication — but was it derived by this code? The run id covers
      // the connector, parser, normalization and schema versions, so a release
      // ingested by an older normalization is re-derived from its pinned
      // exports (no download), not skipped forever.
      const pinned = await readPinnedRelease(options.varRoot, release.fingerprint);
      const current = pinned === null ? null : acrisRunId(release.fingerprint, pinned.tables);
      if (current === null || current === done.runId) {
        // The ledger says it was ingested; the live state must still say so. A
        // replay of an older release into this var root activates that release
        // without touching the ledger, and a NOOP would then leave it live.
        const liveStore = createInstrumentStore(options.varRoot, ACRIS_SOURCE_ID);
        const stale: string[] = [];
        for (const f of ACRIS_RECORDING_COUNTIES) {
          const m = await liveStore.manifest(`us-county-${f}`);
          if (m === null || m.runId !== done.runId || m.releaseFingerprint !== release.fingerprint) stale.push(f);
        }
        if (stale.length === 0) {
          return empty('NOOP_SAME_RELEASE', `release ${release.referencePeriod} (${release.fingerprint.slice(0, 12)}) already ingested by run ${done.runId ?? '?'}`);
        }
        logger.info('acris.rederive', { fingerprint: release.fingerprint, previousRunId: done.runId, runId: current, reason: `the live generation of ${stale.join(', ')} is not this release's run`, counties: stale });
      } else {
        logger.info('acris.rederive', { fingerprint: release.fingerprint, previousRunId: done.runId, runId: current, reason: 'versions changed since this release was ingested' });
      }
    }
  }
  if (options.discoverOnly === true) return empty('DISCOVERED', `release ${release.referencePeriod} would be acquired`);

  // --- preflight -----------------------------------------------------------
  // Exports are charged only for tables that must be acquired: a table whose
  // pinned artifact is retained at its recorded size is reused (and verified
  // by sha256 before use), so it needs no new space. An acquire-only run
  // derives nothing, so it is charged no scratch and no outputs.
  const plan = acrisCapacityPlan(release);
  const prior = replay === null ? await previousAcquisitions(options.varRoot) : [];
  const reusableOf = (t: AcrisTableName): AcrisTableAcquisition | undefined => {
    const meta = release.tables[t];
    return prior.find((a) => a.viewId === meta.viewId && a.rowsUpdatedAt === meta.rowsUpdatedAt && a.columnsDigest === meta.columnsDigest && !a.changedDuringRead);
  };
  const retained = new Set<AcrisTableName>();
  if (replay === null) {
    for (const t of ACRIS_ALL_TABLES) {
      const r = reusableOf(t);
      if (r === undefined) continue;
      const size = await stat(options.artifactStore.localPath(r)).then((st) => st.size, () => -1);
      if (size === r.byteLength) retained.add(t);
    }
  }
  const deriving = options.acquireOnly !== true;
  const exportsToAcquire = replay !== null ? 0 : ACRIS_ALL_TABLES.filter((t) => !retained.has(t)).reduce((n, t) => n + plan.exportBytesByTable[t], 0);
  const capacity = await preflightCapacity(options.varRoot, {
    label: `nyc_acris ${release.referencePeriod}`,
    durable: { exports: exportsToAcquire, instrumentPlane: deriving ? plan.outputBytes : 0, restrictedPlane: deriving ? plan.restrictedBytes : 0 },
    scratch: deriving ? plan.scratchBytes : 0,
  }, options.capacityProbe ? { probe: options.capacityProbe } : {});
  logger.info('capacity.preflight', { ok: capacity.ok, reasons: capacity.reasons, plan, retainedExports: [...retained], exportsToAcquire, deriving });
  assertCapacity(capacity);

  // --- acquire -------------------------------------------------------------
  const acquired = {} as Record<AcrisTableName, AcrisTableAcquisition>;
  const exportsForConsistency: { table: AcrisTableName; before: SocrataViewMeta; after: SocrataViewMeta; changedDuringRead: boolean }[] = [];
  const consistencyOf = {} as Record<AcrisTableName, (typeof exportsForConsistency)[number]>;
  // count(*) for exactly the state that was read, or null if it moved.
  const authoritativeCount = async (t: AcrisTableName, meta: SocrataViewMeta, readTruth: string | null): Promise<SocrataRowCount | null> => {
    const c = await countSocrataRows(meta, http);
    const after = await fetchViewMetadata(meta.domain, meta.viewId, http);
    const moved = after.rowsUpdatedAt !== meta.rowsUpdatedAt || after.columnsDigest !== meta.columnsDigest
      || (readTruth !== null && c.truthLastModified !== readTruth);
    if (moved) {
      logger.warn('acris.count_moved', { table: t, countTruth: c.truthLastModified, readTruth, rowsUpdatedAt: meta.rowsUpdatedAt, afterRowsUpdatedAt: after.rowsUpdatedAt });
      return null;
    }
    logger.info('acris.table_counted', { table: t, count: c.count, truth: c.truthLastModified, cachedRowCount: meta.cachedRowCount });
    return c;
  };
  const acquireOne = async (t: AcrisTableName): Promise<void> => {
    const meta = release.tables[t];
    if (replay !== null) {
      const pinned = replay.tables[t];
      await options.artifactStore.verify({ storagePath: pinned.storagePath, sha256: pinned.sha256 });
      acquired[t] = { ...pinned, action: 'REPLAYED', ms: 0 };
      consistencyOf[t] = { table: t, before: meta, after: meta, changedDuringRead: pinned.changedDuringRead };
      return;
    }
    const reusable = reusableOf(t);
    if (reusable !== undefined) {
      const ok = await options.artifactStore.verify({ storagePath: reusable.storagePath, sha256: reusable.sha256 }).then(() => true, () => false);
      if (!ok && retained.has(t)) {
        // Budgeted as retained, but the bytes failed verification: it must be
        // downloaded after all, so its space is checked before it is.
        logger.warn('acris.retained_export_failed_verification', { table: t, sha256: reusable.sha256 });
        assertCapacity(await preflightCapacity(options.varRoot, {
          label: `nyc_acris ${release.referencePeriod} (re-acquire ${t})`,
          durable: { exports: plan.exportBytesByTable[t] },
          scratch: 0,
        }, options.capacityProbe ? { probe: options.capacityProbe } : {}));
      }
      if (ok) {
        // A pin from before counts were recorded is counted now, against the
        // same state, and re-pinned: the bytes are not downloaded again.
        let record = reusable;
        if (record.publisherRowCount == null) {
          record = { ...record, publisherRowCount: await authoritativeCount(t, meta, record.truthLastModified ?? null) };
          await pinTable(options.varRoot, record);
        }
        acquired[t] = { ...record, action: 'REUSED', ms: 0 };
        consistencyOf[t] = { table: t, before: meta, after: meta, changedDuringRead: false };
        logger.info('acris.table_reused', { table: t, sha256: reusable.sha256 });
        return;
      }
    }
    const retrievedAt = now();
    const download = ACRIS_TABLES[t].acquisition === 'paged' ? downloadSocrataPaged : downloadSocrataExport;
    const ex = await time(`acquire.${t}`, () => download(meta, options.artifactStore, {
      sourceAuthority: 'New York City Department of Finance, Office of the City Register',
      sourceProgram: 'ACRIS on NYC Open Data',
      sourceFamily: 'recorder_open_data',
      sourceId: ACRIS_SOURCE_ID,
      releaseId: `${ACRIS_SOURCE_ID}__${release.referencePeriod}__${t}`,
      referencePeriod: release.referencePeriod,
      originalFilename: `${ACRIS_TABLES[t].viewId}.csv`,
      retrievedAt,
      effectiveAt: meta.rowsUpdatedAt,
      jurisdictionIds: ACRIS_RECORDING_COUNTIES.map((f) => `us-county-${f}`),
      access: {
        accessType: 'api', automationStatus: 'sanctioned', termsStatus: 'reviewed_open',
        licenseStatus: 'open_no_restrictions_stated',
        // Parties name people and carry their addresses: the artifact is restricted as a whole.
        carriesRestrictedContact: t === 'parties',
      },
    }, http));
    const publisherRowCount = ex.changedDuringRead ? null : await authoritativeCount(t, ex.after, isPaged(ex) ? ex.truthLastModified : null);
    acquired[t] = {
      table: t, viewId: meta.viewId, url: ex.url, sha256: ex.artifact.sha256, byteLength: ex.artifact.byteLength,
      storagePath: ex.artifact.storagePath, rowsUpdatedAt: ex.after.rowsUpdatedAt, columnsDigest: ex.after.columnsDigest,
      cachedRowCount: ex.after.cachedRowCount, publisherRowCount, retrievedAt, action: 'DOWNLOADED', ms: ex.ms, changedDuringRead: ex.changedDuringRead,
      mode: ACRIS_TABLES[t].acquisition,
      ...(isPaged(ex) ? { truthLastModified: ex.truthLastModified, pages: ex.pages } : {}),
    };
    consistencyOf[t] = { table: t, before: ex.before, after: ex.after, changedDuringRead: ex.changedDuringRead };
    await pinTable(options.varRoot, acquired[t]);
    logger.info('acris.table_acquired', { table: t, bytes: ex.byteLength, ms: ex.ms, changedDuringRead: ex.changedDuringRead });
  };
  // Tables are independent downloads; at most `acquisitionConcurrency` (default
  // 2) run at once, so the portal sees at most that many requests in flight.
  // Results are collected per table and read back in table order.
  await withConcurrency(ACRIS_ALL_TABLES, options.acquisitionConcurrency ?? 2, acquireOne);
  for (const t of ACRIS_ALL_TABLES) exportsForConsistency.push(consistencyOf[t]);
  // --- durable commit: raw exports before anything derived --------------------
  if (options.durable && replay === null) {
    durable = {};
    for (const t of ACRIS_ALL_TABLES) {
      const a = acquired[t];
      const t0 = Date.now();
      try {
        const retrieval = JSON.parse(await readFile(join(dirname(options.artifactStore.localPath(a)), 'manifest.json'), 'utf8')) as ArchivedArtifact['manifest'];
        const c = await commitDurable(options.durable, options.artifactStore, {
          artifactId: `artifact_${a.sha256}`, sha256: a.sha256, byteLength: a.byteLength, storagePath: a.storagePath,
          manifestPath: join(dirname(a.storagePath), 'manifest.json'), created: false, manifest: retrieval,
        } as ArchivedArtifact, { role: 'publisher_raw', contentType: 'text/csv' });
        durable[t] = { sha256: c.sha256, key: c.key, created: c.created };
        // A receipt only from a durable backend: a disposable local store can
        // accept the commit, and its receipt must never satisfy a replay
        // under required durability.
        if (options.durable.backend.describe().durable) acquired[t] = { ...acquired[t], durable: { key: c.key, sha256: c.sha256 } };
        logger.info('acris.durable', { table: t, sha256: c.sha256, created: c.created, ms: Date.now() - t0 });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (options.durable.required) throw error;
        durable[t] = { failed: message };
        logger.warn('acris.durable_commit_failed', { table: t, message });
      }
    }
  }

  // A replay commits nothing (it reads); under required durability it may only
  // activate bytes whose durable commit the pinned manifest records. Checked
  // offline, so a network-off replay stays possible.
  if (replay !== null && options.durable?.required === true) {
    const missing = ACRIS_ALL_TABLES.filter((t) => replay.tables[t].durable?.sha256 !== replay.tables[t].sha256);
    if (missing.length > 0) {
      fail('CONFIG', `replay under DF_ARTIFACT_DURABILITY=required: no durable commit is recorded for ${missing.join(', ')} in the pinned manifest`, {
        remedy: 'with the durable store configured, run `df acris run --force`: it commits the retained exports and pins a release manifest carrying their receipts; replay that manifest',
      });
    }
  }

  const manifest: AcrisReleaseManifest = {
    sourceId: ACRIS_SOURCE_ID, fingerprint: release.fingerprint, referencePeriod: release.referencePeriod,
    schemaVersion: ACRIS_SCHEMA_VERSION, schemaDigest: ACRIS_SCHEMA_DIGEST, tables: acquired, metadata: release.tables,
  };
  if (replay === null) {
    await mkdir(join(options.varRoot, 'acquisition', ACRIS_SOURCE_ID), { recursive: true, mode: 0o700 });
    await writeFile(releaseManifestPath(options.varRoot, release.fingerprint), `${canonicalJson(manifest)}\n`, { mode: 0o600 });
  }

  // --- consistency (metadata half) -------------------------------------------
  // The control-code table is a code list on its own refresh schedule; the
  // four relational tables are the publication that must be one snapshot.
  const metaConsistency = checkSnapshotConsistency(
    exportsForConsistency.filter((e) => e.table !== 'control_codes'),
    ACRIS_PUBLICATION_WINDOW_SECONDS,
  );
  if (!metaConsistency.consistent) {
    const r = empty('REFUSED_INCONSISTENT_SNAPSHOT', metaConsistency.reasons.join('; '), manifest, capacity);
    return { ...r, consistency: { ...metaConsistency, maxGoodThroughByTable: {} } };
  }

  if (options.acquireOnly === true) {
    return { ...empty('ACQUIRED', `release ${release.referencePeriod} acquired and pinned; not derived`, manifest, capacity), consistency: { ...metaConsistency, maxGoodThroughByTable: {} } };
  }

  const runId = acrisRunId(release.fingerprint, acquired);
  const baseGeneration = `gen-${runId.replace(/^run_/, '').slice(0, 24)}`;
  // The generation name is RESERVED (an exclusive mkdir in every county)
  // before anything is staged: two runs can never pick the same free name and
  // write into each other's files. A forced re-derivation of the same run id
  // never touches the generation CURRENT may point at; it takes the next free
  // name. Output digests cover content only, so the name never changes a digest.
  const scopes = ACRIS_RECORDING_COUNTIES.map((f) => `us-county-${f}`);
  const genStore = createInstrumentStore(options.varRoot, ACRIS_SOURCE_ID);
  let generation = `${baseGeneration}${options.generationSuffix ?? ''}`;
  if (options.generationSuffix !== undefined) {
    if (!(await genStore.reserve(generation, scopes))) fail('CONFIG', `generation ${generation} already exists`);
  } else {
    for (let n = 2; !(await genStore.reserve(generation, scopes)); n++) generation = `${baseGeneration}-r${n}`;
  }
  let activated = false;

  const scratch = await claimScratch(options.varRoot, 'acris').catch(async (e: unknown) => { await genStore.release(generation, scopes); throw e; });
  try {
    // --- control codes: the taxonomy must cover what the publisher defines ---
    const codes: string[] = [];
    let codeHeader = true;
    for await (const line of options.artifactStore.readLinesVerified({ storagePath: acquired.control_codes.storagePath, sha256: acquired.control_codes.sha256 })) {
      const cells = splitCsvRecord(line);
      if (cells === null) fail('PARSE', 'control codes: multi-line record');
      if (codeHeader) {
        codeHeader = false;
        // Either form: the export's display names, or the paged field names plus :id.
        if (headerForm(ACRIS_TABLES.control_codes, cells) === null) {
          return { ...empty('QUARANTINED_SCHEMA_DRIFT', assertHeader(ACRIS_TABLES.control_codes, cells).join('; '), manifest, capacity), runId };
        }
        continue;
      }
      codes.push((cells[1] ?? '').trim());
    }
    const unmappedPublished = codes.filter((c) => ACRIS_DOC_TYPE_FAMILY[c] === undefined).sort();
    const controlCodes = { published: codes.length, mapped: codes.length - unmappedPublished.length, unmappedPublished };

    // --- stage ----------------------------------------------------------------
    const buckets = await createBucketSet(join(scratch, 'buckets'));
    const stage: Record<string, TableStageStats> = {};
    for (const t of ACRIS_RELATIONAL_TABLES) {
      const a = acquired[t];
      stage[t] = await time(`stage.${t}`, () => stageTable(t as Exclude<AcrisTableName, 'control_codes'>,
        options.artifactStore.readLinesVerified({ storagePath: a.storagePath, sha256: a.sha256 }, { keepEmpty: true }),
        (documentId, line) => buckets.write(documentId, line)));
      mem.sample();
      if (stage[t]!.headerDrift.length > 0) {
        await buckets.close();
        return { ...empty('QUARANTINED_SCHEMA_DRIFT', stage[t]!.headerDrift.join('; '), manifest, capacity), runId };
      }
      logger.info('acris.table_staged', { table: t, rows: stage[t]!.rows, quarantined: stage[t]!.quarantined });
    }
    await buckets.close();

    // --- consistency (content half) --------------------------------------------
    const maxGoodThroughByTable = Object.fromEntries(ACRIS_RELATIONAL_TABLES.map((t) => [t, stage[t]!.maxGoodThrough]));
    const distinctMax = new Set(Object.values(maxGoodThroughByTable));
    const contentReasons = distinctMax.size === 1 ? [] : [`tables disagree on their latest GOOD THROUGH DATE: ${canonicalJson(maxGoodThroughByTable)}`];
    const consistency = { consistent: contentReasons.length === 0, reasons: [...metaConsistency.reasons, ...contentReasons], updateSpreadSeconds: metaConsistency.updateSpreadSeconds, maxGoodThroughByTable };
    const stageReport = Object.fromEntries(Object.entries(stage).map(([k, v]) => {
      const { goodThroughHistogram, ...rest } = v;
      return [k, { ...rest, goodThroughDistinct: Object.keys(goodThroughHistogram).length }];
    }));
    const reconciliation = Object.fromEntries(ACRIS_RELATIONAL_TABLES.map((t) => {
      const c = acquired[t].publisherRowCount ?? null;
      return [t, {
        publisherCount: c?.count ?? null, countTruthLastModified: c?.truthLastModified ?? null, cachedRowCount: acquired[t].cachedRowCount,
        exportRows: stage[t]!.rows, difference: c === null ? null : stage[t]!.rows - c.count,
      }];
    }));
    if (!consistency.consistent) {
      return { ...empty('REFUSED_INCONSISTENT_SNAPSHOT', consistency.reasons.join('; '), manifest, capacity), runId, consistency, stage: stageReport, reconciliation };
    }
    const unreconciled = ACRIS_RELATIONAL_TABLES.filter((t) => reconciliation[t]!.difference !== 0)
      .map((t) => (reconciliation[t]!.difference === null ? `${t}: no publisher count(*) for the state read` : `${t}: read ${reconciliation[t]!.exportRows} rows, publisher count(*) ${reconciliation[t]!.publisherCount}`));
    if (unreconciled.length > 0) {
      return { ...empty('REFUSED_UNRECONCILED', unreconciled.join('; '), manifest, capacity), runId, consistency, stage: stageReport, reconciliation };
    }

    // --- join + normalize + write ------------------------------------------------
    const store = createInstrumentStore(options.varRoot, ACRIS_SOURCE_ID);
    const writer = await store.begin(generation);
    const counts = {
      groups: 0, emitted: 0, quarantined: {} as Record<string, number>, byFamily: {} as Record<string, number>,
      byCapability: {} as Record<string, number>, unmappedDocTypes: {} as Record<string, number>, byCounty: {} as Record<string, number>,
      lotRows: 0, partyRows: 0, referenceRows: 0, orphanChildRows: 0,
    };
    const bump = (o: Record<string, number>, k: string, n = 1): void => { o[k] = (o[k] ?? 0) + n; };
    const audit = { documentsInspected: 0, partyValuesSearched: 0, foundInCopiedFields: 0, explainedByPublicColumns: 0, leaks: 0, coincidentalInDerivedFields: 0, sentinelDocuments: 0, sentinelLeaks: 0 };
    // Resolution keys: every document's (D_/C_/R_) keys, every reference's
    // one key. Bucketed by six key characters (D_2019, C_2019, R_3_19…), so
    // each bucket sorts in a few chunks. No party value is ever written here.
    const resolveBuckets = await createBucketSet(join(scratch, 'resolve'), 6);
    const resolution = { references: 0, byMethod: {} as Record<string, Record<string, number>>, byType: {} as Record<string, Record<string, number>>, satisfiesResolvedByTargetFamily: {} as Record<string, number> };
    const writeResolution = async (scope: string, row: AcrisReferenceResolution): Promise<void> => {
      resolution.references += 1;
      bump(resolution.byMethod[row.method] ??= {}, row.state);
      bump(resolution.byType[row.referenceType] ??= {}, row.state);
      if (row.referenceType === 'SATISFIES' && row.state === 'RESOLVED') bump(resolution.satisfiesResolvedByTargetFamily, row.toFamily ?? 'null');
      await writer.write(scope, 'reference_resolutions', canonicalJson(row));
    };
    // Bounded by lines AND characters: Parties lines (names, addresses) are
    // several times wider than References lines, so a line count alone would
    // let one chunk of Parties outgrow the heap.
    const sortOptions = { chunkLines: options.sortChunkLines ?? 400_000, chunkChars: options.sortChunkChars ?? 64 * 1024 * 1024, scratchDir: join(scratch, 'sort') };
    try {
      await time('join_normalize_write', async () => {
        for await (const group of documentGroups(sortedJoinLines(buckets, sortOptions))) {
          counts.groups += 1;
          if ((counts.groups & 0xfffff) === 0) { mem.sample(); logger.info('acris.progress', { groups: counts.groups }); }
          const doc = normalizeAcrisDocument(group);
          if (doc.kind === 'QUARANTINED') {
            bump(counts.quarantined, doc.reason);
            if (doc.reason === 'ORPHAN_NO_MASTER') counts.orphanChildRows += doc.childRows;
            continue;
          }
          const scope = `us-county-${doc.instrument.countyFips}`;
          counts.emitted += 1;
          bump(counts.byFamily, doc.instrument.family);
          bump(counts.byCounty, doc.instrument.countyFips);
          if (doc.instrument.capability !== null) bump(counts.byCapability, doc.instrument.capability);
          if (!doc.instrument.familyMapped) bump(counts.unmappedDocTypes, doc.instrument.documentTypeRaw);
          // --- restricted-data audit (aggregate only; no value is ever logged) ---
          audit.documentsInspected += 1;
          if (doc.parties.length > 0) {
            const copied = copiedPublicText(doc.instrument, doc.links, doc.references);
            const publicText = canonicalJson([doc.instrument, doc.links, doc.references]);
            let publicSource: string | null = null;
            for (const party of doc.parties) {
              for (const v of [party.name, party.address1, party.address2]) {
                if (v === null || v.length < 4) continue;
                audit.partyValuesSearched += 1;
                if (copied.includes(v)) {
                  audit.foundInCopiedFields += 1;
                  publicSource ??= JSON.stringify([group.masters, group.legals, group.references]);
                  if (publicSource.includes(v)) audit.explainedByPublicColumns += 1; else audit.leaks += 1;
                } else if (publicText.includes(v)) {
                  audit.coincidentalInDerivedFields += 1;
                }
              }
            }
            // Sentinel, every document: the content digest covers the party rows
            // by design (change detection), so it is the one field set aside.
            audit.sentinelDocuments += 1;
            const masked = normalizeAcrisDocument({
              ...group,
              parties: group.parties.map((p) => p.map((c, i) => (i >= 3 && i <= 9 ? (c === '' ? '' : `SENTINEL_${i}`) : c))),
            });
            if (masked.kind !== 'DOCUMENT' || canonicalJson([{ ...masked.instrument, contentDigest: '' }, masked.links, masked.references])
              !== canonicalJson([{ ...doc.instrument, contentDigest: '' }, doc.links, doc.references])) audit.sentinelLeaks += 1;
          }
          // --- resolution keys ---
          for (const key of documentResolutionKeys(doc.instrument)) {
            const w = resolveBuckets.write(key, `${key}\t0\t${doc.instrument.documentId}\t${doc.instrument.family}`);
            if (w !== undefined) await w;
          }
          for (const r of doc.references) {
            const k = referenceResolutionKey(r);
            if (k === null) {
              await writeResolution(scope, {
                referenceId: r.referenceId, fromDocumentId: r.fromDocumentId, referenceType: r.referenceType, method: 'NONE',
                state: 'NO_TARGET', toDocumentId: null, toFamily: null, candidates: 0, candidateDocumentIds: [],
              });
              continue;
            }
            const w = resolveBuckets.write(k.key, `${k.key}\t1\t${scope}\t${r.referenceId}\t${r.fromDocumentId}\t${k.method}\t${r.referenceType}`);
            if (w !== undefined) await w;
          }
          await writer.write(scope, 'instruments', canonicalJson(doc.instrument));
          await writer.write(scope, 'document_index', `${doc.instrument.documentId}\t${doc.instrument.contentDigest}`);
          for (const l of doc.links) await writer.write(scope, 'property_links', canonicalJson(l));
          for (const r of doc.references) await writer.write(scope, 'references', canonicalJson(r));
          for (const p of doc.parties) await writer.writeRestricted(scope, 'parties', canonicalJson(p));
          counts.lotRows += doc.links.length; counts.partyRows += doc.parties.length; counts.referenceRows += doc.references.length;
        }
      });
      // --- resolve references against every document of this release ---------
      await resolveBuckets.close();
      await time('resolve_references', async () => {
        let currentKey = '';
        let targets: { documentId: string; family: string }[] = [];
        for await (const line of sortedJoinLines(resolveBuckets, sortOptions)) {
          const f = line.split('\t');
          const key = f[0] as string;
          if (key !== currentKey) { currentKey = key; targets = []; }
          if (f[1] === '0') { targets.push({ documentId: f[2] as string, family: f[3] as string }); continue; }
          const [, , scope, referenceId, fromDocumentId, method, referenceType] = f as [string, string, string, string, string, AcrisReferenceResolution['method'], AcrisReferenceResolution['referenceType']];
          const ids = [...new Set(targets.map((t) => t.documentId))].sort();
          const state: AcrisReferenceResolution['state'] = ids.length === 1 ? 'RESOLVED' : ids.length === 0 ? 'NOT_FOUND' : 'AMBIGUOUS';
          await writeResolution(scope, {
            referenceId, fromDocumentId, referenceType, method, state,
            toDocumentId: state === 'RESOLVED' ? ids[0] as string : null,
            toFamily: state === 'RESOLVED' ? (targets.find((t) => t.documentId === ids[0])?.family ?? null) as AcrisReferenceResolution['toFamily'] : null,
            candidates: ids.length,
            candidateDocumentIds: state === 'AMBIGUOUS' ? ids.slice(0, 10) : [],
          });
        }
      });
    } catch (e) {
      await writer.abort();
      throw e;
    }

    // Previous generations, captured before activation, for change detection.
    const previous: Record<string, string | null> = {};
    for (const f of ACRIS_RECORDING_COUNTIES) previous[f] = await store.currentGeneration(`us-county-${f}`);
    activated = true;
    const manifests = await writer.commit(
      { runId, releaseFingerprint: release.fingerprint, normalizationVersion: ACRIS_NORMALIZATION_VERSION },
      ACRIS_RECORDING_COUNTIES.map((f) => `us-county-${f}`),
    );
    const outputDigest = sha256(canonicalJson(manifests.map((m) => [m.scopeId, m.outputDigest])));

    const changes = await time('diff', () => diffGenerations(store.publicRoot, previous, manifests));
    const linkage = await time('linkage', () => measureLinkage(options.varRoot, store));

    if (replay === null) {
      await ledger.append({
        at: now(), sourceId: ACRIS_SOURCE_ID, referencePeriod: release.referencePeriod, releaseFingerprint: release.fingerprint,
        action: 'ACQUIRED_AND_INGESTED',
        publisherSha256: sha256(canonicalJson(ACRIS_ALL_TABLES.map((t) => [t, acquired[t].sha256]))),
        publisherBytes: ACRIS_ALL_TABLES.reduce((n, t) => n + acquired[t].byteLength, 0),
        bundleSha256: null, runId, runStatus: 'completed', normalizedDigest: outputDigest, estateDigest: null,
        note: ACRIS_ALL_TABLES.map((t) => `${t}:${acquired[t].action}`).join(' '),
      });
    }
    return {
      runId, outcome: 'INGESTED', reason: `release ${release.referencePeriod} ingested`, release: manifest, consistency,
      stage: stageReport, reconciliation, documents: counts, leakAudit: audit, durable, referenceResolution: resolution, controlCodes, generation, manifests, outputDigest,
      linkage, changes, capacity, timings, memory: mem.stop(),
    };
  } finally {
    await rm(scratch, { recursive: true, force: true });
    // A reserved generation that was never activated (a refusal, a failure) is
    // this run's alone: give it back.
    if (!activated) await genStore.release(generation, scopes).catch((e: unknown) => logger.warn('acris.release_failed', { generation, message: e instanceof Error ? e.message : String(e) }));
  }
}

// ---------------------------------------------------------------------------
// Linkage: lots → the New York canonical properties that exist
// ---------------------------------------------------------------------------

async function measureLinkage(varRoot: string, store: ReturnType<typeof createInstrumentStore>): Promise<AcrisLinkage[]> {
  const partitions = createPartitionStore(varRoot);
  const out: AcrisLinkage[] = [];
  for (const fips of ACRIS_RECORDING_COUNTIES) {
    // The estate's live property ids for this borough: read-only.
    const estate = new Set<string>();
    for await (const line of partitions.readTable(countyPartition('PROPERTY_RESOLUTION', fips), 'resolutions')) {
      const r = JSON.parse(line) as { propertyId?: string; state?: string };
      if (typeof r.propertyId === 'string' && r.state === 'resolved') estate.add(r.propertyId);
    }
    let lotRows = 0; let withBbl = 0; let inEstate = 0; let condo = 0; let condoIn = 0;
    const bbls = new Set<string>(); const bblsIn = new Set<string>();
    // Links are stored in the instrument's county; a lot may lie in another
    // borough, so every county's links are read and attributed to the lot's county.
    for (const scope of await store.scopes()) {
      for await (const line of store.readTable(scope, 'property_links')) {
        const l = JSON.parse(line) as { lotCountyFips: string | null; bbl: string | null; propertyId: string | null; lot: number | null };
        if (l.lotCountyFips !== fips) continue;
        lotRows += 1;
        if (l.bbl === null || l.propertyId === null) continue;
        withBbl += 1;
        bbls.add(l.bbl);
        const hit = estate.has(l.propertyId);
        const unit = l.lot !== null && l.lot >= 1001;
        if (unit) condo += 1;
        if (hit) { inEstate += 1; bblsIn.add(l.bbl); if (unit) condoIn += 1; }
      }
    }
    out.push({
      countyFips: fips, lotRows, lotRowsWithBbl: withBbl, lotRowsInEstate: inEstate, distinctBbls: bbls.size,
      distinctBblsInEstate: bblsIn.size, condoUnitLotRows: condo, condoUnitLotRowsInEstate: condoIn, estatePropertyIds: estate.size,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Change detection: document by document, against the previous generation
// ---------------------------------------------------------------------------

async function diffGenerations(
  publicRoot: string,
  previous: Readonly<Record<string, string | null>>,
  manifests: readonly InstrumentScopeManifest[],
): Promise<AcrisChangeSummary[]> {
  const { readLines } = await import('../../core/lines.ts');
  const out: AcrisChangeSummary[] = [];
  for (const m of manifests) {
    const fips = m.scopeId.slice('us-county-'.length);
    const prevGen = previous[fips] ?? null;
    const counts = { newDocuments: 0, revisedDocuments: 0, unchangedDocuments: 0, removedDocuments: 0 };
    const indexOf = async function* (gen: string): AsyncGenerator<string> {
      const path = join(publicRoot, m.scopeId, gen, 'document_index.ndjson.gz');
      if (await access(path).then(() => true, () => false)) yield* readLines(path);
    };
    const next = indexOf(m.generation)[Symbol.asyncIterator]();
    if (prevGen === null || prevGen === m.generation) {
      for (let r = await next.next(); !r.done; r = await next.next()) counts.newDocuments += prevGen === null ? 1 : 0, counts.unchangedDocuments += prevGen === null ? 0 : 1;
      out.push({ countyFips: fips, previousGeneration: prevGen, ...counts });
      continue;
    }
    const old = indexOf(prevGen)[Symbol.asyncIterator]();
    let a = await old.next(); let b = await next.next();
    const split = (s: string): [string, string] => { const t = s.indexOf('\t'); return [s.slice(0, t), s.slice(t + 1)]; };
    while (!a.done || !b.done) {
      if (a.done) { counts.newDocuments += 1; b = await next.next(); continue; }
      if (b.done) { counts.removedDocuments += 1; a = await old.next(); continue; }
      const [ka, da] = split(a.value); const [kb, db] = split(b.value);
      if (ka === kb) { if (da === db) counts.unchangedDocuments += 1; else counts.revisedDocuments += 1; a = await old.next(); b = await next.next(); }
      else if (ka < kb) { counts.removedDocuments += 1; a = await old.next(); }
      else { counts.newDocuments += 1; b = await next.next(); }
    }
    out.push({ countyFips: fips, previousGeneration: prevGen, ...counts });
  }
  return out;
}
