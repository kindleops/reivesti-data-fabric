/**
 * The four ACRIS real-property tables, plus the control-code table that types
 * them (DF-0R).
 *
 * Each spec pins the export's header exactly as the publisher's metadata names
 * the columns (`/api/views/<id>.json` → `columns[].name`), so a renamed,
 * added, removed or reordered column is schema drift and stops the run before
 * a row is joined. The References header really does end "REFERENCE BY CRFN "
 * with a trailing space; it is pinned as published.
 */
import { fail } from '../../core/errors.ts';
import { canonicalJson, sha256 } from '../../core/hash.ts';

export const ACRIS_DOMAIN = 'data.cityofnewyork.us';

export type AcrisTableName = 'master' | 'legals' | 'parties' | 'references' | 'control_codes';

export type AcrisTableSpec = {
  readonly table: AcrisTableName;
  readonly viewId: string;
  readonly title: string;
  /** The export header, exactly. */
  readonly header: readonly string[];
  /** Join order within one document: master first, so a group opens with its master row. */
  readonly rank: number;
  /** Column holding DOCUMENT ID, or null (control codes). */
  readonly documentIdColumn: number | null;
  /** Column holding GOOD THROUGH DATE, or null. */
  readonly goodThroughColumn: number | null;
  /** True when rows name people or carry their addresses: restricted plane only. */
  readonly restricted: boolean;
  /**
   * How the table is acquired. `export`: one SODA3 export. `paged`: SODA2 keyset
   * pages — for tables the portal cannot export in one piece (measured: Legals'
   * export never started within the portal's limit; Parties is twice its size;
   * during certification References' export sent no byte in 20 minutes, then
   * References and Control Codes exports answered 400 "no secondaries").
   */
  readonly acquisition: 'export' | 'paged';
  /** The SODA2 field names, in the same order as `header` (the paged header adds `:id`). */
  readonly fieldNames: readonly string[];
  /** Per column: d = date, n = number, t = text. Canonicalized at staging so both forms digest alike. */
  readonly kinds: string;
};

export const ACRIS_TABLES: Readonly<Record<AcrisTableName, AcrisTableSpec>> = {
  master: {
    table: 'master', viewId: 'bnx9-e6tj', title: 'ACRIS - Real Property Master', rank: 0,
    header: ['DOCUMENT ID', 'RECORD TYPE', 'CRFN', 'BOROUGH', 'DOC. TYPE', 'DOC. DATE', 'DOC. AMOUNT',
      'RECORDED / FILED', 'MODIFIED DATE', 'REEL YEAR', 'REEL NBR', 'REEL PAGE', '% TRANSFERRED', 'GOOD THROUGH DATE'],
    documentIdColumn: 0, goodThroughColumn: 13, restricted: false,
    acquisition: 'export',
    fieldNames: ['document_id', 'record_type', 'crfn', 'recorded_borough', 'doc_type', 'document_date', 'document_amt', 'recorded_datetime', 'modified_date', 'reel_yr', 'reel_nbr', 'reel_pg', 'percent_trans', 'good_through_date'],
    kinds: 'tttntdnddnnnnd',
  },
  legals: {
    table: 'legals', viewId: '8h5j-fqxa', title: 'ACRIS - Real Property Legals', rank: 1,
    header: ['DOCUMENT ID', 'RECORD TYPE', 'BOROUGH', 'BLOCK', 'LOT', 'EASEMENT', 'PARTIAL LOT', 'AIR RIGHTS',
      'SUBTERRANEAN RIGHTS', 'PROPERTY TYPE', 'STREET NUMBER', 'STREET NAME', 'UNIT', 'GOOD THROUGH DATE'],
    documentIdColumn: 0, goodThroughColumn: 13, restricted: false,
    acquisition: 'paged',
    fieldNames: ['document_id', 'record_type', 'borough', 'block', 'lot', 'easement', 'partial_lot', 'air_rights', 'subterranean_rights', 'property_type', 'street_number', 'street_name', 'unit', 'good_through_date'],
    kinds: 'ttnnnttttttttd',
  },
  parties: {
    table: 'parties', viewId: '636b-3b5g', title: 'ACRIS - Real Property Parties', rank: 2,
    header: ['DOCUMENT ID', 'RECORD TYPE', 'PARTY TYPE', 'NAME', 'ADDRESS 1', 'ADDRESS 2', 'COUNTRY', 'CITY',
      'STATE', 'ZIP', 'GOOD THROUGH DATE'],
    documentIdColumn: 0, goodThroughColumn: 10, restricted: true,
    acquisition: 'paged',
    fieldNames: ['document_id', 'record_type', 'party_type', 'name', 'address_1', 'address_2', 'country', 'city', 'state', 'zip', 'good_through_date'],
    kinds: 'ttttttttttd',
  },
  references: {
    table: 'references', viewId: 'pwkr-dpni', title: 'ACRIS - Real Property References', rank: 3,
    header: ['DOCUMENT ID', 'RECORD TYPE', 'REFERENCE BY CRFN ', 'REFERENCE BY DOC ID', 'REFERENCE BY REEL YEAR',
      'REFERENCE BY REEL BOROUGH', 'REFERENCE BY REEL NBR', 'REFERENCE BY REEL PAGE', 'Not_Used_1', 'Not_Used_2',
      'GOOD THROUGH DATE'],
    documentIdColumn: 0, goodThroughColumn: 10, restricted: false,
    acquisition: 'paged',
    fieldNames: ['document_id', 'record_type', 'reference_by_crfn_', 'reference_by_doc_id', 'reference_by_reel_year', 'reference_by_reel_borough', 'reference_by_reel_nbr', 'reference_by_reel_page', 'not_used_1', 'not_used_2', 'good_through_date'],
    kinds: 'ttttnnnnttd',
  },
  control_codes: {
    table: 'control_codes', viewId: '7isb-wh4c', title: 'ACRIS - Document Control Codes', rank: 9,
    header: ['RECORD TYPE', 'DOC. TYPE', 'DOC. TYPE DESCRIPTION', 'CLASS CODE DESCRIPTION', 'PARTY1 TYPE',
      'PARTY2 TYPE', 'PARTY3 TYPE'],
    documentIdColumn: null, goodThroughColumn: null, restricted: false,
    acquisition: 'paged',
    fieldNames: ['record_type', 'doc__type', 'doc__type_description', 'class_code_description', 'party1_type', 'party2_type', 'party3_type'],
    kinds: 'ttttttt',
  },
};

/** The four relational tables, in join order. */
export const ACRIS_RELATIONAL_TABLES: readonly AcrisTableName[] = ['master', 'legals', 'parties', 'references'];
export const ACRIS_ALL_TABLES: readonly AcrisTableName[] = [...ACRIS_RELATIONAL_TABLES, 'control_codes'];

export const ACRIS_SCHEMA_VERSION = 'nyc_acris_export_v1';
export const ACRIS_SCHEMA_DIGEST = sha256(canonicalJson(ACRIS_ALL_TABLES.map((t) => [t, ACRIS_TABLES[t].header])));

/** Borough code → county FIPS and the borough's SWIS (as the NY statewide parcel layer states it). */
export const ACRIS_BOROUGHS: Readonly<Record<string, { readonly name: string; readonly countyFips: string; readonly swis: string }>> = {
  '1': { name: 'Manhattan', countyFips: '36061', swis: '620100' },
  '2': { name: 'Bronx', countyFips: '36005', swis: '600100' },
  '3': { name: 'Brooklyn', countyFips: '36047', swis: '610100' },
  '4': { name: 'Queens', countyFips: '36081', swis: '630100' },
  '5': { name: 'Staten Island', countyFips: '36085', swis: '640100' },
};

/** Counties whose documents ACRIS records. Staten Island's are with the Richmond County Clerk. */
export const ACRIS_RECORDING_COUNTIES: readonly string[] = ['36005', '36047', '36061', '36081'];

// ---------------------------------------------------------------------------
// Reading an export row
// ---------------------------------------------------------------------------

/** Splits one CSV record (re-exported from core: the Socrata transport uses the same splitter). */
export { splitCsvRecord } from '../../core/csv.ts';

const MONTHS: Readonly<Record<string, string>> = {
  Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06',
  Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12',
};

/** `MM/DD/YYYY` → `YYYY-MM-DD`, refusing a date the calendar does not have. */
function usDate(v: string): string | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(v);
  if (m === null) return null;
  const iso = `${m[3]}-${m[1]}-${m[2]}`;
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso) fail('PARSE', `impossible ACRIS date ${JSON.stringify(v)}`);
  return iso;
}

/**
 * An ACRIS date to ISO, from any of the three forms the portal has served:
 * the SODA3 export's `MM/DD/YYYY` (what the Master export carried at
 * certification, 2026-12-08: every date column, no time of day), the older
 * export form `2026 Oct 31 12:00:00 AM`, and SODA's own ISO form (the paged
 * tables). Date-only values (midnight) come back as `YYYY-MM-DD`; others as
 * `YYYY-MM-DDTHH:MM:SS` (local recording time, no zone — ACRIS states none).
 * Empty → null. Anything else is a parse error, not a silent null.
 */
export function parseAcrisDate(raw: string): string | null {
  const v = raw.trim();
  if (v === '') return null;
  const us = usDate(v);
  if (us !== null) return us;
  const m = /^(\d{4}) ([A-Z][a-z]{2}) (\d{2}) (\d{2}):(\d{2}):(\d{2}) (AM|PM)$/.exec(v);
  if (m === null) {
    // SODA's own ISO form, accepted so the same parser reads a query result.
    const iso = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}:\d{2})(?:\.\d+)?)?$/.exec(v);
    if (iso === null) fail('PARSE', `unrecognised ACRIS date ${JSON.stringify(v)}`);
    return iso[2] === undefined || iso[2] === '00:00:00' ? iso[1] as string : `${iso[1]}T${iso[2]}`;
  }
  const month = MONTHS[m[2] as string];
  if (month === undefined) fail('PARSE', `unrecognised month in ACRIS date ${JSON.stringify(v)}`);
  let hour = Number(m[4]) % 12;
  if (m[7] === 'PM') hour += 12;
  const date = `${m[1]}-${month}-${m[3]}`;
  if (hour === 0 && m[5] === '00' && m[6] === '00') return date;
  return `${date}T${String(hour).padStart(2, '0')}:${m[5]}:${m[6]}`;
}

/** A plain decimal number or null. Commas are not part of the export's numbers. */
export function parseAcrisNumber(raw: string): number | null {
  const v = raw.trim();
  if (v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n)) fail('PARSE', `unrecognised ACRIS number ${JSON.stringify(v)}`);
  return n;
}

/**
 * Which acquisition form a header is: the SODA3 export (display names) or the
 * SODA2 pages (field names + `:id`). Anything else is drift.
 */
export function headerForm(spec: AcrisTableSpec, cells: readonly string[]): 'export' | 'paged' | null {
  if (cells.length === spec.header.length && cells.every((c, i) => c === spec.header[i])) return 'export';
  if (cells.length === spec.fieldNames.length + 1 && cells[cells.length - 1] === ':id'
    && spec.fieldNames.every((f, i) => cells[i] === f)) return 'paged';
  return null;
}

/**
 * One row's cells in canonical form, whichever form they came in: dates as
 * `parseAcrisDate` writes them, numbers as `String(Number(v))`, text verbatim.
 * The paged form's trailing `:id` is dropped. Same row → same cells → same digest.
 */
export function canonicalCells(spec: AcrisTableSpec, cells: readonly string[]): string[] {
  const out: string[] = new Array(spec.kinds.length);
  for (let i = 0; i < spec.kinds.length; i++) {
    const v = cells[i] ?? '';
    const k = spec.kinds[i];
    if (k === 'd') out[i] = parseAcrisDate(v) ?? '';
    else if (k === 'n') { const t = v.trim(); out[i] = t === '' ? '' : String(parseAcrisNumber(t)); }
    else out[i] = v;
  }
  return out;
}

export function assertHeader(spec: AcrisTableSpec, cells: readonly string[]): readonly string[] {
  if (headerForm(spec, cells) !== null) return [];
  const drift: string[] = [];
  if (cells.length !== spec.header.length) drift.push(`${spec.table}: ${cells.length} columns, pinned ${spec.header.length}`);
  for (let i = 0; i < Math.max(cells.length, spec.header.length); i++) {
    if (cells[i] !== spec.header[i]) drift.push(`${spec.table}: column ${i} is ${JSON.stringify(cells[i] ?? null)}, pinned ${JSON.stringify(spec.header[i] ?? null)}`);
  }
  return drift;
}

/** ACRIS DOCUMENT ID: 16 characters (years, or the FT_/BK_ legacy forms). */
export function isAcrisDocumentId(value: string): boolean {
  return /^[0-9A-Z_]{16}$/.test(value);
}
