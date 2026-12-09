/**
 * The instrument plane (DF-0R).
 *
 * Recorded instruments are observations — a document, the lots it names, the
 * documents it points at — not resolutions. They do not belong in the
 * projection partitions, whose tables are the property, sale and organization
 * folds. Putting 17 million documents' lot observations into the borough
 * PROPERTY partitions would have rewritten partitions that ACRIS has no
 * authority over, and every BBL without a parcel would have become an
 * unresolved "property". So instruments get their own county-scoped plane,
 * with the same discipline as the partition store:
 *
 *   var/derived/instruments/<sourceId>/us-county-36061/
 *     CURRENT                         -> gen-<id>
 *     gen-<id>/instruments.ndjson.gz
 *             /property_links.ndjson.gz
 *             /references.ndjson.gz
 *             /document_index.ndjson.gz   (documentId \t contentDigest, sorted: change detection)
 *             /manifest.json              counts + order-independent digests
 *   var/restricted/instruments/<sourceId>/us-county-36061/gen-<id>/parties.ndjson.gz   (0700/0600)
 *
 * A generation is written whole, then activated per county by one atomic
 * rename of CURRENT. Nothing outside this plane is opened for writing: the
 * property, transaction and organization partitions are not touched, which is
 * what makes "zero modifications to unrelated partitions" true by
 * construction rather than by care.
 */
import { randomBytes } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { access, mkdir, readFile, readdir, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fail } from '../core/errors.ts';
import { canonicalJson, MultisetDigest } from '../core/hash.ts';
import { gzipLineWriter, readLines, type LineWriter } from '../core/lines.ts';

export const INSTRUMENT_PUBLIC_TABLES = ['instruments', 'property_links', 'references', 'reference_resolutions', 'document_index'] as const;
export const INSTRUMENT_RESTRICTED_TABLES = ['parties'] as const;
export type InstrumentPublicTable = (typeof INSTRUMENT_PUBLIC_TABLES)[number];
export type InstrumentRestrictedTable = (typeof INSTRUMENT_RESTRICTED_TABLES)[number];

export type TableSummary = { readonly rows: number; readonly digest: string };

export type InstrumentScopeManifest = {
  readonly sourceId: string;
  readonly scopeId: string;
  readonly generation: string;
  readonly runId: string;
  readonly releaseFingerprint: string;
  readonly normalizationVersion: string;
  readonly tables: Readonly<Record<InstrumentPublicTable, TableSummary>>;
  /** Counts and digests only — the digest proves the restricted rows without revealing them. */
  readonly restricted: Readonly<Record<InstrumentRestrictedTable, TableSummary>>;
  /** Digest over the table digests: one value per county generation. */
  readonly outputDigest: string;
};

export type GenerationWriter = {
  readonly generation: string;
  write(scopeId: string, table: InstrumentPublicTable, line: string): Promise<void>;
  writeRestricted(scopeId: string, table: InstrumentRestrictedTable, line: string): Promise<void>;
  /**
   * Closes every file, writes manifests and activates each scope. `scopes`
   * names every county the source covers: one that received no rows this time
   * still gets a new, empty generation, so a county whose documents all
   * disappeared can never keep serving the previous generation as current.
   */
  commit(meta: { runId: string; releaseFingerprint: string; normalizationVersion: string }, scopes?: readonly string[]): Promise<readonly InstrumentScopeManifest[]>;
  abort(): Promise<void>;
};

export type InstrumentStore = {
  readonly publicRoot: string;
  readonly restrictedRoot: string;
  /**
   * Claims a generation name in every scope, atomically: an exclusive mkdir of
   * the generation directory per scope. False, with nothing left behind, when
   * any scope already has it. Only the claimant writes there (`begin`), and
   * `release` gives an unused claim back.
   */
  reserve(generation: string, scopes: readonly string[]): Promise<boolean>;
  /** Removes a reserved generation that was never activated, in both planes. Refuses one a scope names as CURRENT. */
  release(generation: string, scopes: readonly string[]): Promise<void>;
  begin(generation: string): Promise<GenerationWriter>;
  currentGeneration(scopeId: string): Promise<string | null>;
  manifest(scopeId: string): Promise<InstrumentScopeManifest | null>;
  scopes(): Promise<readonly string[]>;
  readTable(scopeId: string, table: InstrumentPublicTable): AsyncGenerator<string>;
  /** One table of a named generation, whatever CURRENT says now (an audit pins what it reports). */
  readTableAt(scopeId: string, generation: string, table: InstrumentPublicTable): AsyncGenerator<string>;
  readRestricted(scopeId: string, table: InstrumentRestrictedTable): AsyncGenerator<string>;
  /** Every live scope manifest, sorted by scope. */
  manifests(): Promise<readonly InstrumentScopeManifest[]>;
};

const exists = (p: string): Promise<boolean> => access(p).then(() => true, () => false);

export function createInstrumentStore(varRoot: string, sourceId: string): InstrumentStore {
  if (!/^[a-z0-9_]+$/.test(sourceId)) fail('CONFIG', `"${sourceId}" is not a source id`);
  const publicRoot = join(varRoot, 'derived', 'instruments', sourceId);
  const restrictedRoot = join(varRoot, 'restricted', 'instruments', sourceId);
  const scopeDir = (root: string, scopeId: string): string => {
    if (!/^us-county-\d{5}$/.test(scopeId)) fail('CONFIG', `"${scopeId}" is not a county scope`);
    return join(root, scopeId);
  };

  const store: InstrumentStore = {
    publicRoot,
    restrictedRoot,
    async begin(generation) {
      if (!/^gen-[0-9a-z_-]+$/.test(generation)) fail('CONFIG', `"${generation}" is not a generation name`);
      const writers = new Map<string, { w: LineWriter; d: MultisetDigest; rows: number; buf: string[]; chars: number }>();
      // Lines are buffered and written ~1 MiB at a time: one awaited write per
      // block, not per row (the plane takes ~110 million rows for ACRIS).
      const FLUSH_CHARS = 1 << 20;
      const flush = async (e: { w: LineWriter; buf: string[]; chars: number }): Promise<void> => {
        if (e.buf.length === 0) return;
        const block = e.buf.join('\n');
        e.buf = [];
        e.chars = 0;
        await e.w.write(block);
      };
      const scopesSeen = new Set<string>();
      const open = async (root: string, scopeId: string, table: string, restricted: boolean) => {
        const key = `${restricted ? 'r' : 'p'}|${scopeId}|${table}`;
        let entry = writers.get(key);
        if (entry === undefined) {
          const dir = join(scopeDir(root, scopeId), generation);
          await mkdir(dir, { recursive: true, mode: 0o700 });
          // 'wx': never truncate an existing file. A generation's files are
          // created once, by the writer that reserved it.
          entry = { w: gzipLineWriter(createWriteStream(join(dir, `${table}.ndjson.gz`), { mode: restricted ? 0o600 : 0o644, flags: 'wx' })), d: new MultisetDigest(), rows: 0, buf: [], chars: 0 };
          writers.set(key, entry);
          scopesSeen.add(scopeId);
        }
        return entry;
      };
      return {
        generation,
        async write(scopeId, table, line) {
          const e = await open(publicRoot, scopeId, table, false);
          e.d.add(line); e.rows += 1;
          e.buf.push(line); e.chars += line.length + 1;
          if (e.chars >= FLUSH_CHARS) await flush(e);
        },
        async writeRestricted(scopeId, table, line) {
          const e = await open(restrictedRoot, scopeId, table, true);
          e.d.add(line); e.rows += 1;
          e.buf.push(line); e.chars += line.length + 1;
          if (e.chars >= FLUSH_CHARS) await flush(e);
        },
        async commit(meta, scopes = []) {
          for (const e of writers.values()) { await flush(e); await e.w.close(); }
          const manifests: InstrumentScopeManifest[] = [];
          for (const scopeId of [...new Set([...scopesSeen, ...scopes])].sort()) {
            const summary = (restricted: boolean, table: string): TableSummary => {
              const e = writers.get(`${restricted ? 'r' : 'p'}|${scopeId}|${table}`);
              return e === undefined ? { rows: 0, digest: new MultisetDigest().value() } : { rows: e.rows, digest: e.d.value() };
            };
            const tables = Object.fromEntries(INSTRUMENT_PUBLIC_TABLES.map((t) => [t, summary(false, t)])) as Record<InstrumentPublicTable, TableSummary>;
            const restricted = Object.fromEntries(INSTRUMENT_RESTRICTED_TABLES.map((t) => [t, summary(true, t)])) as Record<InstrumentRestrictedTable, TableSummary>;
            const manifest: InstrumentScopeManifest = {
              sourceId, scopeId, generation, ...meta, tables, restricted,
              outputDigest: new MultisetDigest().add(canonicalJson({ tables, restricted })).value(),
            };
            const dir = join(scopeDir(publicRoot, scopeId), generation);
            await mkdir(dir, { recursive: true, mode: 0o700 });
            await writeFile(join(dir, 'manifest.json'), `${canonicalJson(manifest)}\n`, { mode: 0o644 });
            // Activate: one atomic rename of CURRENT per scope, from a temporary
            // file unique to this writer (a shared CURRENT.tmp let two writers
            // rename each other's value into place).
            const tmpSuffix = `.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
            const pointer = join(scopeDir(publicRoot, scopeId), 'CURRENT');
            await writeFile(`${pointer}${tmpSuffix}`, generation, { mode: 0o644, flag: 'wx' });
            await rename(`${pointer}${tmpSuffix}`, pointer);
            const rpointer = join(scopeDir(restrictedRoot, scopeId), 'CURRENT');
            await mkdir(scopeDir(restrictedRoot, scopeId), { recursive: true, mode: 0o700 });
            await writeFile(`${rpointer}${tmpSuffix}`, generation, { mode: 0o600, flag: 'wx' });
            await rename(`${rpointer}${tmpSuffix}`, rpointer);
            manifests.push(manifest);
          }
          return manifests;
        },
        async abort() {
          for (const e of writers.values()) await e.w.close().catch(() => 0);
          for (const scopeId of scopesSeen) {
            await rm(join(scopeDir(publicRoot, scopeId), generation), { recursive: true, force: true });
            await rm(join(scopeDir(restrictedRoot, scopeId), generation), { recursive: true, force: true });
          }
        },
      };
    },
    async reserve(generation, scopes) {
      if (!/^gen-[0-9a-z_-]+$/.test(generation)) fail('CONFIG', `"${generation}" is not a generation name`);
      const claimed: string[] = [];
      for (const scopeId of scopes) {
        await mkdir(scopeDir(publicRoot, scopeId), { recursive: true, mode: 0o755 });
        try {
          await mkdir(join(scopeDir(publicRoot, scopeId), generation), { mode: 0o700 });
          claimed.push(scopeId);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
          for (const c of claimed) await rmdir(join(scopeDir(publicRoot, c), generation)).catch(() => undefined);
          return false;
        }
      }
      return true;
    },
    async release(generation, scopes) {
      if (!/^gen-[0-9a-z_-]+$/.test(generation)) fail('CONFIG', `"${generation}" is not a generation name`);
      // Every scope is checked before any is touched: a generation live in one
      // county is released in none.
      for (const scopeId of scopes) {
        if ((await store.currentGeneration(scopeId)) === generation) fail('CONFIG', `${scopeId}: ${generation} is CURRENT; not released`);
      }
      for (const scopeId of scopes) {
        await rm(join(scopeDir(publicRoot, scopeId), generation), { recursive: true, force: true });
        await rm(join(scopeDir(restrictedRoot, scopeId), generation), { recursive: true, force: true });
      }
    },
    async currentGeneration(scopeId) {
      const pointer = join(scopeDir(publicRoot, scopeId), 'CURRENT');
      return (await exists(pointer)) ? (await readFile(pointer, 'utf8')).trim() : null;
    },
    async manifest(scopeId) {
      const gen = await store.currentGeneration(scopeId);
      if (gen === null) return null;
      return JSON.parse(await readFile(join(scopeDir(publicRoot, scopeId), gen, 'manifest.json'), 'utf8')) as InstrumentScopeManifest;
    },
    async scopes() {
      const names = await readdir(publicRoot).catch(() => [] as string[]);
      return names.filter((n) => /^us-county-\d{5}$/.test(n)).sort();
    },
    async *readTable(scopeId, table) {
      const gen = await store.currentGeneration(scopeId);
      if (gen === null) return;
      const path = join(scopeDir(publicRoot, scopeId), gen, `${table}.ndjson.gz`);
      if (await exists(path)) yield* readLines(path);
    },
    async *readTableAt(scopeId, generation, table) {
      if (!/^gen-[0-9a-z_-]+$/.test(generation)) fail('CONFIG', `"${generation}" is not a generation name`);
      const path = join(scopeDir(publicRoot, scopeId), generation, `${table}.ndjson.gz`);
      if (await exists(path)) yield* readLines(path);
    },
    async *readRestricted(scopeId, table) {
      const gen = await store.currentGeneration(scopeId);
      if (gen === null) return;
      const path = join(scopeDir(restrictedRoot, scopeId), gen, `${table}.ndjson.gz`);
      if (await exists(path)) yield* readLines(path);
    },
    async manifests() {
      const out: InstrumentScopeManifest[] = [];
      for (const s of await store.scopes()) {
        const m = await store.manifest(s);
        if (m !== null) out.push(m);
      }
      return out;
    },
  };
  return store;
}
