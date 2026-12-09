/**
 * From four independently published tables to one stream of documents (DF-0R).
 *
 * ACRIS is relational: a document is one Master row plus its Legals (lots),
 * Parties and References, joined on DOCUMENT ID. At ~95 million rows the join
 * cannot be held in memory, and a single external sort over all of it would
 * spend most of its time in a 64-way linear merge. So:
 *
 *   stage    each table's export is read once, verified, header-checked, and
 *            every row is written as one join line
 *              `<documentId>\t<rank>\t<JSON cells>`
 *            into a gzip BUCKET chosen by the first four characters of the
 *            document id (the year, or the FT_/BK_ legacy prefixes).
 *   sort     buckets are sorted one at a time, in ascending prefix order, with
 *            the existing bounded external sort. Concatenated, they are in
 *            global key order: a key's bucket is its own prefix.
 *   join     the sorted stream is grouped by document id; a group carries the
 *            Master row (rank 0) first, then lots, parties, references.
 *
 * Peak memory is one sort chunk plus one document group, whatever the table
 * sizes. Peak scratch is the gzip buckets (≈ the exports at gzip level 1) plus
 * one bucket's spills. Every byte written here is owner-only: Parties rows
 * carry names and addresses.
 */
import { createWriteStream } from 'node:fs';
import { mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fail } from '../../core/errors.ts';
import { externalSort, type SortOptions } from '../../core/external-sort.ts';
import { flatString, gzipLineWriter, readLines, type LineWriter } from '../../core/lines.ts';
import {
  ACRIS_TABLES,
  type AcrisTableName,
  assertHeader,
  canonicalCells,
  headerForm,
  isAcrisDocumentId,
  parseAcrisDate,
  splitCsvRecord,
} from './tables.ts';

const MAX_RECORD_CHARS = 1 << 20;

export type TableStageStats = {
  readonly table: AcrisTableName;
  rows: number;
  /** Rows refused before the join, by reason. Never dropped silently. */
  readonly quarantined: Record<string, number>;
  /** Highest GOOD THROUGH DATE in the table: the publication cycle it reflects. */
  maxGoodThrough: string | null;
  /** Rows per GOOD THROUGH DATE (the per-row refresh stamp). */
  readonly goodThroughHistogram: Record<string, number>;
  readonly headerDrift: readonly string[];
};

/** Reads one export (header + rows) and calls `emit` for every joinable row. */
export async function stageTable(
  table: Exclude<AcrisTableName, 'control_codes'>,
  lines: AsyncIterable<string>,
  emit: (documentId: string, line: string) => Promise<void> | void,
): Promise<TableStageStats> {
  const spec = ACRIS_TABLES[table];
  const stats: TableStageStats = {
    table, rows: 0, quarantined: {}, maxGoodThrough: null, goodThroughHistogram: {}, headerDrift: [],
  };
  const quarantine = (reason: string): void => { stats.quarantined[reason] = (stats.quarantined[reason] ?? 0) + 1; };
  let pending = '';
  let header = true;
  let form: 'export' | 'paged' | null = null;
  let width = 0;
  let physical = 0;
  for await (const line of lines) {
    physical += 1;
    // Lines arrive lossless (empty ones included): an empty line inside a
    // quoted field is part of the value; between records it is formatting.
    if (pending === '' && line === '') continue;
    pending = pending === '' ? line : `${pending}\n${line}`;
    if (pending.length > MAX_RECORD_CHARS) fail('PARSE', `${table}: a record exceeded ${MAX_RECORD_CHARS} characters (unterminated quote)`);
    let cells: string[] | null;
    try {
      cells = splitCsvRecord(pending);
    } catch {
      // The parser's own message quotes the text around the fault, and in
      // Parties that text is a name or an address. Position only.
      fail('PARSE', `${table}: malformed CSV record ending at physical line ${physical} (record ${stats.rows + 1}); row text withheld`);
    }
    if (cells === null) continue;
    pending = '';
    if (header) {
      header = false;
      form = headerForm(spec, cells);
      if (form === null) return { ...stats, headerDrift: assertHeader(spec, cells) };
      width = form === 'export' ? spec.header.length : spec.fieldNames.length + 1;
      continue;
    }
    stats.rows += 1;
    if (cells.length !== width) { quarantine('COLUMN_COUNT'); continue; }
    const documentId = (cells[spec.documentIdColumn as number] as string).trim();
    if (!isAcrisDocumentId(documentId)) { quarantine('DOCUMENT_ID_MALFORMED'); continue; }
    let goodThrough: string | null;
    try {
      goodThrough = parseAcrisDate(cells[spec.goodThroughColumn as number] as string);
    } catch {
      quarantine('GOOD_THROUGH_UNPARSEABLE');
      continue;
    }
    const g = goodThrough ?? 'null';
    stats.goodThroughHistogram[g] = (stats.goodThroughHistogram[g] ?? 0) + 1;
    if (goodThrough !== null && (stats.maxGoodThrough === null || goodThrough > stats.maxGoodThrough)) stats.maxGoodThrough = goodThrough;
    let canonical: string[];
    try {
      canonical = canonicalCells(spec, cells);
    } catch {
      quarantine('CELL_UNPARSEABLE');
      continue;
    }
    // Copied, not sliced: `documentId` is a slice of the read chunk, and a line
    // buffered in a rarely-fed bucket (1966, FT_4) waits for 1 MiB of company
    // before it is flushed. Holding the slice kept every chunk alive behind it:
    // staged in :id order (document-random), Legals exhausted a 1 GiB heap.
    const id = flatString(documentId);
    const flushing = emit(id, `${id}\t${spec.rank}\t${JSON.stringify(canonical)}`);
    if (flushing !== undefined) await flushing;
  }
  if (pending !== '') fail('PARSE', `${table}: the export ends inside a quoted field`);
  if (header) fail('PARSE', `${table}: the export is empty (no header)`);
  return stats;
}

// ---------------------------------------------------------------------------
// Buckets
// ---------------------------------------------------------------------------

export const BUCKET_PREFIX_CHARS = 4;

export type BucketSet = {
  /**
   * Buffers the line in its bucket; returns a promise only when that bucket's
   * buffer is flushed (≈ 1 MiB at a time), so the hot path awaits nothing.
   */
  write(documentId: string, line: string): Promise<void> | void;
  close(): Promise<void>;
  /** Bucket keys in ascending order (after close). */
  keys(): readonly string[];
  lines(key: string): AsyncGenerator<string>;
  remove(key: string): Promise<void>;
  readonly dir: string;
};

export function bucketKeyOf(documentId: string, prefixChars: number): string {
  const prefix = documentId.slice(0, prefixChars);
  // File-safe: document ids are [0-9A-Z_], so the prefix already is.
  if (!/^[0-9A-Z_]+$/.test(prefix)) fail('PARSE', `document id prefix ${JSON.stringify(prefix)} is not file-safe`);
  return prefix;
}

const BUCKET_FLUSH_CHARS = 1 << 20;

/** All buckets together never buffer more than this before the fullest is flushed. */
export const BUCKET_TOTAL_BUFFER_CHARS = 32 << 20;

/**
 * `prefixChars`: how much of the key names its bucket (default 4: a document
 * id's year). Memory is bounded twice: per bucket (≈ 1 MiB, then flushed) and
 * across buckets (`totalBufferChars`, then the fullest bucket is flushed), so
 * the bound holds however many buckets the keys spread over.
 */
export async function createBucketSet(dir: string, prefixChars = BUCKET_PREFIX_CHARS, totalBufferChars = BUCKET_TOTAL_BUFFER_CHARS): Promise<BucketSet> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const writers = new Map<string, LineWriter>();
  const buffers = new Map<string, { lines: string[]; chars: number }>();
  let closed: string[] | null = null;
  let buffered = 0;
  const path = (key: string): string => join(dir, `b-${key}.ndjson.gz`);
  const flush = async (key: string): Promise<void> => {
    const buf = buffers.get(key);
    if (buf === undefined || buf.lines.length === 0) return;
    buffered -= buf.chars;
    let w = writers.get(key);
    if (w === undefined) {
      w = gzipLineWriter(createWriteStream(path(key), { mode: 0o600, flags: 'a' }));
      writers.set(key, w);
    }
    // One write per ~1 MiB block: the writer appends the final newline.
    const block = buf.lines.join('\n');
    buf.lines = [];
    buf.chars = 0;
    await w.write(block);
  };
  return {
    dir,
    write(documentId, line) {
      const key = bucketKeyOf(documentId, prefixChars);
      let buf = buffers.get(key);
      if (buf === undefined) { buf = { lines: [], chars: 0 }; buffers.set(key, buf); }
      // Copied flat: a caller's line is often a template over slices of a far
      // longer string (a document id sliced from a joined Parties line), and a
      // buffered slice keeps its whole parent alive. Counted in characters,
      // the buffers looked small while the heap behind them filled (DF-0R:
      // resolution keys exhausted a 1 GiB heap at 7.3 million documents).
      buf.lines.push(flatString(line));
      buf.chars += line.length + 1;
      buffered += line.length + 1;
      if (buf.chars >= BUCKET_FLUSH_CHARS) return flush(key);
      if (buffered >= totalBufferChars) {
        let fullest = key;
        let most = 0;
        for (const [k, b] of buffers) if (b.chars > most) { most = b.chars; fullest = k; }
        return flush(fullest);
      }
      return undefined;
    },
    async close() {
      for (const key of buffers.keys()) await flush(key);
      for (const w of writers.values()) await w.close();
      writers.clear();
      buffers.clear();
      buffered = 0;
      const names = await readdir(dir);
      closed = names.filter((n) => n.startsWith('b-') && n.endsWith('.ndjson.gz'))
        .map((n) => n.slice(2, -'.ndjson.gz'.length)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    },
    keys() {
      if (closed === null) fail('CONFIG', 'bucket set read before close');
      return closed;
    },
    async *lines(key) {
      yield* readLines(path(key));
    },
    async remove(key) {
      await rm(path(key), { force: true });
    },
  };
}

/**
 * Every staged line in global (documentId, rank, line) order, bucket by bucket.
 * A bucket's file is removed as soon as it has been sorted and drained, so the
 * scratch shrinks as the join advances.
 */
export async function* sortedJoinLines(
  buckets: BucketSet,
  sort: SortOptions,
  options: { keepBuckets?: boolean } = {},
): AsyncGenerator<string> {
  for (const key of buckets.keys()) {
    yield* externalSort(buckets.lines(key), joinKeyOf, sort);
    if (options.keepBuckets !== true) await buckets.remove(key);
  }
}

/** `<documentId>\t<rank>`: the line's join key. Ties are broken by the line itself (deterministic). */
export function joinKeyOf(line: string): string {
  const first = line.indexOf('\t');
  const second = line.indexOf('\t', first + 1);
  return line.slice(0, second);
}

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

export type AcrisDocumentGroup = {
  readonly documentId: string;
  /** Normally exactly one; zero is an orphan (children without a master), several a publisher duplicate. */
  readonly masters: readonly string[][];
  readonly legals: readonly string[][];
  readonly parties: readonly string[][];
  readonly references: readonly string[][];
};

/** Groups the sorted join stream into documents. Holds one document at a time. */
export async function* documentGroups(sorted: AsyncIterable<string>): AsyncGenerator<AcrisDocumentGroup> {
  let current: { documentId: string; masters: string[][]; legals: string[][]; parties: string[][]; references: string[][] } | null = null;
  let previousKey = '';
  for await (const line of sorted) {
    const t1 = line.indexOf('\t');
    const t2 = line.indexOf('\t', t1 + 1);
    const documentId = line.slice(0, t1);
    const key = line.slice(0, t2);
    if (key < previousKey) fail('PARSE', `join stream out of order at ${documentId}`);
    previousKey = key;
    const rank = line.slice(t1 + 1, t2);
    let cells: string[];
    try {
      cells = JSON.parse(line.slice(t2 + 1)) as string[];
    } catch {
      // V8 quotes the offending text in its message; a Parties line holds names.
      fail('PARSE', `join stream: unparseable staged line for document ${documentId}; text withheld`);
    }
    if (current === null || current.documentId !== documentId) {
      if (current !== null) yield current;
      current = { documentId, masters: [], legals: [], parties: [], references: [] };
    }
    switch (rank) {
      case '0': current.masters.push(cells); break;
      case '1': current.legals.push(cells); break;
      case '2': current.parties.push(cells); break;
      case '3': current.references.push(cells); break;
      default: fail('PARSE', `unknown table rank ${rank}`);
    }
  }
  if (current !== null) yield current;
}
