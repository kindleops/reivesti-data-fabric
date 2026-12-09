/**
 * Socrata acquisition transport (DF-0R).
 *
 * Socrata is the most common open-data platform among the verified sources in
 * DF-0Q.1: NYC ACRIS, NYC sales, the New York ORPTS rolls, Illinois PTAX-203,
 * Connecticut and Maryland sales all sit on it. This module is the one place
 * that knows how a Socrata portal publishes a dataset, so the next Socrata
 * source costs a table spec, not a transport.
 *
 * ## Which endpoints, and why
 *
 *   metadata   GET https://<domain>/api/views/<id>.json
 *              rowsUpdatedAt, the column list, the cached per-column counts
 *              (the publisher's own row count), attribution, licence.
 *   bulk       GET https://<domain>/api/v3/views/<id>/export.csv
 *              The SODA3 export: one streamed CSV of the whole table, served
 *              without authentication.
 *
 * Two endpoints were refused on evidence, not taste (2026-12-08):
 *
 *   - `/api/views/<id>/rows.csv?accessType=DOWNLOAD` answers with
 *     `Deprecation` and `Sunset: Tue, 22 Dec 2026` headers (and a 503 at the
 *     time). Building on an endpoint two weeks from removal would ship a
 *     connector that breaks before its first scheduled refresh.
 *   - `/api/v3/views/<id>/query.json` returns 403 `authentication_required`
 *     without an application token. An app token is free, but the export does
 *     not need one, and a credential the pipeline does not need is a credential
 *     that can leak.
 *
 * ## Politeness
 *
 * One connection at a time; a minimum interval between requests; 429 and 5xx
 * are retried with exponential backoff that honours `Retry-After`; 401/403 are
 * answers, never retried. The publisher's export is a single long stream, which
 * is far lighter on the portal than tens of thousands of paged queries.
 *
 * ## Release identity
 *
 * Socrata publishes no ETag or version for an export. A release is therefore
 * identified by what the metadata says about the table — `rowsUpdatedAt` and
 * the column schema — captured BEFORE and AFTER the bytes are read. If either
 * moved during the read, the bytes may straddle two publications and the
 * acquisition is refused (`changedDuringRead`). The sha256 of the bytes, once
 * read, is the artifact's identity; the metadata is the cheap question asked
 * before deciding to read.
 */
import { request as httpsRequest } from 'node:https';
import type { IncomingMessage } from 'node:http';
import type { ArchivedArtifact, StreamingArchiveInput, StreamingArtifactStore } from '../archive/artifact-store.ts';
import { fail } from '../core/errors.ts';
import { canonicalJson, sha256 } from '../core/hash.ts';
import { splitCsvRecord } from '../core/csv.ts';
import { flatString } from '../core/lines.ts';
import { FABRIC_USER_AGENT } from './bulk-acquisition.ts';
import { createRateLimiter, realSleep, type RateLimiter, type Sleep } from './retry.ts';

export type SocrataColumn = {
  readonly fieldName: string;
  /** The header the CSV export writes for this column. */
  readonly name: string;
  readonly dataTypeName: string;
};

export type SocrataViewMeta = {
  readonly domain: string;
  readonly viewId: string;
  readonly name: string;
  readonly attribution: string | null;
  readonly licenseId: string | null;
  /** When the rows last changed, as the publisher states it. ISO-8601 UTC. */
  readonly rowsUpdatedAt: string;
  readonly viewLastModified: string | null;
  readonly columns: readonly SocrataColumn[];
  /** sha256 over the ordered (fieldName, name, dataTypeName) list. */
  readonly columnsDigest: string;
  /**
   * The publisher's own row count, from the first column's cached contents
   * (null + non-null). Advisory only — it lags: Socrata recomputes it on its
   * own schedule. Reconciliation uses `countSocrataRows`; this sizes preflight.
   */
  readonly cachedRowCount: number | null;
};

export type SocrataDeps = {
  /** Injected transport (tests). When absent, exports stream over node:https (see `streamExport`). */
  readonly fetchImpl?: typeof fetch;
  /**
   * Socket idle limit for an export stream, covering the wait for the first
   * byte. The portal builds a whole-table export before sending it: 34 s for
   * References (8.8 M rows), ~150 s for Master (17.1 M). undici's fixed 300 s
   * header timeout is too tight for Parties (46.6 M), so exports use node:https
   * with this limit instead (default 20 min).
   */
  readonly exportIdleTimeoutMs?: number;
  /** Rows per SODA2 keyset page (default 200,000). */
  readonly pageSize?: number;
  readonly sleep?: Sleep;
  /** The clock the shared rate limiter reads (tests drive it with `sleep`). */
  readonly now?: () => number;
  readonly userAgent?: string;
  /** Shared across every request of one acquisition, so the portal sees one polite client. */
  readonly rateLimiter?: RateLimiter;
  /** Attempts for one request, including the first. */
  readonly maxAttempts?: number;
  readonly baseDelayMs?: number;
  readonly maxDelayMs?: number;
};

export const SOCRATA_MIN_INTERVAL_MS = 1_000;
const DEFAULT_ATTEMPTS = 6;
const DEFAULT_BASE_DELAY_MS = 2_000;
const DEFAULT_MAX_DELAY_MS = 120_000;
/** Attempts per page of a paged download: backoff 2+4+…+120 s ≈ 8 minutes before a table is abandoned. */
const PAGE_ATTEMPTS = 10;
/**
 * The longest `Retry-After` honoured. The publisher's delay is never cut short
 * by the backoff cap (asking early spends the attempt budget against a server
 * that said not yet); a delay beyond this is not waited out in-process but
 * refused, so a scheduled run fails visibly instead of hanging for days.
 */
export const SOCRATA_MAX_RETRY_AFTER_MS = 3_600_000;

/** Exponential backoff, capped; then the publisher's Retry-After, uncapped (up to the ceiling above). */
export function retryDelayMs(attempt: number, base: number, cap: number, hinted: number | null, url: string): number {
  const backoff = Math.min(cap, base * 2 ** (attempt - 1));
  if (hinted !== null && hinted > SOCRATA_MAX_RETRY_AFTER_MS) {
    fail('TRANSPORT', `GET ${url}: the publisher asked to retry after ${Math.round(hinted / 1000)} s, beyond the ${SOCRATA_MAX_RETRY_AFTER_MS / 1000} s this run waits`);
  }
  return Math.max(backoff, hinted ?? 0);
}

export function viewMetadataUrl(domain: string, viewId: string): string {
  assertDomainAndView(domain, viewId);
  return `https://${domain}/api/views/${viewId}.json`;
}

export function exportCsvUrl(domain: string, viewId: string): string {
  assertDomainAndView(domain, viewId);
  return `https://${domain}/api/v3/views/${viewId}/export.csv`;
}

function assertDomainAndView(domain: string, viewId: string): void {
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) fail('CONFIG', `"${domain}" is not a portal host name`);
  if (!/^[a-z0-9]{4}-[a-z0-9]{4}$/.test(viewId)) fail('CONFIG', `"${viewId}" is not a Socrata four-by-four view id`);
}

function isoFromEpochSeconds(value: unknown): string | null {
  return typeof value === 'number' && Number.isFinite(value) ? new Date(value * 1000).toISOString() : null;
}

/** Parses `/api/views/<id>.json`. Pure: tests feed it recorded metadata. */
export function parseViewMetadata(domain: string, viewId: string, body: unknown): SocrataViewMeta {
  const d = body as Record<string, unknown>;
  if (d === null || typeof d !== 'object' || d['id'] !== viewId) {
    fail('PARSE', `metadata for ${viewId} does not describe view ${viewId}`);
  }
  const rowsUpdatedAt = isoFromEpochSeconds(d['rowsUpdatedAt']);
  if (rowsUpdatedAt === null) fail('PARSE', `metadata for ${viewId} has no rowsUpdatedAt`);
  const rawColumns = Array.isArray(d['columns']) ? (d['columns'] as Record<string, unknown>[]) : [];
  // Socrata lists system columns (":id", ":created_at") with a leading colon and
  // exports none of them; they are not part of the table's schema.
  const columns: SocrataColumn[] = rawColumns
    .filter((c) => typeof c['fieldName'] === 'string' && !(c['fieldName'] as string).startsWith(':'))
    .map((c) => ({
      fieldName: c['fieldName'] as string,
      name: String(c['name'] ?? ''),
      dataTypeName: String(c['dataTypeName'] ?? ''),
    }));
  if (columns.length === 0) fail('PARSE', `metadata for ${viewId} lists no columns`);
  // The first real column's cached contents: system columns carry none worth trusting.
  const firstReal = rawColumns.find((c) => typeof c['fieldName'] === 'string' && !(c['fieldName'] as string).startsWith(':'));
  const cached = firstReal?.['cachedContents'] as Record<string, unknown> | undefined;
  const cachedRowCount = cached === undefined
    ? null
    : Number(cached['non_null'] ?? 0) + Number(cached['null'] ?? 0);
  return {
    domain,
    viewId,
    name: String(d['name'] ?? ''),
    attribution: typeof d['attribution'] === 'string' ? d['attribution'] : null,
    licenseId: typeof d['licenseId'] === 'string' ? d['licenseId'] : null,
    rowsUpdatedAt,
    viewLastModified: isoFromEpochSeconds(d['viewLastModified']),
    columns,
    columnsDigest: sha256(canonicalJson(columns.map((c) => [c.fieldName, c.name, c.dataTypeName]))),
    cachedRowCount: cachedRowCount !== null && Number.isFinite(cachedRowCount) ? cachedRowCount : null,
  };
}

/** The release fingerprint of a set of tables published together. Order-independent. */
export function socrataReleaseFingerprint(metas: readonly SocrataViewMeta[]): string {
  const parts = [...metas]
    .map((m) => ({ domain: m.domain, viewId: m.viewId, rowsUpdatedAt: m.rowsUpdatedAt, columnsDigest: m.columnsDigest }))
    .sort((a, b) => (a.viewId < b.viewId ? -1 : a.viewId > b.viewId ? 1 : 0));
  return sha256(canonicalJson(parts));
}

// ---------------------------------------------------------------------------
// Polite requests
// ---------------------------------------------------------------------------

class RetryableHttpError extends Error {
  readonly retryAfterMs: number | null;
  constructor(message: string, retryAfterMs: number | null) {
    super(message);
    this.retryAfterMs = retryAfterMs;
  }
}

function retryAfterMs(header: string | null): number | null {
  if (header === null) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const at = Date.parse(header);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : null;
}

/**
 * One polite request, retried on 429/5xx/network faults with exponential
 * backoff (honouring Retry-After), refused on 4xx. `consume` runs on a 2xx
 * response; a failure inside it (a body cut short) is retried as a whole.
 */
export async function politeRequest<T>(
  url: string,
  consume: (response: Response) => Promise<T>,
  deps: SocrataDeps = {},
): Promise<T> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const sleep = deps.sleep ?? realSleep;
  const limiter = deps.rateLimiter ?? createRateLimiter(SOCRATA_MIN_INTERVAL_MS, { sleep });
  const attempts = deps.maxAttempts ?? DEFAULT_ATTEMPTS;
  const base = deps.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
  const cap = deps.maxDelayMs ?? DEFAULT_MAX_DELAY_MS;
  let last: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    await limiter.acquire();
    let hinted: number | null = null;
    try {
      const response = await fetchImpl(url, {
        headers: { 'user-agent': deps.userAgent ?? FABRIC_USER_AGENT, accept: 'text/csv, application/json' },
      });
      if (response.status === 429 || response.status >= 500) {
        throw new RetryableHttpError(`GET ${url} → ${response.status}`, retryAfterMs(response.headers.get('retry-after')));
      }
      if (!response.ok) {
        // An answer, not a fault: asking again asks the same question.
        fail(response.status === 401 || response.status === 403 ? 'ACCESS_BLOCKED' : 'CONFIG',
          `GET ${url} returned ${response.status}`, { url, status: response.status });
      }
      return await consume(response);
    } catch (error) {
      if ((error as { kind?: string } | null)?.kind !== undefined && (error as { kind: string }).kind !== 'TRANSPORT') {
        throw error;
      }
      last = error;
      hinted = error instanceof RetryableHttpError ? error.retryAfterMs : null;
      if (attempt === attempts) break;
      await sleep(retryDelayMs(attempt, base, cap, hinted, url));
    }
  }
  fail('TRANSPORT', `GET ${url} failed after ${attempts} attempts: ${last instanceof Error ? last.message : String(last)}`);
}

export async function fetchViewMetadata(domain: string, viewId: string, deps: SocrataDeps = {}): Promise<SocrataViewMeta> {
  const url = viewMetadataUrl(domain, viewId);
  const body = await politeRequest(url, async (r) => r.json() as Promise<unknown>, deps);
  return parseViewMetadata(domain, viewId, body);
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

export type SocrataExport = {
  readonly artifact: ArchivedArtifact;
  readonly before: SocrataViewMeta;
  readonly after: SocrataViewMeta;
  /** True when rowsUpdatedAt or the schema moved while the bytes were read. */
  readonly changedDuringRead: boolean;
  readonly byteLength: number;
  readonly ms: number;
  readonly url: string;
};

/**
 * Streams one table's export straight into the artifact store.
 *
 * The bytes are the publisher's, unmodified; sha256 is computed as they pass.
 * The metadata is read again afterwards, and a table that moved during the
 * read is reported as such — the caller refuses to treat it as a snapshot.
 */
export async function downloadSocrataExport(
  before: SocrataViewMeta,
  artifactStore: StreamingArtifactStore,
  archiveInput: Omit<StreamingArchiveInput, 'originalUrl'>,
  deps: SocrataDeps = {},
): Promise<SocrataExport> {
  const url = exportCsvUrl(before.domain, before.viewId);
  const started = Date.now();
  let byteLength = 0;
  const archive = (body: AsyncIterable<Uint8Array>): Promise<ArchivedArtifact> => {
    byteLength = 0;
    return artifactStore.archiveStream({ ...archiveInput, originalUrl: url }, async (sink) => {
      for await (const chunk of body) {
        byteLength += chunk.byteLength;
        await sink.write(chunk);
      }
    });
  };
  const artifact = deps.fetchImpl !== undefined
    ? await politeRequest(url, async (response) => {
      if (response.body === null) throw new RetryableHttpError(`GET ${url}: empty body`, null);
      return archive(response.body as unknown as AsyncIterable<Uint8Array>);
    }, deps)
    : await streamExport(url, archive, deps);
  const after = await fetchViewMetadata(before.domain, before.viewId, deps);
  return {
    artifact,
    before,
    after,
    changedDuringRead: after.rowsUpdatedAt !== before.rowsUpdatedAt || after.columnsDigest !== before.columnsDigest,
    byteLength,
    ms: Date.now() - started,
    url,
  };
}

/**
 * The production export path: node:https, one connection, with a socket idle
 * limit instead of a fixed header deadline, redirects followed (at most 5),
 * and the same retry/backoff/refusal rules as `politeRequest`.
 */
async function streamExport<T>(
  url: string,
  consume: (body: AsyncIterable<Uint8Array>) => Promise<T>,
  deps: SocrataDeps,
): Promise<T> {
  const sleep = deps.sleep ?? realSleep;
  const limiter = deps.rateLimiter ?? createRateLimiter(SOCRATA_MIN_INTERVAL_MS, { sleep });
  const attempts = deps.maxAttempts ?? DEFAULT_ATTEMPTS;
  const base = deps.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
  const cap = deps.maxDelayMs ?? DEFAULT_MAX_DELAY_MS;
  const idle = deps.exportIdleTimeoutMs ?? 20 * 60_000;
  let last: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    await limiter.acquire();
    let hinted: number | null = null;
    try {
      const response = await openGet(url, deps.userAgent ?? FABRIC_USER_AGENT, idle, 5);
      const status = response.statusCode ?? 0;
      if (status === 429 || status >= 500) {
        response.resume();
        throw new RetryableHttpError(`GET ${url} → ${status}`, retryAfterMs(String(response.headers['retry-after'] ?? '') || null));
      }
      if (status < 200 || status >= 300) {
        const body = await readSome(response, 4096);
        // Socrata reports an export it could not build in time as a 400 with a
        // JSON error body; that is a fault worth another attempt, not an answer.
        // So is `no-secondaries-for-all-datasets`: no replica could serve the export just then.
        if (status === 400 && /timeout|timed out|try again|temporar|unavailable|internal|secondaries/i.test(body)) {
          throw new RetryableHttpError(`GET ${url} → 400 (${body.slice(0, 200)})`, null);
        }
        fail(status === 401 || status === 403 ? 'ACCESS_BLOCKED' : 'CONFIG', `GET ${url} returned ${status}`, { url, status, body: body.slice(0, 1000) });
      }
      return await consume(response as AsyncIterable<Uint8Array>);
    } catch (error) {
      if ((error as { kind?: string } | null)?.kind !== undefined && (error as { kind: string }).kind !== 'TRANSPORT') throw error;
      last = error;
      hinted = error instanceof RetryableHttpError ? error.retryAfterMs : null;
      if (attempt === attempts) break;
      await sleep(retryDelayMs(attempt, base, cap, hinted, url));
    }
  }
  fail('TRANSPORT', `GET ${url} failed after ${attempts} attempts: ${last instanceof Error ? last.message : String(last)}`);
}

async function readSome(res: IncomingMessage, max: number): Promise<string> {
  const chunks: Buffer[] = [];
  let n = 0;
  try {
    for await (const c of res as AsyncIterable<Buffer>) {
      chunks.push(c); n += c.length;
      if (n >= max) break;
    }
  } catch { /* the body is evidence, not a requirement */ }
  res.destroy();
  return Buffer.concat(chunks).toString('utf8').slice(0, max);
}

function openGet(url: string, userAgent: string, idleMs: number, redirects: number): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const req = httpsRequest(url, { method: 'GET', headers: { 'user-agent': userAgent, accept: 'text/csv' } }, (res) => {
      const status = res.statusCode ?? 0;
      const location = res.headers.location;
      if (status >= 300 && status < 400 && location !== undefined) {
        res.resume();
        if (redirects <= 0) { reject(new Error(`GET ${url}: too many redirects`)); return; }
        openGet(new URL(location, url).toString(), userAgent, idleMs, redirects - 1).then(resolve, reject);
        return;
      }
      // An idle socket mid-body is a fault: destroy, so the consumer's loop throws and the attempt retries.
      res.socket.setTimeout(idleMs, () => res.destroy(new Error(`GET ${url}: no bytes for ${idleMs} ms`)));
      resolve(res);
    });
    req.setTimeout(idleMs, () => req.destroy(new Error(`GET ${url}: no response for ${idleMs} ms`)));
    req.on('error', reject);
    req.end();
  });
}

// ---------------------------------------------------------------------------
// Paged acquisition (tables too large for the portal to export in one piece)
// ---------------------------------------------------------------------------

/**
 * Why paging exists, measured 2026-12-08: the SODA3 export of ACRIS Legals
 * (22.8 M rows) never sent a first byte within the portal's limit — curl saw an
 * empty reply at 302 s, the connector an HTTP 400 — while Master (17.1 M) took
 * ~150 s and References (8.8 M) 34 s. A filtered SODA3 export needs an
 * application token. SODA2 `/resource/<id>.csv` answers unauthenticated:
 * 200,000 rows in ~21 s, no Deprecation header.
 *
 * Keyset pagination: `$select=*,:id&$order=:id&$limit=N`, then
 * `$where=:id > '<last :id>'`. The server orders and compares :id itself, so the
 * pages tile the table without overlap whatever :id looks like. Every page
 * carries `X-SODA2-Truth-Last-Modified`; all pages must state the same value,
 * or the table changed mid-read and the acquisition is refused. The artifact is
 * the pages' rows concatenated under one header (the trailing `:id` column kept
 * as the row's provenance); its sha256 is our retrieval's identity, and the
 * page ledger (rows, bytes, sha256, last :id per page) is recorded with it.
 */
export type SocrataPage = { readonly index: number; readonly rows: number; readonly bytes: number; readonly sha256: string; readonly lastId: string };

export type SocrataPagedExport = SocrataExport & {
  readonly mode: 'paged';
  readonly truthLastModified: string;
  readonly pages: readonly SocrataPage[];
  readonly rows: number;
  /** A page stated a different truth timestamp than the first: the table moved mid-read. */
  readonly truthChangedDuringRead: boolean;
};

export function resourceCsvUrl(domain: string, viewId: string, pageSize: number, afterId: string | null): string {
  assertDomainAndView(domain, viewId);
  const q = new URLSearchParams({ $select: '*,:id', $order: ':id', $limit: String(pageSize) });
  if (afterId !== null) q.set('$where', `:id > '${afterId.replace(/'/g, "''")}'`);
  return `https://${domain}/resource/${viewId}.csv?${q.toString()}`;
}

/** Splits page text into its header and body, counting records (quote-aware) and returning the last one. */
export function scanCsvPage(text: string): { header: string; body: string; rows: number; lastRecord: string | null } {
  let i = 0; let inQuotes = false; let start = 0; let rows = -1; let header = ''; let bodyStart = 0;
  let lastStart = -1; let lastEnd = -1;
  const n = text.length;
  for (; i <= n; i++) {
    const ch = i < n ? text.charCodeAt(i) : 10;
    if (ch === 34) { inQuotes = !inQuotes; continue; }
    if (ch === 10 && !inQuotes) {
      if (i > start) {
        rows += 1;
        if (rows === 0) { header = text.slice(start, i); bodyStart = i + 1; }
        else { lastStart = start; lastEnd = i; }
      }
      start = i + 1;
    }
  }
  if (inQuotes) fail('PARSE', 'page ends inside a quoted field');
  return { header, body: text.slice(bodyStart).replace(/\n*$/, ''), rows: Math.max(0, rows), lastRecord: lastStart >= 0 ? text.slice(lastStart, lastEnd) : null };
}


export async function downloadSocrataPaged(
  before: SocrataViewMeta,
  artifactStore: StreamingArtifactStore,
  archiveInput: Omit<StreamingArchiveInput, 'originalUrl'>,
  deps: SocrataDeps = {},
): Promise<SocrataPagedExport> {
  const pageSize = deps.pageSize ?? 200_000;
  // A paged table is ~100 requests over an hour; one portal outage longer than
  // the single-request window (6 attempts, ~1 min of backoff) cost DF-0R a
  // whole Legals download. Pages get ~8 minutes of patience instead; Retry-After
  // is still honoured, and the caller may override either bound.
  const pageDeps: SocrataDeps = { ...deps, maxAttempts: deps.maxAttempts ?? PAGE_ATTEMPTS, maxDelayMs: deps.maxDelayMs ?? DEFAULT_MAX_DELAY_MS };
  const started = Date.now();
  const firstUrl = resourceCsvUrl(before.domain, before.viewId, pageSize, null);
  let truth: string | null = null;
  let truthChanged = false;
  let header: string | null = null;
  const pages: SocrataPage[] = [];
  let byteLength = 0; let rows = 0;
  const artifact = await artifactStore.archiveStream({ ...archiveInput, originalUrl: firstUrl }, async (sink) => {
    const enc = new TextEncoder();
    const put = async (s: string): Promise<void> => { const b = enc.encode(s); byteLength += b.byteLength; await sink.write(b); };
    let afterId: string | null = null;
    for (let index = 0; ; index++) {
      const url = resourceCsvUrl(before.domain, before.viewId, pageSize, afterId);
      const { text, pageTruth } = await politeRequest(url, async (r) => ({ text: await r.text(), pageTruth: r.headers.get('x-soda2-truth-last-modified') }), pageDeps);
      if (pageTruth === null) fail('PARSE', `${url}: no X-SODA2-Truth-Last-Modified header`);
      if (truth === null) truth = pageTruth; else if (pageTruth !== truth) truthChanged = true;
      const page = scanCsvPage(text);
      if (header === null) {
        header = page.header;
        if (!header.endsWith('":id"')) fail('PARSE', `${before.viewId}: page header does not end with the :id column`);
        await put(`${header}\n`);
      } else if (page.header !== header) {
        fail('PARSE', `${before.viewId}: page ${index} header differs from page 0`);
      }
      if (page.rows > 0) await put(`${page.body}\n`);
      const last = page.lastRecord === null ? null : splitCsvRecord(page.lastRecord);
      // Flattened: a cell is a slice of the page text, and V8 keeps a whole
      // parent string alive behind its slices. Stored in the ledger unflattened,
      // every page's 25-50 MB text stayed reachable: the acquisition died at a
      // 1 GB heap forty pages in.
      const lastId = last === null ? '' : flatString(last[last.length - 1] ?? '');
      pages.push({ index, rows: page.rows, bytes: text.length, sha256: sha256(text), lastId });
      rows += page.rows;
      if (page.rows < pageSize) break;
      if (lastId === '' || lastId === afterId) fail('PARSE', `${before.viewId}: page ${index} did not advance the :id keyset`);
      afterId = lastId;
    }
  });
  const after = await fetchViewMetadata(before.domain, before.viewId, deps);
  return {
    mode: 'paged', artifact, before, after,
    changedDuringRead: truthChanged || after.rowsUpdatedAt !== before.rowsUpdatedAt || after.columnsDigest !== before.columnsDigest,
    truthChangedDuringRead: truthChanged, truthLastModified: truth ?? '', pages, rows,
    byteLength, ms: Date.now() - started, url: firstUrl,
  };
}

// ---------------------------------------------------------------------------
// Authoritative row count
// ---------------------------------------------------------------------------

/**
 * The publisher's row count as its query engine computes it
 * (`$select=count(*)`), stamped with the X-SODA2-Truth-Last-Modified of the
 * state it counted.
 *
 * The metadata's `cachedRowCount` is not this: Socrata refreshes that cache on
 * its own schedule. For DF-0R's certified release it said 46,614,049 Parties
 * rows while count(*) at the very truth timestamp the pages carried said
 * 46,772,868 — the number of distinct :id rows retrieved.
 */
export type SocrataRowCount = { readonly count: number; readonly truthLastModified: string; readonly url: string };

export function resourceCountUrl(domain: string, viewId: string): string {
  assertDomainAndView(domain, viewId);
  return `https://${domain}/resource/${viewId}.json?${new URLSearchParams({ $select: 'count(*)' }).toString()}`;
}

export async function countSocrataRows(meta: SocrataViewMeta, deps: SocrataDeps = {}): Promise<SocrataRowCount> {
  const url = resourceCountUrl(meta.domain, meta.viewId);
  // A count scans the table server-side; it gets the pages' outage window.
  const countDeps: SocrataDeps = { ...deps, maxAttempts: deps.maxAttempts ?? PAGE_ATTEMPTS, maxDelayMs: deps.maxDelayMs ?? DEFAULT_MAX_DELAY_MS };
  const { body, truth } = await politeRequest(url, async (r) => ({ body: (await r.json()) as unknown, truth: r.headers.get('x-soda2-truth-last-modified') }), countDeps);
  if (truth === null) fail('PARSE', `${url}: no X-SODA2-Truth-Last-Modified header`);
  const row = Array.isArray(body) && body.length === 1 && body[0] !== null && typeof body[0] === 'object' ? (body[0] as Record<string, unknown>) : null;
  const values = row === null ? [] : Object.values(row);
  const raw = values.length === 1 ? values[0] : undefined;
  const count = typeof raw === 'string' && /^[0-9]+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isSafeInteger(count)) fail('PARSE', `${url}: count(*) answered ${JSON.stringify(body).slice(0, 200)}`);
  return { count, truthLastModified: truth, url };
}

// ---------------------------------------------------------------------------
// Snapshot consistency across tables published together
// ---------------------------------------------------------------------------

export type SnapshotConsistency = {
  readonly consistent: boolean;
  readonly reasons: readonly string[];
  /** Spread of the tables' rowsUpdatedAt, in seconds. */
  readonly updateSpreadSeconds: number;
};

/**
 * Whether several independently published tables describe one publication.
 *
 * Two conditions, both measured: no table moved while it was read, and every
 * table's rowsUpdatedAt falls inside `windowSeconds` of the others (one
 * publisher refresh writes all of them minutes apart). Content-level agreement
 * (the rows' own good-through dates, referential integrity) is checked by the
 * caller over the bytes; this is the metadata half.
 */
export function checkSnapshotConsistency(
  exports: readonly Pick<SocrataExport, 'before' | 'after' | 'changedDuringRead'>[],
  windowSeconds: number,
): SnapshotConsistency {
  const reasons: string[] = [];
  for (const e of exports) {
    if (e.changedDuringRead) {
      reasons.push(`${e.before.viewId} changed during the read (rowsUpdatedAt ${e.before.rowsUpdatedAt} → ${e.after.rowsUpdatedAt})`);
    }
  }
  const times = exports.map((e) => Date.parse(e.after.rowsUpdatedAt));
  const spread = times.length === 0 ? 0 : (Math.max(...times) - Math.min(...times)) / 1000;
  if (spread > windowSeconds) {
    reasons.push(`tables were last updated ${spread}s apart, more than the ${windowSeconds}s one publication spans`);
  }
  return { consistent: reasons.length === 0, reasons, updateSpreadSeconds: spread };
}
