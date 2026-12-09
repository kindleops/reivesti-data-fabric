/**
 * DF-0R — NYC ACRIS recorded-instrument intelligence.
 *
 * Every acceptance criterion that can be exercised without the publisher is
 * exercised here against a mock Socrata portal and a real (temporary) estate:
 * the transport, the four-table snapshot rules, the join, the taxonomy, the
 * amount semantics, the restricted plane, BBL linkage, change detection,
 * table-level incremental acquisition, NOOP, network-off replay, determinism
 * under a different sort chunk, and the property partitions left untouched.
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import test from 'node:test';
import { createStreamingArtifactStore } from '../src/archive/artifact-store.ts';
import { createStreamingFilesystemObjectStore } from '../src/archive/object-store.ts';
import { countyPartition } from '../src/canonical/partitions.ts';
import { nyParcelIdentity } from '../src/connectors/ny-statewide-parcels/identity.ts';
import { bblOf, normalizeAcrisDocument, ACRIS_PUBLIC_FIELD_ORIGIN, ACRIS_SOURCE_ID, copiedPublicText, documentResolutionKeys, referenceResolutionKey } from '../src/connectors/nyc-acris/normalize.ts';
import { discoverAcris, runAcrisPipeline, type AcrisRunReport } from '../src/connectors/nyc-acris/pipeline.ts';
import { createInstrumentStore } from '../src/runtime/instrument-store.ts';
import { createLocalBackend } from '../src/archive/artifact-backend.ts';
import { ACRIS_BOROUGHS, ACRIS_TABLES, parseAcrisDate, splitCsvRecord } from '../src/connectors/nyc-acris/tables.ts';
import { ACRIS_DOC_TYPE_FAMILY, ACRIS_PARTY_ROLES, classifyAcrisDocType, partyRoleOf } from '../src/connectors/nyc-acris/taxonomy.ts';
import { createPartitionStore } from '../src/runtime/partition-store.ts';
import { checkSnapshotConsistency, exportCsvUrl, parseViewMetadata, politeRequest, retryDelayMs, SOCRATA_MAX_RETRY_AFTER_MS, socrataReleaseFingerprint } from '../src/runtime/socrata.ts';
import { tempRoot } from './helpers.ts';

// ---------------------------------------------------------------------------
// A mock Socrata portal
// ---------------------------------------------------------------------------

type Table = 'master' | 'legals' | 'parties' | 'references' | 'control_codes';
const q = (v: string): string => (v === '' ? '' : `"${v.replace(/"/g, '""')}"`);
const csv = (header: readonly string[], rows: readonly (readonly string[])[]): string =>
  `${[header, ...rows].map((r) => r.map(q).join(',')).join('\n')}\n`;

const GT = '2026 Oct 31 12:00:00 AM';
const OLD_GT = '2015 Jul 31 12:00:00 AM';

function fixtureTables(): Record<Table, string[][]> {
  return {
    master: [
      // A deed in Manhattan with a stated amount, a mortgage, its satisfaction, a lien, a condo-unit deed.
      ['2024010100000001', 'A', '2024000000001', '1', 'DEED', '2024 Jan 02 12:00:00 AM', '1250000', '2024 Jan 05 09:30:00 AM', '2024 Jan 06 12:00:00 AM', '0', '0', '0', '100', GT],
      ['2024010100000002', 'A', '2024000000002', '1', 'MTGE', '2024 Jan 02 12:00:00 AM', '900000', '2024 Jan 05 09:31:00 AM', '', '0', '0', '0', '0', GT],
      ['2025060100000003', 'A', '2025000000003', '1', 'SAT', '2025 Jun 01 12:00:00 AM', '0', '2025 Jun 03 10:00:00 AM', '', '0', '0', '0', '0', OLD_GT],
      ['2024020200000004', 'A', '2024000000004', '3', 'FL', '', '15000', '2024 Feb 02 12:00:00 AM', '', '0', '0', '0', '0', GT],
      ['2024030300000005', 'A', '2024000000005', '4', 'DEED', '', '650000', '2024 Mar 03 12:00:00 AM', '', '0', '0', '0', '100', GT],
      // Recorded in a borough ACRIS does not record (Staten Island): quarantined, never a row.
      ['2024040400000006', 'A', '2024000000006', '5', 'DEED', '', '1', '2024 Apr 04 12:00:00 AM', '', '0', '0', '0', '100', GT],
      // A code the taxonomy does not know.
      ['2024050500000007', 'A', '2024000000007', '2', 'ZZZZ', '', '', '2024 May 05 12:00:00 AM', '', '0', '0', '0', '', GT],
    ],
    legals: [
      ['2024010100000001', 'L', '1', '123', '45', 'N', '', 'N', 'N', 'SC', '10', 'MAIN STREET', '', GT],
      ['2024010100000002', 'L', '1', '123', '45', 'N', '', 'N', 'N', 'SC', '10', 'MAIN STREET', '', GT],
      ['2025060100000003', 'L', '1', '123', '45', 'N', '', 'N', 'N', 'SC', '10', 'MAIN STREET', '', OLD_GT],
      ['2024020200000004', 'L', '3', '7000', '12', 'N', '', 'N', 'N', 'D1', '200', 'OCEAN AVE', '', GT],
      ['2024030300000005', 'L', '4', '500', '1002', 'N', '', 'N', 'N', 'SP', '5', 'QUEENS BLVD', '7A', GT],
      ['2024040400000006', 'L', '5', '1', '1', 'N', '', 'N', 'N', 'A1', '1', 'BAY ST', '', GT],
      // An orphan: a lot whose document has no master row.
      ['2099999900000099', 'L', '1', '1', '1', 'N', '', 'N', 'N', 'A1', '1', 'NOWHERE', '', GT],
    ],
    parties: [
      ['2024010100000001', 'P', '1', 'SELLER PERSON', '1 ZQFIXTURE LANE', '', 'US', 'NEW YORK', 'NY', '10001', GT],
      ['2024010100000001', 'P', '2', 'BUYER PERSON', '2 ZQFIXTURE LANE', 'APT 3', 'US', 'NEW YORK', 'NY', '10002', GT],
      ['2024010100000002', 'P', '1', 'BUYER PERSON', '2 ZQFIXTURE LANE', '', 'US', 'NEW YORK', 'NY', '10002', GT],
      ['2024010100000002', 'P', '2', 'EXAMPLE BANK NA', '3 ZQFIXTURE PLAZA', '', 'US', 'CHARLOTTE', 'NC', '28202', GT],
      ['2025060100000003', 'P', '1', 'BUYER PERSON', '', '', '', '', '', '', OLD_GT],
      ['2025060100000003', 'P', '2', 'EXAMPLE BANK NA', '', '', '', '', '', '', OLD_GT],
    ],
    references: [
      ['2025060100000003', 'X', '', '2024010100000002', '0', '0', '0', '0', '', '', OLD_GT],
      // A correction-style pointer by CRFN, refreshed in the latest cycle.
      ['2024020200000004', 'X', '2019000000001', '', '0', '0', '0', '0', '', '', GT],
    ],
    control_codes: Object.keys(ACRIS_DOC_TYPE_FAMILY).map((code) => ['D', code, `DESC ${code}`, 'CLASS', 'PARTY 1', 'PARTY 2', '']),
  };
}

type Portal = {
  tables: Record<Table, string[][]>;
  updatedAt: Record<Table, number>;
  headers: Record<Table, readonly string[]>;
  /** Overrides the SODA2 page header (field names + :id) for drift tests. */
  pagedHeaders?: Partial<Record<Table, readonly string[]>>;
  requests: string[];
  /** Applied after the export is served, before the second metadata read. */
  afterExport?: (t: Table) => void;
  offline?: boolean;
  /** `us`: the export writes dates as MM/DD/YYYY, no time — what the Master export served at certification. */
  exportDateForm?: 'named' | 'us';
  /** The metadata's cached count lags by this many rows (the certified release: Parties −158,819). */
  cacheLag?: Partial<Record<Table, number>>;
  /** count(*) answers this instead of the true row count. */
  countOverride?: Partial<Record<Table, number>>;
  /** count(*) carries this truth timestamp instead of the table's. */
  countTruthOverride?: Partial<Record<Table, string>>;
};

function portal(): Portal {
  const base = Date.parse('2026-11-10T17:34:00Z') / 1000;
  return {
    tables: fixtureTables(),
    updatedAt: { master: base + 240, legals: base, parties: base + 120, references: base + 180, control_codes: base - 86400 * 90 },
    headers: Object.fromEntries((Object.keys(ACRIS_TABLES) as Table[]).map((t) => [t, ACRIS_TABLES[t].header])) as Record<Table, readonly string[]>,
    requests: [],
  };
}

function mockFetch(p: Portal): typeof fetch {
  const byView = Object.fromEntries((Object.keys(ACRIS_TABLES) as Table[]).map((t) => [ACRIS_TABLES[t].viewId, t])) as Record<string, Table>;
  return (async (input: string | URL | Request) => {
    const url = String(input);
    if (p.offline) throw new Error(`network is off: ${url}`);
    p.requests.push(url);
    const meta = /\/api\/views\/([a-z0-9]{4}-[a-z0-9]{4})\.json$/.exec(url);
    if (meta) {
      const t = byView[meta[1] as string] as Table;
      return new Response(JSON.stringify({
        id: meta[1], name: ACRIS_TABLES[t].title, attribution: 'Department of Finance (DOF)', rowsUpdatedAt: p.updatedAt[t],
        columns: p.headers[t].map((name, i) => ({
          fieldName: name.toLowerCase().replace(/[^a-z0-9]+/g, '_'), name, dataTypeName: 'text',
          ...(i === 0 ? { cachedContents: { non_null: p.tables[t].length - (p.cacheLag?.[t] ?? 0), null: 0 } } : {}),
        })),
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    const count = /\/resource\/([a-z0-9]{4}-[a-z0-9]{4})\.json\?%24select=count%28\*%29$/.exec(url);
    if (count) {
      const t = byView[count[1] as string] as Table;
      const truth = p.countTruthOverride?.[t] ?? new Date(p.updatedAt[t] * 1000).toUTCString();
      return new Response(JSON.stringify([{ count: String(p.countOverride?.[t] ?? p.tables[t].length) }]), { status: 200, headers: { 'content-type': 'application/json', 'x-soda2-truth-last-modified': truth } });
    }
    const page = /\/resource\/([a-z0-9]{4}-[a-z0-9]{4})\.csv\?(.*)$/.exec(url);
    if (page) {
      // SODA2 keyset pages: field-name header + :id, ISO dates, truth header.
      const t = byView[page[1] as string] as Table;
      const params = new URLSearchParams(page[2]);
      const limit = Number(params.get('$limit'));
      const after = /:id > '([^']+)'/.exec(params.get('$where') ?? '')?.[1] ?? null;
      const spec = ACRIS_TABLES[t];
      const all = p.tables[t].map((r, i) => [...r.map((v, j) => (spec.kinds[j] === 'd' ? isoOf(v) : v)), `row-${String(i).padStart(6, '0')}`]);
      const rows = all.filter((r) => after === null || (r[r.length - 1] as string) > after).slice(0, limit);
      const body = csv(p.pagedHeaders?.[t] ?? [...spec.fieldNames, ':id'], rows);
      const truth = new Date(p.updatedAt[t] * 1000).toUTCString();
      p.afterExport?.(t);
      return new Response(body, { status: 200, headers: { 'content-type': 'text/csv', 'x-soda2-truth-last-modified': truth } });
    }
    const ex = /\/api\/v3\/views\/([a-z0-9]{4}-[a-z0-9]{4})\/export\.csv$/.exec(url);
    if (ex) {
      const t = byView[ex[1] as string] as Table;
      const spec = ACRIS_TABLES[t];
      const usOf = (v: string): string => { const d = parseAcrisDate(v); return d === null ? '' : `${d.slice(5, 7)}/${d.slice(8, 10)}/${d.slice(0, 4)}`; };
      const rows = p.exportDateForm === 'us' ? p.tables[t].map((r) => r.map((v, j) => (spec.kinds[j] === 'd' ? usOf(v) : v))) : p.tables[t];
      const body = csv(p.headers[t], rows);
      p.afterExport?.(t);
      return new Response(body, { status: 200, headers: { 'content-type': 'text/csv' } });
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
}

const fast = { sleep: async () => {}, rateLimiter: { acquire: async () => {} }, pageSize: 2 };
/** The export's date form → SODA2's ISO form. */
function isoOf(v: string): string {
  const d = parseAcrisDate(v);
  if (d === null) return '';
  return d.length === 10 ? `${d}T00:00:00.000` : `${d}.000`;
}
const PROBE = { async availableBytes() { return 1e12; }, async device() { return 1; }, async isTmpfs() { return false; }, freeMemoryBytes() { return 1e12; } };

/** A temporary estate whose Manhattan and Brooklyn property partitions hold the parcels the fixture names. */
async function estate(root: string): Promise<{ digests(): Promise<string> }> {
  const partitions = createPartitionStore(root);
  const seed = async (fips: string, swis: string, bbls: string[]): Promise<void> => {
    const writer = await partitions.beginProjection(countyPartition('PROPERTY_RESOLUTION', fips), 'run_seed');
    for (const bbl of bbls) {
      const id = nyParcelIdentity(fips, swis, bbl);
      await writer.write('resolutions', { propertyId: id.propertyId, countyFips: fips, normalizedParcel: id.normalizedParcel, state: 'resolved' });
    }
    await writer.commit({ inputDigest: 'seed', outputDigest: `seed-${fips}`, resolverVersion: 'seed', rowCount: bbls.length, inputRowCount: bbls.length, activatedAt: '2026-01-01T00:00:00Z', runId: 'run_seed' });
  };
  await seed('36061', '620100', ['1001230045']);
  await seed('36047', '610100', ['3070000012']);
  return {
    async digests() {
      const files: string[] = [];
      const walk = (d: string): void => {
        for (const n of readdirSync(d)) {
          const p = join(d, n);
          if (statSync(p).isDirectory()) walk(p); else files.push(`${p.slice(root.length)}\t${statSync(p).size}\t${readFileSync(p).toString('base64')}`);
        }
      };
      walk(join(root, 'derived', 'partitions'));
      return files.sort().join('\n');
    },
  };
}

async function run(root: string, p: Portal, extra: Partial<Parameters<typeof runAcrisPipeline>[0]> = {}): Promise<AcrisRunReport> {
  return runAcrisPipeline({
    varRoot: root,
    artifactStore: createStreamingArtifactStore(createStreamingFilesystemObjectStore(join(root, 'archive'))),
    http: { fetchImpl: mockFetch(p), ...fast },
    now: () => '2026-12-08T12:00:00.000Z',
    capacityProbe: PROBE,
    ...extra,
  });
}

const gz = (path: string): string[] => gunzipSync(readFileSync(path)).toString('utf8').split('\n').filter(Boolean);

// ---------------------------------------------------------------------------
// Units
// ---------------------------------------------------------------------------

test('csv: quoted fields, doubled quotes, empty cells and an open quote', () => {
  assert.deepEqual(splitCsvRecord('"A","B ""x""",,"C"'), ['A', 'B "x"', '', 'C']);
  assert.deepEqual(splitCsvRecord('"A",'), ['A', '']);
  assert.equal(splitCsvRecord('"A","open'), null);
  assert.deepEqual(splitCsvRecord('"A","line one\nline two"'), ['A', 'line one\nline two']);
});

test('dates: both export forms and the SODA ISO form, never a silent null', () => {
  assert.equal(parseAcrisDate('2026 Oct 31 12:00:00 AM'), '2026-10-31');
  assert.equal(parseAcrisDate('2024 Jan 05 09:30:00 AM'), '2024-01-05T09:30:00');
  assert.equal(parseAcrisDate('2024 Jan 05 12:15:00 PM'), '2024-01-05T12:15:00');
  assert.equal(parseAcrisDate('2024-01-05T00:00:00.000'), '2024-01-05');
  assert.equal(parseAcrisDate(''), null);
  assert.throws(() => parseAcrisDate('Jan 5 2024'));
  // The form the Master export carried at certification: every date, no time.
  assert.equal(parseAcrisDate('10/31/2026'), '2026-10-31');
  assert.equal(parseAcrisDate('02/29/2024'), '2024-02-29');
  assert.throws(() => parseAcrisDate('02/30/2026'), /impossible/);
  assert.throws(() => parseAcrisDate('13/01/2026'), /impossible/);
  assert.throws(() => parseAcrisDate('1/5/2024'));
  // All three forms of one date canonicalize alike, so export and pages digest alike.
  assert.equal(parseAcrisDate('2026 Oct 31 12:00:00 AM'), parseAcrisDate('10/31/2026'));
  assert.equal(parseAcrisDate('2026-10-31T00:00:00.000'), parseAcrisDate('10/31/2026'));
});

test('taxonomy: every code ACRIS published on 2026-12-08 is mapped; an unknown code is reported, never guessed', () => {
  const pinned = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'reference', 'nyc-acris', 'control-codes.json'), 'utf8')) as { codes: { docType: string }[] };
  assert.equal(pinned.codes.length, 126);
  for (const c of pinned.codes) assert.ok(ACRIS_DOC_TYPE_FAMILY[c.docType] !== undefined, c.docType);
  assert.deepEqual(classifyAcrisDocType('ZZZZ'), { docTypeRaw: 'ZZZZ', family: 'OTHER', partial: false, mapped: false });
  // The class is not the family: a lease, an easement and a contract of sale sit in "DEEDS AND OTHER CONVEYANCES".
  for (const code of ['LEAS', 'EASE', 'CNTR', 'CORRD', 'TODD', 'IDED', 'RPTT']) assert.notEqual(classifyAcrisDocType(code).family, 'CONVEYANCE', code);
  assert.equal(classifyAcrisDocType('PSAT').partial, true);
  assert.equal(classifyAcrisDocType('INIC').family, 'OTHER', 'a co-op UCC1 is a lien on shares, not on land');
});

test('party roles: by document type, exactly as the publisher labels party 1 and 2 — every pinned code checked', () => {
  const pinned = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'reference', 'nyc-acris', 'control-codes.json'), 'utf8')) as { codes: { recordType: string; docType: string; party1: string; party2: string }[] };
  // The role a label names, if any. MORTGAGER is the publisher's spelling on SAT, PSAT, CERR and SMTG.
  const named = (label: string): string => {
    const l = label.toUpperCase();
    for (const [needle, role] of [['GRANTOR', 'GRANTOR'], ['GRANTEE', 'GRANTEE'], ['MORTGAGOR', 'MORTGAGOR'], ['MORTGAGER', 'MORTGAGOR'], ['MORTGAGEE', 'MORTGAGEE'], ['ASSIGNOR', 'ASSIGNOR'], ['ASSIGNEE', 'ASSIGNEE']] as const) {
      if (l.includes(needle)) return role;
    }
    return 'OTHER';
  };
  const documents = pinned.codes.filter((c) => c.recordType === 'D');
  let checked = 0;
  for (const c of documents) {
    const family = ACRIS_DOC_TYPE_FAMILY[c.docType]!.family;
    // Only the families whose roles the plane reports; elsewhere every party is OTHER.
    const reported = ['CONVEYANCE', 'MORTGAGE', 'MORTGAGE_RELEASE', 'MORTGAGE_ASSIGNMENT'].includes(family);
    for (const [type, label] of [['1', c.party1], ['2', c.party2]] as const) {
      const expected = reported ? named(label) : 'OTHER';
      assert.equal(partyRoleOf(c.docType, type), expected, `${c.docType} party ${type} ("${label}")`);
      checked += 1;
    }
    assert.equal(partyRoleOf(c.docType, '3'), 'OTHER');
  }
  assert.ok(checked >= 2 * 100);
  for (const docType of Object.keys(ACRIS_PARTY_ROLES)) assert.ok(documents.some((c) => c.docType === docType), `${docType} is a published code`);
  // The cases a family-wide rule got wrong.
  assert.equal(partyRoleOf('MMTG', '1'), 'MORTGAGEE', 'a spreader names the lender first');
  assert.equal(partyRoleOf('REL', '1'), 'OTHER', 'REL says only PARTY 1');
  assert.equal(partyRoleOf('PREL', '2'), 'OTHER');
  assert.equal(partyRoleOf('MTGE', '1'), 'MORTGAGOR');
  assert.equal(partyRoleOf('ZZZZ', '1'), 'OTHER');
});

test('bbl: exactly borough+block(5)+lot(4), the key the New York parcel identity uses; never padded into another number', () => {
  assert.equal(bblOf('1', 123, 45), '1001230045');
  assert.equal(bblOf('1', 100000, 1), null);
  assert.equal(bblOf('6', 1, 1), null);
  assert.equal(bblOf('1', null, 1), null);
  const id = nyParcelIdentity(ACRIS_BOROUGHS['1']!.countyFips, ACRIS_BOROUGHS['1']!.swis, '1001230045');
  assert.equal(id.normalizedParcel, '6201001001230045');
});

test('normalize: amounts keep their meaning — no sale price, no balance; parties never public', () => {
  const t = fixtureTables();
  const group = (id: string) => ({
    documentId: id,
    masters: t.master.filter((r) => r[0] === id), legals: t.legals.filter((r) => r[0] === id),
    parties: t.parties.filter((r) => r[0] === id), references: t.references.filter((r) => r[0] === id),
  });
  const deed = normalizeAcrisDocument(group('2024010100000001'));
  assert.equal(deed.kind, 'DOCUMENT');
  if (deed.kind !== 'DOCUMENT') return;
  assert.equal(deed.instrument.family, 'CONVEYANCE');
  assert.equal(deed.instrument.amountSemantics, 'STATED_CONSIDERATION_UNVERIFIED');
  assert.ok(!('salePrice' in deed.instrument) && !('saleEconomics' in deed.instrument));
  const publicJson = JSON.stringify([deed.instrument, deed.links, deed.references]);
  assert.doesNotMatch(publicJson, /SELLER PERSON|BUYER PERSON|ZQFIXTURE/);
  assert.deepEqual(deed.instrument.partyRoleCounts, { GRANTOR: 1, GRANTEE: 1 });
  assert.equal(deed.parties[0]?.name, 'SELLER PERSON');
  const mtge = normalizeAcrisDocument(group('2024010100000002'));
  assert.ok(mtge.kind === 'DOCUMENT' && mtge.instrument.amountSemantics === 'PRINCIPAL_STATED_AT_RECORDING');
  const sat = normalizeAcrisDocument(group('2025060100000003'));
  assert.ok(sat.kind === 'DOCUMENT');
  if (sat.kind !== 'DOCUMENT') return;
  assert.equal(sat.instrument.family, 'MORTGAGE_RELEASE');
  assert.equal(sat.references[0]?.referenceType, 'SATISFIES');
  assert.equal(sat.references[0]?.toDocumentId, '2024010100000002', 'a release names the mortgage it releases, and nothing else');
  assert.equal(normalizeAcrisDocument(group('2024040400000006')).kind, 'QUARANTINED');
  assert.deepEqual(normalizeAcrisDocument({ ...group('2099999900000099') }), { kind: 'QUARANTINED', documentId: '2099999900000099', reason: 'ORPHAN_NO_MASTER', childRows: 1 });
  const dup = group('2024010100000001');
  assert.equal(normalizeAcrisDocument({ ...dup, masters: [...dup.masters, dup.masters[0]!] }).kind, 'DOCUMENT', 'an identical restatement is one row');
  assert.equal(normalizeAcrisDocument({ ...dup, masters: [...dup.masters, [...dup.masters[0]!.slice(0, 6), '1', ...dup.masters[0]!.slice(7)]] }).kind, 'QUARANTINED');
});

test('socrata: metadata parsing, fingerprint order-independence, retry on 429 honouring Retry-After, no retry on 403', async () => {
  const m = parseViewMetadata('data.cityofnewyork.us', 'pwkr-dpni', {
    id: 'pwkr-dpni', name: 'x', rowsUpdatedAt: 1, columns: [{ fieldName: ':id', name: 'id' }, { fieldName: 'a', name: 'A', dataTypeName: 'text', cachedContents: { non_null: 3, null: 1 } }],
  });
  assert.equal(m.cachedRowCount, 4);
  assert.equal(m.columns.length, 1, 'system columns are not schema');
  const n = { ...m, viewId: 'bnx9-e6tj' };
  assert.equal(socrataReleaseFingerprint([m, n]), socrataReleaseFingerprint([n, m]));
  assert.equal(exportCsvUrl('data.cityofnewyork.us', 'pwkr-dpni'), 'https://data.cityofnewyork.us/api/v3/views/pwkr-dpni/export.csv');
  const waits: number[] = [];
  let calls = 0;
  const flaky = (async () => { calls += 1; return calls < 3 ? new Response('', { status: 429, headers: { 'retry-after': '7' } }) : new Response('ok'); }) as unknown as typeof fetch;
  assert.equal(await politeRequest('https://x.example.org/a', (r) => r.text(), { fetchImpl: flaky, sleep: async (ms) => { waits.push(ms); }, rateLimiter: { acquire: async () => {} }, baseDelayMs: 1 }), 'ok');
  assert.deepEqual(waits, [7000, 7000]);
  let forbidden = 0;
  const denied = (async () => { forbidden += 1; return new Response('', { status: 403 }); }) as unknown as typeof fetch;
  await assert.rejects(politeRequest('https://x.example.org/b', (r) => r.text(), { fetchImpl: denied, ...fast }), /403/);
  assert.equal(forbidden, 1);
  const c = checkSnapshotConsistency([
    { before: m, after: m, changedDuringRead: false },
    { before: m, after: { ...m, rowsUpdatedAt: new Date(Date.parse(m.rowsUpdatedAt) + 86_400_000).toISOString() }, changedDuringRead: true },
  ], 3600);
  assert.equal(c.consistent, false);
  assert.equal(c.reasons.length, 2);
});

// ---------------------------------------------------------------------------
// End to end
// ---------------------------------------------------------------------------

test('pipeline: unattended run, snapshot verified, linkage measured, property partitions untouched, restricted plane private', async () => {
  const root = tempRoot('df-acris-');
  const est = await estate(root);
  const before = await est.digests();
  const p = portal();
  const r = await run(root, p);
  assert.equal(r.outcome, 'INGESTED', r.reason);
  assert.equal(await est.digests(), before, 'no property partition byte changed');
  // Reconciliation against the publisher's own counts.
  for (const t of ['master', 'legals', 'parties', 'references']) assert.equal(r.reconciliation?.[t]?.difference, 0, t);
  assert.ok(r.consistency?.consistent);
  assert.deepEqual(new Set(Object.values(r.consistency?.maxGoodThroughByTable ?? {})), new Set(['2026-10-31']));
  assert.equal(r.documents?.emitted, 6);
  assert.deepEqual(r.documents?.quarantined, { BOROUGH_NOT_RECORDED_IN_ACRIS: 1, ORPHAN_NO_MASTER: 1 });
  assert.equal(r.documents?.orphanChildRows, 1);
  assert.deepEqual(r.documents?.unmappedDocTypes, { ZZZZ: 1 });
  assert.deepEqual(r.documents?.byCapability, { deed: 2, lien: 1, mortgage: 1, mortgage_release: 1 });
  assert.equal(r.controlCodes?.unmappedPublished.length, 0);
  assert.equal(r.leakAudit?.leaks, 0);
  assert.equal(r.leakAudit?.sentinelLeaks, 0);
  assert.ok((r.leakAudit?.partyValuesSearched ?? 0) > 0);
  // Linkage: Manhattan's lot is in the estate (3 documents name it); Brooklyn's lien lot is; Queens' condo unit is not.
  const byCounty = Object.fromEntries(r.linkage.map((l) => [l.countyFips, l]));
  assert.equal(byCounty['36061']?.lotRowsInEstate, 3);
  assert.equal(byCounty['36061']?.distinctBblsInEstate, 1);
  assert.equal(byCounty['36047']?.lotRowsInEstate, 1);
  assert.equal(byCounty['36081']?.lotRowsInEstate, 0);
  assert.equal(byCounty['36081']?.condoUnitLotRows, 1);
  // Restricted plane: names only there, owner-only files.
  const restricted = join(root, 'restricted', 'instruments', ACRIS_SOURCE_ID, 'us-county-36061', r.generation as string, 'parties.ndjson.gz');
  assert.equal(statSync(restricted).mode & 0o077, 0, 'parties are owner-only');
  assert.ok(gz(restricted).some((l) => l.includes('SELLER PERSON')));
  const publicDir = join(root, 'derived', 'instruments', ACRIS_SOURCE_ID);
  const walk = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
  for (const f of walk(publicDir)) {
    const text = f.endsWith('.gz') ? gz(f).join('\n') : readFileSync(f, 'utf8');
    assert.doesNotMatch(text, /SELLER PERSON|BUYER PERSON|ZQFIXTURE/, f);
  }
  // Instruments carry their amount semantics.
  const inst = gz(join(publicDir, 'us-county-36061', r.generation as string, 'instruments.ndjson.gz')).map((l) => JSON.parse(l) as { family: string; amountSemantics: string });
  assert.ok(inst.every((i) => (i.family === 'CONVEYANCE' ? i.amountSemantics === 'STATED_CONSIDERATION_UNVERIFIED' : true)));
  assert.ok(inst.every((i) => (i.family === 'MORTGAGE' ? i.amountSemantics === 'PRINCIPAL_STATED_AT_RECORDING' : true)));
  // Only the four recording counties exist in the plane.
  assert.deepEqual(readdirSync(publicDir).sort(), ['us-county-36005', 'us-county-36047', 'us-county-36061', 'us-county-36081'].filter((s) => readdirSync(publicDir).includes(s)));
  assert.ok(!readdirSync(publicDir).includes('us-county-36085'));
});

test('pipeline: a Master export with MM/DD/YYYY dates ingests every row (the DF-0R certification form)', async () => {
  const named = tempRoot('df-acris-'); await estate(named);
  const us = tempRoot('df-acris-'); await estate(us);
  const a = await run(named, portal());
  const p = portal(); p.exportDateForm = 'us';
  const b = await run(us, p);
  assert.equal(b.outcome, 'INGESTED', b.reason);
  assert.deepEqual(b.stage?.master?.quarantined, {}, 'no Master row refused for its dates');
  assert.equal(b.documents?.emitted, a.documents?.emitted);
  assert.deepEqual(b.documents?.byFamily, a.documents?.byFamily);
  assert.equal(b.consistency?.maxGoodThroughByTable.master, a.consistency?.maxGoodThroughByTable.master);
});

test('pipeline: same release is a NOOP; force reproduces identical digests; replay is network-off and identical; sort chunk changes nothing', async () => {
  const root = tempRoot('df-acris-');
  await estate(root);
  const p = portal();
  const first = await run(root, p);
  assert.equal(first.outcome, 'INGESTED');
  const noop = await run(root, p);
  assert.equal(noop.outcome, 'NOOP_SAME_RELEASE');
  const forced = await run(root, p, { mode: 'force' });
  assert.equal(forced.outputDigest, first.outputDigest);
  assert.equal(forced.runId, first.runId, 'run ids are deterministic');
  assert.equal(forced.generation, `${first.generation}-r2`, 'a forced re-derivation never rewrites the generation CURRENT points at');
  assert.ok(Object.values(forced.release?.tables ?? {}).every((t) => t.action === 'REUSED'), 'unchanged tables are not downloaded again');
  // Network off: every fetch throws.
  p.offline = true;
  const replayRoot = tempRoot('df-acris-replay-');
  await estate(replayRoot);
  const replay = await runAcrisPipeline({
    varRoot: replayRoot,
    artifactStore: createStreamingArtifactStore(createStreamingFilesystemObjectStore(join(root, 'archive'))),
    http: { fetchImpl: mockFetch(p), ...fast },
    replayManifest: first.release as NonNullable<typeof first.release>,
    sortChunkLines: 2,
    capacityProbe: PROBE,
  });
  assert.equal(replay.outcome, 'INGESTED', replay.reason);
  assert.equal(replay.outputDigest, first.outputDigest, 'network-off replay with a 2-line sort chunk is byte-identical');
  assert.deepEqual(replay.manifests.map((m) => m.outputDigest), first.manifests.map((m) => m.outputDigest));
});

test('pipeline: a new publication downloads only the tables that changed and detects document-level change', async () => {
  const root = tempRoot('df-acris-');
  await estate(root);
  const p = portal();
  await run(root, p);
  // The publisher refreshes Master and Legals: one new document, one revised, one removed.
  p.updatedAt.master += 86400 * 30; p.updatedAt.legals += 86400 * 30; p.updatedAt.parties += 86400 * 30; p.updatedAt.references += 86400 * 30;
  p.tables.master.push(['2026110100000008', 'A', '2026000000008', '1', 'DEED', '', '1', '2026 Nov 01 12:00:00 AM', '', '0', '0', '0', '100', '2026 Nov 30 12:00:00 AM']);
  p.tables.master = p.tables.master.map((r) => (r[0] === '2024020200000004' ? [...r.slice(0, 6), '16000', ...r.slice(7)] : r));
  p.tables.master = p.tables.master.filter((r) => r[0] !== '2024030300000005');
  p.tables.legals = p.tables.legals.filter((r) => r[0] !== '2024030300000005').map((r) => (r[13] === GT ? [...r.slice(0, 13), '2026 Nov 30 12:00:00 AM'] : r));
  p.tables.legals.push(['2026110100000008', 'L', '1', '123', '45', 'N', '', 'N', 'N', 'SC', '10', 'MAIN STREET', '', '2026 Nov 30 12:00:00 AM']);
  p.tables.master = p.tables.master.map((r) => (r[13] === GT ? [...r.slice(0, 13), '2026 Nov 30 12:00:00 AM'] : r));
  p.tables.parties = p.tables.parties.map((r) => (r[10] === GT ? [...r.slice(0, 10), '2026 Nov 30 12:00:00 AM'] : r));
  p.tables.references = p.tables.references.map((r) => (r[10] === GT ? [...r.slice(0, 10), '2026 Nov 30 12:00:00 AM'] : r));
  p.tables.references.push(['2026110100000008', 'X', '', '2024010100000001', '0', '0', '0', '0', '', '', '2026 Nov 30 12:00:00 AM']);
  const second = await run(root, p);
  assert.equal(second.outcome, 'INGESTED', second.reason);
  assert.equal(second.release?.tables.control_codes.action, 'REUSED', 'the unchanged control-code table is not downloaded again');
  assert.equal(second.release?.tables.master.action, 'DOWNLOADED');
  const ch = Object.fromEntries(second.changes.map((c) => [c.countyFips, c]));
  assert.equal(ch['36061']?.newDocuments, 1);
  assert.equal(ch['36047']?.revisedDocuments, 1);
  assert.equal(ch['36081']?.removedDocuments, 1);
});

test('pipeline: tables that are not one publication are refused, and schema drift quarantines', async () => {
  const root = tempRoot('df-acris-');
  await estate(root);
  const p = portal();
  p.afterExport = (t) => { if (t === 'legals') p.updatedAt.legals += 600; };
  const moved = await run(root, p);
  assert.equal(moved.outcome, 'REFUSED_INCONSISTENT_SNAPSHOT');
  assert.match(moved.reason, /changed during the read/);

  const p2 = portal();
  p2.tables.references = p2.tables.references.map((r) => [...r.slice(0, 10), '2026 Sep 30 12:00:00 AM']);
  p2.tables.master = p2.tables.master.map((r) => [...r.slice(0, 13), OLD_GT]);
  p2.tables.legals = p2.tables.legals.map((r) => [...r.slice(0, 13), OLD_GT]);
  p2.tables.parties = p2.tables.parties.map((r) => [...r.slice(0, 10), OLD_GT]);
  p2.tables.master[0] = [...p2.tables.master[0]!.slice(0, 13), GT];
  const disagree = await run(tempRoot('df-acris-'), p2);
  assert.equal(disagree.outcome, 'REFUSED_INCONSISTENT_SNAPSHOT');
  assert.match(disagree.reason, /GOOD THROUGH/);

  const p3 = portal();
  // Parties is acquired by SODA2 pages: a renamed field there is drift.
  p3.pagedHeaders = { parties: [...ACRIS_TABLES.parties.fieldNames.slice(0, 3), 'full_name', ...ACRIS_TABLES.parties.fieldNames.slice(4), ':id'] };
  const drift = await run(tempRoot('df-acris-'), p3);
  assert.equal(drift.outcome, 'QUARANTINED_SCHEMA_DRIFT');
});

test('pipeline: acquire-only pins the exports without ingesting; the next run reuses them and downloads nothing', async () => {
  const root = tempRoot('df-acris-');
  await estate(root);
  const p = portal();
  const acq = await run(root, p, { acquireOnly: true });
  assert.equal(acq.outcome, 'ACQUIRED', acq.reason);
  assert.equal(acq.generation, null, 'nothing derived or activated');
  const data = (): number => p.requests.filter((u) => u.endsWith('/export.csv') || u.includes('/resource/')).length;
  const dataBefore = data();
  assert.equal(p.requests.filter((u) => u.endsWith('/export.csv')).length, 1, 'master by export');
  for (const t of ['legals', 'parties', 'references', 'control_codes'] as const) {
    assert.ok(p.requests.some((u) => u.includes(`/resource/${ACRIS_TABLES[t].viewId}.csv`)), `${t} by SODA2 pages`);
  }
  const ingest = await run(root, p);
  assert.equal(ingest.outcome, 'INGESTED', 'acquire-only never marks a release ingested');
  assert.equal(data(), dataBefore, 'no data requested twice');
  assert.ok(Object.values(ingest.release?.tables ?? {}).every((t) => t.action === 'REUSED'));
});

test('pipeline: an acquisition interrupted mid-way resumes without downloading the finished tables again', async () => {
  const root = tempRoot('df-acris-');
  await estate(root);
  const p = portal();
  const base = mockFetch(p);
  let failParties = true;
  const flaky = (async (input: string | URL | Request, init?: RequestInit) => {
    if (failParties && String(input).includes(`/resource/${ACRIS_TABLES.parties.viewId}.csv`)) return new Response('', { status: 403 });
    return base(input, init);
  }) as typeof fetch;
  await assert.rejects(runAcrisPipeline({
    varRoot: root, artifactStore: createStreamingArtifactStore(createStreamingFilesystemObjectStore(join(root, 'archive'))),
    http: { fetchImpl: flaky, ...fast }, capacityProbe: PROBE,
  }), /403/);
  failParties = false;
  const resumed = await runAcrisPipeline({
    varRoot: root, artifactStore: createStreamingArtifactStore(createStreamingFilesystemObjectStore(join(root, 'archive'))),
    http: { fetchImpl: flaky, ...fast }, capacityProbe: PROBE,
  });
  assert.equal(resumed.outcome, 'INGESTED', resumed.reason);
  assert.equal(resumed.release?.tables.master.action, 'REUSED');
  assert.equal(resumed.release?.tables.legals.action, 'REUSED');
  assert.equal(resumed.release?.tables.parties.action, 'DOWNLOADED');
});

test('lines: a long-lived gzip writer retains nothing per line (the DF-0R bucket-writer leak)', async () => {
  const { gzipLineWriter } = await import('../src/core/lines.ts');
  const { createWriteStream } = await import('node:fs');
  const path = join(tempRoot('df-gz-'), 'big.ndjson.gz');
  const writer = gzipLineWriter(createWriteStream(path));
  const line = 'x'.repeat(100);
  const sample = (): number => { (globalThis as { gc?: () => void }).gc?.(); return process.memoryUsage().heapUsed; };
  for (let i = 0; i < 100_000; i++) await writer.write(line);
  const early = sample();
  for (let i = 0; i < 1_000_000; i++) await writer.write(line);
  const late = sample();
  assert.equal(await writer.close(), 1_100_000);
  // One closure per line would be > 100 MB here; allow generous noise.
  assert.ok(late - early < 64 * 1024 * 1024, `heap grew ${(late - early) / 1e6} MB over 1M writes`);
});

test('paging: the page ledger retains no page text (the DF-0R acquisition leak)', async () => {
  const { downloadSocrataPaged } = await import('../src/runtime/socrata.ts');
  const { setFlagsFromString } = await import('node:v8');
  const { runInNewContext } = await import('node:vm');
  setFlagsFromString('--expose-gc');
  const gc = runInNewContext('gc') as () => void;
  setFlagsFromString('--no-expose-gc');
  const heap = (): number => { gc(); gc(); return process.memoryUsage().heapUsed; };
  // 60 pages of ~1 MB each; the last cell (:id) of each page is what the ledger keeps.
  const PAGE = 2_000; const PAGES = 60; const filler = 'y'.repeat(500);
  let served = 0;
  const fetchImpl = (async (input: string | URL) => {
    const url = String(input);
    if (url.includes('/api/views/')) {
      return new Response(JSON.stringify({ id: 'pwkr-dpni', name: 'x', rowsUpdatedAt: 1, columns: [{ fieldName: 'a', name: 'A', dataTypeName: 'text' }] }), { status: 200 });
    }
    const index = served++;
    const rows = index === PAGES - 1 ? 1 : PAGE;
    let text = '"a",":id"\n';
    for (let i = 0; i < rows; i++) text += `"${filler}","row-${String(index * PAGE + i).padStart(9, '0')}"\n`;
    return new Response(text, { status: 200, headers: { 'x-soda2-truth-last-modified': 'T' } });
  }) as typeof fetch;
  const store = {
    archiveStream: async (_input: unknown, fn: (sink: { write(b: Uint8Array): Promise<void> }) => Promise<void>) => {
      await fn({ write: async () => {} });
      return { sha256: 'x', byteLength: 0, storagePath: 'x' };
    },
  };
  const before = { domain: 'data.cityofnewyork.us', viewId: 'pwkr-dpni' } as never;
  const start = heap();
  const ex = await downloadSocrataPaged(before, store as never, {} as never, { fetchImpl, sleep: async () => {}, rateLimiter: { acquire: async () => {} }, pageSize: PAGE } as never);
  const end = heap();
  assert.equal(ex.pages.length, PAGES);
  assert.equal(ex.rows, PAGE * (PAGES - 1) + 1);
  // Retaining each page would be ~60 MB; the ledger itself is a few KB.
  assert.ok(end - start < 16 * 1024 * 1024, `heap retained ${(end - start) / 1e6} MB across ${PAGES} pages`);
});

test('paging: a page outage longer than one request\'s retry window is waited out, not a lost table (the DF-0R Legals 503)', async () => {
  const { downloadSocrataPaged } = await import('../src/runtime/socrata.ts');
  const PAGE = 2;
  let pageCalls = 0; let outage = 0;
  const slept: number[] = [];
  const fetchImpl = (async (input: string | URL) => {
    const url = String(input);
    if (url.includes('/api/views/')) {
      return new Response(JSON.stringify({ id: 'pwkr-dpni', name: 'x', rowsUpdatedAt: 1, columns: [{ fieldName: 'a', name: 'A', dataTypeName: 'text' }] }), { status: 200 });
    }
    pageCalls += 1;
    // The second page answers 503 eight times running: past the six attempts a single request gets.
    if (url.includes('%24where') && outage < 8) { outage += 1; return new Response('busy', { status: 503 }); }
    const rows = url.includes('%24where') ? 1 : PAGE;
    let text = '"a",":id"\n';
    for (let i = 0; i < rows; i++) text += `"v","row-${url.includes('%24where') ? 'b' : 'a'}${i}"\n`;
    return new Response(text, { status: 200, headers: { 'x-soda2-truth-last-modified': 'T' } });
  }) as typeof fetch;
  const chunks: Uint8Array[] = [];
  const store = {
    archiveStream: async (_input: unknown, fn: (sink: { write(b: Uint8Array): Promise<void> }) => Promise<void>) => {
      await fn({ write: async (b: Uint8Array) => { chunks.push(b); } });
      return { sha256: 'x', byteLength: 0, storagePath: 'x' };
    },
  };
  const before = { domain: 'data.cityofnewyork.us', viewId: 'pwkr-dpni' } as never;
  const ex = await downloadSocrataPaged(before, store as never, {} as never, {
    fetchImpl, sleep: async (ms: number) => { slept.push(ms); }, rateLimiter: { acquire: async () => {} }, pageSize: PAGE,
  } as never);
  assert.equal(ex.rows, PAGE + 1);
  assert.equal(pageCalls, 2 + 8);
  assert.equal(slept.length, 8);
  // Exponential, capped at two minutes: the eight waits cover ~6 minutes of outage.
  assert.deepEqual(slept, [2_000, 4_000, 8_000, 16_000, 32_000, 64_000, 120_000, 120_000]);
  assert.equal(Buffer.concat(chunks).toString('utf8').split('\n').filter((l) => l !== '').length, 1 + PAGE + 1);
  // A caller's explicit bound still wins: three attempts give up on the same outage.
  outage = 0;
  await assert.rejects(
    downloadSocrataPaged(before, store as never, {} as never, { fetchImpl, sleep: async () => {}, rateLimiter: { acquire: async () => {} }, pageSize: PAGE, maxAttempts: 3 } as never),
    /failed after 3 attempts/,
  );
});

test('staging: a line waiting in a rarely-fed bucket pins no read chunk (the DF-0R Legals staging leak)', async () => {
  const { stageTable, createBucketSet } = await import('../src/connectors/nyc-acris/derive.ts');
  const { setFlagsFromString } = await import('node:v8');
  const { runInNewContext } = await import('node:vm');
  setFlagsFromString('--expose-gc');
  const gc = runInNewContext('gc') as () => void;
  setFlagsFromString('--no-expose-gc');
  const heap = (): number => { gc(); gc(); return process.memoryUsage().heapUsed; };
  const spec = ACRIS_TABLES.legals;
  const width = spec.fieldNames.length + 1;
  // 80 read chunks of ~1 MB, each mostly one busy year and ONE line of a rare
  // year: the rare bucket never reaches its 1 MiB flush, so whatever its lines
  // hold stays held. Sliced document ids held every chunk.
  const CHUNKS = 80; const ROWS = 2_000;
  const row = (id: string, i: number): string => {
    const cells = [id, 'A', '1', '100', String(i % 9000 + 1), '', 'E', 'N', 'N', 'XX', String(i), 'X'.repeat(380), '', '2026-10-31T00:00:00.000', `row-${i}`];
    return cells.slice(0, width).map((c) => `"${c}"`).join(',');
  };
  async function* lines(): AsyncGenerator<string> {
    yield [...spec.fieldNames, ':id'].map((c) => `"${c}"`).join(',');
    for (let c = 0; c < CHUNKS; c++) {
      const rows: string[] = [`1966${String(c).padStart(12, '0')}`].map((id) => row(id, c));
      for (let r = 0; r < ROWS; r++) rows.push(row(`2024${String(c * ROWS + r).padStart(12, '0')}`, r));
      const chunk = rows.join('\n');
      // Lines as readLines yields them: slices of one large chunk string.
      let start = 0;
      for (;;) { const nl = chunk.indexOf('\n', start); if (nl === -1) { yield chunk.slice(start); break; } yield chunk.slice(start, nl); start = nl + 1; }
    }
  }
  const buckets = await createBucketSet(join(tempRoot('df-acris-bk-'), 'b'));
  const before = heap();
  let peak = 0; let n = 0;
  const stats = await stageTable('legals', lines(), (id, line) => {
    if (++n % 20_000 === 0) peak = Math.max(peak, heap() - before);
    return buckets.write(id, line);
  });
  assert.equal(stats.rows, CHUNKS * (ROWS + 1));
  await buckets.close();
  assert.deepEqual(buckets.keys(), ['1966', '2024']);
  // Pinning every chunk would be ~80 MB (more as two-byte strings); unpinned, the buffers alone.
  assert.ok(peak < 24 * 1024 * 1024, `heap grew ${(peak / 1e6).toFixed(1)} MB while staging ${CHUNKS} chunks`);
});

test('buckets: a key line built from a slice of a wide joined line pins nothing, and many buckets share one buffer bound (the DF-0R resolution-key OOM)', async () => {
  const { createBucketSet } = await import('../src/connectors/nyc-acris/derive.ts');
  const { setFlagsFromString } = await import('node:v8');
  const { runInNewContext } = await import('node:vm');
  setFlagsFromString('--expose-gc');
  const gc = runInNewContext('gc') as () => void;
  setFlagsFromString('--no-expose-gc');
  const heap = (): number => { gc(); gc(); return process.memoryUsage().heapUsed; };
  // As in the join: the document id is sliced from a ~4 KB joined line (a
  // Parties-wide row), and the short key line written for it is a template
  // over that slice. 60 rarely-fed buckets each receive ~40-character lines.
  const dir = join(tempRoot('df-acris-bk2-'), 'b');
  const buckets = await createBucketSet(dir, 6, 256 * 1024);
  const before = heap();
  let peak = 0;
  const N = 60_000;
  for (let i = 0; i < N; i++) {
    const wide = `${String(1960 + (i % 60))}${String(i).padStart(12, '0')}\t2\t${'P'.repeat(4000)}${i}`;
    const documentId = wide.slice(0, wide.indexOf('\t'));
    const key = `D_${documentId}`;
    const w = buckets.write(key, `${key}\t0\t${documentId}\tMORTGAGE`);
    if (w !== undefined) await w;
    if (i % 10_000 === 9_999) peak = Math.max(peak, heap() - before);
  }
  // Retaining the wide parents would be ~240 MB; the 256 KiB total bound flushed long before.
  assert.ok(peak < 16 * 1024 * 1024, `heap grew ${(peak / 1e6).toFixed(1)} MB buffering ${N} key lines over 60 buckets`);
  await buckets.close();
  assert.equal(buckets.keys().length, 60);
  let lines = 0;
  for (const k of buckets.keys()) for await (const l of buckets.lines(k)) { assert.ok(l.startsWith(`${k}`)); lines += 1; }
  assert.equal(lines, N);
});

test('staging: an empty line inside a quoted field survives; a malformed record fails without quoting its text', async () => {
  const { stageTable } = await import('../src/connectors/nyc-acris/derive.ts');
  const { readLines } = await import('../src/core/lines.ts');
  const spec = ACRIS_TABLES.parties;
  const header = [...spec.fieldNames, ':id'].map((c) => `"${c}"`).join(',');
  const width = spec.fieldNames.length + 1;
  const row = (id: string, name: string, n: number): string => {
    const cells = [id, 'A', '1', name, 'ADDR 1', '', 'USA', 'NEW YORK', 'NY', '10001', '2026-10-31T00:00:00.000', `row-${n}`];
    return cells.slice(0, width).map((c) => `"${c}"`).join(',');
  };
  const dir = tempRoot('df-acris-lossless-');
  const path = join(dir, 'parties.csv');
  // Blank lines between records are formatting; the one inside the quoted name is data.
  writeFileSync(path, `${header}\n${row('2024000000000001', 'FIRST\n\nSECOND', 1)}\n\n${row('2024000000000002', 'PLAIN', 2)}\n`);
  const staged: string[] = [];
  const stats = await stageTable('parties', readLines(path, { keepEmpty: true }), (_id, line) => { staged.push(line); });
  assert.equal(stats.rows, 2);
  assert.deepEqual(stats.quarantined, {});
  const first = JSON.parse(staged[0]!.split('\t')[2]!) as string[];
  assert.ok(first.includes('FIRST\n\nSECOND'), 'the empty line inside the field is kept');
  // The lossy reader would have merged it away — the bug this guards against.
  const lossy: string[] = [];
  await stageTable('parties', readLines(path), (_id, line) => { lossy.push(line); });
  assert.ok((JSON.parse(lossy[0]!.split('\t')[2]!) as string[]).includes('FIRST\nSECOND'));

  const bad = join(dir, 'bad.csv');
  writeFileSync(bad, `${header}\n"2024000000000003","A","1","PRIVATE PERSON"x,"ADDR"\n${row('2024000000000004', 'OK', 4)}\n`);
  await assert.rejects(
    stageTable('parties', readLines(bad, { keepEmpty: true }), () => {}),
    (e: Error) => /parties: malformed CSV record ending at physical line 2/.test(e.message) && !e.message.includes('PRIVATE'),
  );
});

test('paging: a table that changes between pages is refused; the export and page forms stage to identical lines', async () => {
  const root = tempRoot('df-acris-');
  await estate(root);
  const p = portal();
  let served = 0;
  // Legals changes after its second page (page size 2): later pages state a new truth timestamp.
  p.afterExport = (t) => { if (t === 'legals' && ++served === 2) p.updatedAt.legals += 60; };
  const r = await run(root, p);
  assert.equal(r.outcome, 'REFUSED_INCONSISTENT_SNAPSHOT', r.reason);
  assert.match(r.reason, /legals|8h5j-fqxa/);

  const { stageTable } = await import('../src/connectors/nyc-acris/derive.ts');
  const t = fixtureTables();
  const exportCsv = csv(ACRIS_TABLES.legals.header, t.legals);
  const pagedCsv = csv([...ACRIS_TABLES.legals.fieldNames, ':id'],
    t.legals.map((row, i) => [...row.map((v, j) => (ACRIS_TABLES.legals.kinds[j] === 'd' ? isoOf(v) : v)), `row-${i}`]));
  const lines = async (text: string): Promise<string[]> => {
    const out: string[] = [];
    async function* src() { for (const l of text.split('\n')) if (l) yield l; }
    await stageTable('legals', src(), (_d, line) => { out.push(line); });
    return out;
  };
  assert.deepEqual(await lines(pagedCsv), await lines(exportCsv));
});

test('reconciliation: rows are reconciled against count(*) for the state read, never the lagging cache; a mismatch is refused', async () => {
  // The certified release: the Parties cache lagged count(*) by 158,819 rows.
  const lagging = portal(); lagging.cacheLag = { parties: 2 };
  const ok = await run(tempRoot('df-acris-'), lagging);
  assert.equal(ok.outcome, 'INGESTED', ok.reason);
  const parties = ok.reconciliation?.parties;
  assert.equal(parties?.difference, 0);
  assert.equal(parties?.publisherCount, lagging.tables.parties.length);
  assert.equal(parties?.cachedRowCount, lagging.tables.parties.length - 2, 'the cache is reported beside it, unused');
  assert.match(parties?.countTruthLastModified ?? '', /GMT$/);
  assert.equal(ok.release?.tables.parties.publisherRowCount?.count, lagging.tables.parties.length, 'pinned with the release');

  const wrong = portal(); wrong.countOverride = { legals: wrong.tables.legals.length + 1 };
  const refused = await run(tempRoot('df-acris-'), wrong);
  assert.equal(refused.outcome, 'REFUSED_UNRECONCILED');
  assert.match(refused.reason, /legals: read \d+ rows, publisher count\(\*\) \d+/);
  assert.equal(refused.generation, null, 'nothing activated');

  // A count of another state (a later truth than the pages carried) is no count.
  const moved = portal(); moved.countTruthOverride = { references: 'Wed, 11 Nov 2026 00:00:00 GMT' };
  const unc = await run(tempRoot('df-acris-'), moved);
  assert.equal(unc.outcome, 'REFUSED_UNRECONCILED');
  assert.match(unc.reason, /references: no publisher count\(\*\) for the state read/);
});

test('reconciliation: a table pinned before counts were recorded is counted on reuse and re-pinned, not downloaded again', async () => {
  const root = tempRoot('df-acris-');
  await estate(root);
  const p = portal();
  assert.equal((await run(root, p, { acquireOnly: true })).outcome, 'ACQUIRED');
  // Strip the counts, as pins written before this field existed lack them.
  const dir = join(root, 'acquisition', ACRIS_SOURCE_ID);
  for (const n of readdirSync(dir)) {
    const path = join(dir, n);
    const o = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown> & { tables?: Record<string, Record<string, unknown>> };
    if (o.tables !== undefined) for (const t of Object.values(o.tables)) delete t.publisherRowCount; else delete o.publisherRowCount;
    writeFileSync(path, `${JSON.stringify(o)}\n`);
  }
  const data = (): number => p.requests.filter((u) => u.endsWith('/export.csv') || u.includes('.csv?')).length;
  const before = data();
  const r = await run(root, p);
  assert.equal(r.outcome, 'INGESTED', r.reason);
  assert.equal(data(), before, 'no table downloaded again');
  assert.ok(Object.values(r.release?.tables ?? {}).every((t) => t.action === 'REUSED' && typeof t.publisherRowCount?.count === 'number'));
  const pins = readdirSync(dir).filter((n) => n.startsWith('table-')).map((n) => JSON.parse(readFileSync(join(dir, n), 'utf8')) as { publisherRowCount?: { count: number } });
  assert.ok(pins.every((t) => typeof t.publisherRowCount?.count === 'number'), 'the pins now carry the count');
});

test('pipeline: a release ingested by an older normalization is re-derived from its pinned exports, not skipped', async () => {
  const root = tempRoot('df-acris-');
  await estate(root);
  const p = portal();
  const first = await run(root, p);
  assert.equal(first.outcome, 'INGESTED');
  // Pretend an older version ingested it: the ledger names a different run id.
  const ledger = join(root, 'acquisition', `${ACRIS_SOURCE_ID}.ledger.ndjson`);
  writeFileSync(ledger, readFileSync(ledger, 'utf8').replaceAll(first.runId, 'run_from_an_older_normalization'));
  const data = (): number => p.requests.filter((u) => u.endsWith('/export.csv') || u.includes('.csv?')).length;
  const before = data();
  const again = await run(root, p);
  assert.equal(again.outcome, 'INGESTED', again.reason);
  assert.equal(again.runId, first.runId);
  assert.equal(again.outputDigest, first.outputDigest);
  assert.equal(data(), before, 'every table reused');
  assert.equal((await run(root, p)).outcome, 'NOOP_SAME_RELEASE', 'and now it is current');
});

test('resolution: references resolve to their target document by DOCUMENT ID, CRFN or reel/page; ambiguity is never chosen between', async () => {
  const root = tempRoot('df-acris-');
  await estate(root);
  const p = portal();
  // Older Brooklyn records found by reel/page: one alone on its page, two sharing a page.
  const M = (id: string, type: string, yr: string, nbr: string, pg: string): string[] => [id, 'A', '', '3', type, '', '0', '1995 Jan 05 12:00:00 AM', '', yr, nbr, pg, '0', GT];
  p.tables.master.push(
    M('1995010100000008', 'MTGE', '1995', '100', '25'),
    M('1995010100000009', 'DEED', '1995', '100', '30'),
    M('1995010100000010', 'MTGE', '1995', '100', '30'),
    ['2005060100000011', 'A', '2005000000011', '3', 'SAT', '', '0', '2005 Jun 03 10:00:00 AM', '', '0', '0', '0', '0', GT],
  );
  p.tables.references.push(
    ['2005060100000011', 'X', '', '', '1995', '3', '0100', '025', '', '', GT], // zero-padded: same page
    ['2005060100000011', 'X', '', '', '1995', '3', '100', '30', '', '', GT],
    ['2005060100000011', 'X', '', '', '0', '0', '0', '0', '', '', GT], // points nowhere
  );
  const r = await run(root, p);
  assert.equal(r.outcome, 'INGESTED', r.reason);
  const rows = (fips: string): Record<string, unknown>[] => {
    const dir = join(root, 'derived', 'instruments', ACRIS_SOURCE_ID, `us-county-${fips}`, r.generation as string);
    try { return gz(join(dir, 'reference_resolutions.ndjson.gz')).map((l) => JSON.parse(l) as Record<string, unknown>); } catch { return []; }
  };
  const all = [...rows('36061'), ...rows('36047')];
  const by = (from: string, method: string): Record<string, unknown>[] => all.filter((x) => x.fromDocumentId === from && x.method === method);
  // The fixture's satisfaction names its mortgage by DOCUMENT ID.
  assert.deepEqual(by('2025060100000003', 'DOCUMENT_ID').map((x) => [x.state, x.toDocumentId, x.toFamily, x.referenceType]), [['RESOLVED', '2024010100000002', 'MORTGAGE', 'SATISFIES']]);
  // A CRFN no document in the release carries.
  assert.deepEqual(by('2024020200000004', 'CRFN').map((x) => [x.state, x.toDocumentId]), [['NOT_FOUND', null]]);
  const reel = by('2005060100000011', 'REEL').map((x) => [x.state, x.toDocumentId, x.candidates, x.candidateDocumentIds]).sort();
  assert.deepEqual(reel, [
    ['AMBIGUOUS', null, 2, ['1995010100000009', '1995010100000010']],
    ['RESOLVED', '1995010100000008', 1, []],
  ]);
  assert.deepEqual(by('2005060100000011', 'NONE').map((x) => x.state), ['NO_TARGET']);
  assert.equal(r.referenceResolution?.references, all.length, 'one resolution per reference');
  assert.equal(r.referenceResolution?.references, r.documents?.referenceRows);
  assert.equal(r.referenceResolution?.satisfiesResolvedByTargetFamily.MORTGAGE, 2);
});

test('resolution keys: digits normalized, unsafe values never become a key', () => {
  const inst = { documentId: '1995010100000008', crfn: null, reel: '1995/0100/025', recordedBorough: '3' } as Parameters<typeof documentResolutionKeys>[0];
  assert.deepEqual(documentResolutionKeys(inst), ['D_1995010100000008', 'R_3_1995_100_25']);
  const ref = (o: Partial<Parameters<typeof referenceResolutionKey>[0]>): Parameters<typeof referenceResolutionKey>[0] =>
    ({ referenceId: 'r', fromInstrumentId: 'i', fromDocumentId: 'd', referenceType: 'REFERENCES', toDocumentId: null, toCrfn: null, toReel: null, ...o });
  assert.deepEqual(referenceResolutionKey(ref({ toDocumentId: '2024010100000002', toCrfn: '2024000000002' })), { key: 'D_2024010100000002', method: 'DOCUMENT_ID' });
  assert.deepEqual(referenceResolutionKey(ref({ toCrfn: '2024000000002' })), { key: 'C_2024000000002', method: 'CRFN' });
  assert.deepEqual(referenceResolutionKey(ref({ toReel: '1995/3/100/25' })), { key: 'R_3_1995_100_25', method: 'REEL' });
  assert.equal(referenceResolutionKey(ref({ toReel: '1995/3/100/0' })), null, 'page zero is no page');
  assert.equal(referenceResolutionKey(ref({ toCrfn: '2024/1' })), null);
});

test('restricted audit: party values are searched in copied fields only; a coincidence inside a derived field is counted, not a leak', async () => {
  const p = portal();
  // A party literally named after the document's family, and one whose mailing
  // line is the lot's street (a copied public field, explained by the source).
  p.tables.parties.push(
    ['2024010100000002', 'P', '1', 'MORTGAGE', 'MAIN STREET', '', 'US', 'NEW YORK', 'NY', '10001', GT],
  );
  const r = await run(tempRoot('df-acris-'), p);
  assert.equal(r.outcome, 'INGESTED', r.reason);
  const a = r.leakAudit!;
  assert.equal(a.leaks, 0);
  assert.equal(a.sentinelLeaks, 0);
  assert.ok(a.coincidentalInDerivedFields >= 1, 'MORTGAGE occurs in the derived family field');
  assert.ok(a.foundInCopiedFields >= 1 && a.explainedByPublicColumns === a.foundInCopiedFields, 'MAIN STREET is the lot street, explained by Legals');
  assert.equal(a.sentinelDocuments, new Set(p.tables.parties.map((x) => x[0])).size, 'every document with parties is sentinel-checked');

  // copiedPublicText: copied fields only, and no match spans two fields.
  const doc = normalizeAcrisDocument({
    documentId: '2024010100000002',
    masters: [p.tables.master[1] as string[]],
    legals: [p.tables.legals[1] as string[]], parties: [], references: [],
  });
  assert.equal(doc.kind, 'DOCUMENT');
  if (doc.kind !== 'DOCUMENT') return;
  const text = copiedPublicText(doc.instrument, doc.links, doc.references);
  assert.ok(text.includes('MAIN STREET') && text.includes('MTGE'));
  assert.ok(!text.includes('MORTGAGE'), 'family is derived');
  assert.ok(!text.includes('10MAIN') && !text.includes('10 MAIN'), 'fields are NUL-separated');
  // Every public key a document actually carries is classified.
  for (const k of Object.keys(doc.instrument)) assert.ok(k in ACRIS_PUBLIC_FIELD_ORIGIN.instrument, `instrument.${k}`);
  for (const k of Object.keys(doc.links[0] ?? {})) assert.ok(k in ACRIS_PUBLIC_FIELD_ORIGIN.link, `link.${k}`);
});

// ---------------------------------------------------------------------------
// PR #9 review: live-state NOOP, generation reservation, capacity, durability,
// throttling.
// ---------------------------------------------------------------------------

test('noop: a release the ledger has ingested is re-derived when an older replay left another release live', async () => {
  const root = tempRoot('df-acris-live-');
  await estate(root);
  const p = portal();
  const a = await run(root, p);
  assert.equal(a.outcome, 'INGESTED', a.reason);
  for (const t of ['master', 'legals', 'parties', 'references'] as const) p.updatedAt[t] += 3600;
  const b = await run(root, p);
  assert.equal(b.outcome, 'INGESTED', b.reason);
  assert.notEqual(b.runId, a.runId);
  // Replay release A into the same var root: A is live, the ledger still says B.
  const replayed = await run(root, p, { replayManifest: a.release as NonNullable<typeof a.release> });
  assert.equal(replayed.outcome, 'INGESTED', replayed.reason);
  const store = createInstrumentStore(root, ACRIS_SOURCE_ID);
  assert.equal((await store.manifest('us-county-36061'))?.runId, a.runId);
  // The scheduled run for B must not trust the ledger alone.
  const again = await run(root, p);
  assert.equal(again.outcome, 'INGESTED', again.reason);
  assert.equal(again.runId, b.runId);
  assert.equal(again.outputDigest, b.outputDigest);
  for (const f of ['36005', '36047', '36061', '36081']) assert.equal((await store.manifest(`us-county-${f}`))?.runId, b.runId);
  assert.equal((await run(root, p)).outcome, 'NOOP_SAME_RELEASE');
});

test('generations: names are reserved atomically; concurrent forced runs never share one; pointers are written from writer-unique files', async () => {
  const root = tempRoot('df-acris-gen-');
  await estate(root);
  const p = portal();
  const first = await run(root, p);
  assert.equal(first.outcome, 'INGESTED', first.reason);
  const [x, y] = await Promise.all([run(root, p, { mode: 'force' }), run(root, p, { mode: 'force' })]);
  assert.equal(x.outcome, 'INGESTED', x.reason);
  assert.equal(y.outcome, 'INGESTED', y.reason);
  assert.deepEqual(new Set([x.generation, y.generation]), new Set([`${first.generation}-r2`, `${first.generation}-r3`]));
  assert.equal(x.outputDigest, first.outputDigest);
  assert.equal(y.outputDigest, first.outputDigest);
  const store = createInstrumentStore(root, ACRIS_SOURCE_ID);
  for (const f of ['36005', '36047', '36061', '36081']) {
    const dir = join(store.publicRoot, `us-county-${f}`);
    assert.deepEqual(readdirSync(dir).filter((n) => n.includes('.tmp')), [], 'no pointer temp file left behind');
  }
  // Exclusive: a reserved name cannot be reserved again; a released one can.
  const scopes = ['us-county-36061'];
  assert.equal(await store.reserve('gen-test-reserve', scopes), true);
  assert.equal(await store.reserve('gen-test-reserve', scopes), false);
  await store.release('gen-test-reserve', scopes);
  assert.equal(await store.reserve('gen-test-reserve', scopes), true);
  await store.release('gen-test-reserve', scopes);
  // A live generation is never released.
  const live = await store.currentGeneration('us-county-36061');
  assert.ok(live === x.generation || live === y.generation);
  await assert.rejects(store.release(live as string, scopes), /is CURRENT/);
  // A run refused after reserving (here: reconciliation) gives its reservation back.
  const root3 = tempRoot('df-acris-gen3-');
  await estate(root3);
  const wrong = portal(); wrong.countOverride = { legals: wrong.tables.legals.length + 1 };
  const refused = await run(root3, wrong);
  assert.equal(refused.outcome, 'REFUSED_UNRECONCILED', refused.reason);
  const store3 = createInstrumentStore(root3, ACRIS_SOURCE_ID);
  for (const f of ['36005', '36047', '36061', '36081']) {
    for (const plane of [store3.publicRoot, store3.restrictedRoot]) {
      const names = (() => { try { return readdirSync(join(plane, `us-county-${f}`)); } catch { return []; } })();
      assert.deepEqual(names.filter((n) => n.startsWith('gen-')), [], `${plane} ${f}: reservation released`);
    }
  }
});

test('capacity: retained exports are not charged again; an acquire-only run is charged no scratch and no outputs', async () => {
  const root = tempRoot('df-acris-cap-');
  await estate(root);
  const p = portal();
  const acquired = await run(root, p, { acquireOnly: true });
  assert.equal(acquired.outcome, 'ACQUIRED', acquired.reason);
  const b1 = acquired.capacity!.breakdown;
  assert.ok(b1['exports']! > 0);
  assert.equal(b1['instrumentPlane'], 0);
  assert.equal(b1['restrictedPlane'], 0);
  assert.equal(b1['scratch'], 0);
  const derived = await run(root, p, { mode: 'force' });
  assert.equal(derived.outcome, 'INGESTED', derived.reason);
  const b2 = derived.capacity!.breakdown;
  assert.equal(b2['exports'], 0, 'every table is retained and reused');
  assert.ok(b2['instrumentPlane']! > 0 && b2['scratch']! > 0);
});

test('durability: every export is committed to the durable store before activation; a required store that fails activates nothing', async () => {
  const root = tempRoot('df-acris-durable-');
  await estate(root);
  const p = portal();
  const backend = createLocalBackend(tempRoot('df-acris-durable-store-'), { durable: true });
  const ok = await run(root, p, { durable: { backend, prefix: 'df', required: true } });
  assert.equal(ok.outcome, 'INGESTED', ok.reason);
  assert.deepEqual(Object.keys(ok.durable ?? {}).sort(), ['control_codes', 'legals', 'master', 'parties', 'references']);
  for (const v of Object.values(ok.durable ?? {})) assert.ok('key' in v && v.created, JSON.stringify(v));
  // The pinned manifest records each table's durable receipt ...
  const pinned = ok.release as NonNullable<typeof ok.release>;
  for (const t of ['master', 'legals', 'parties', 'references', 'control_codes'] as const) assert.equal(pinned.tables[t].durable?.sha256, pinned.tables[t].sha256, t);
  // A non-durable backend can accept a commit, but its receipt is never recorded.
  const rootNd = tempRoot('df-acris-durable-nd-');
  await estate(rootNd);
  const disposable = createLocalBackend(tempRoot('df-acris-disposable-'), { durable: false });
  const nd = await run(rootNd, portal(), { durable: { backend: disposable, prefix: 'df', required: false } });
  assert.equal(nd.outcome, 'INGESTED', nd.reason);
  assert.ok(Object.values((nd.release as NonNullable<typeof nd.release>).tables).every((v) => v.durable == null), 'no receipt from a disposable store');
  // ... so a replay under required durability can check it offline, and activates.
  const replayed = await run(root, p, { replayManifest: pinned, durable: { backend, prefix: 'df', required: true } });
  assert.equal(replayed.outcome, 'INGESTED', replayed.reason);
  // A manifest with no durable receipt is refused under required durability, before anything is reserved.
  const unreceipted = { ...pinned, tables: Object.fromEntries(Object.entries(pinned.tables).map(([t, v]) => [t, { ...v, durable: null }])) } as typeof pinned;
  const before = readdirSync(join(createInstrumentStore(root, ACRIS_SOURCE_ID).publicRoot, 'us-county-36061')).sort();
  await assert.rejects(run(root, p, { replayManifest: unreceipted, durable: { backend, prefix: 'df', required: true } }), /no durable commit is recorded for master, legals, parties, references, control_codes/);
  assert.deepEqual(readdirSync(join(createInstrumentStore(root, ACRIS_SOURCE_ID).publicRoot, 'us-county-36061')).sort(), before);
  // With no durable store configured (the interim workflow), the same replay proceeds.
  assert.equal((await run(root, p, { replayManifest: unreceipted })).outcome, 'INGESTED');

  const root2 = tempRoot('df-acris-durable2-');
  await estate(root2);
  const failing = { ...backend, async putFile(): Promise<{ created: boolean }> { throw new Error('store unavailable'); } };
  await assert.rejects(run(root2, portal(), { durable: { backend: failing, prefix: 'df', required: true } }), /store unavailable/);
  const store = createInstrumentStore(root2, ACRIS_SOURCE_ID);
  for (const f of ['36005', '36047', '36061', '36081']) assert.equal(await store.currentGeneration(`us-county-${f}`), null);
  // Not required: the failure is reported per table and the run proceeds.
  const lenient = await run(root2, portal(), { durable: { backend: failing, prefix: 'df', required: false } });
  assert.equal(lenient.outcome, 'INGESTED', lenient.reason);
  assert.ok(Object.values(lenient.durable ?? {}).every((v) => 'failed' in v));
});

test('throttling: Retry-After is honoured in full past the backoff cap, refused beyond an hour; one limiter spaces a whole run', async () => {
  assert.equal(retryDelayMs(1, 2_000, 120_000, null, 'u'), 2_000);
  assert.equal(retryDelayMs(10, 2_000, 120_000, null, 'u'), 120_000);
  assert.equal(retryDelayMs(1, 2_000, 120_000, 300_000, 'u'), 300_000, 'the publisher asked for 300 s: not cut to the 120 s cap');
  assert.throws(() => retryDelayMs(1, 2_000, 120_000, SOCRATA_MAX_RETRY_AFTER_MS + 1, 'u'), /asked to retry after/);
  // Discovery's five metadata requests share one limiter, on a controlled clock
  // that only sleep advances: every request is at least 1 s after the previous one.
  let clock = 0;
  const sent: number[] = [];
  const f = mockFetch(portal());
  await discoverAcris({
    fetchImpl: (async (...args: Parameters<typeof fetch>) => { sent.push(clock); return f(...args); }) as typeof fetch,
    sleep: async (ms: number) => { clock += ms; },
    now: () => clock,
  });
  assert.equal(sent.length, 5);
  for (let i = 1; i < sent.length; i++) assert.ok(sent[i]! - sent[i - 1]! >= 1000, `requests at ${JSON.stringify(sent)}`);
  // Concurrent callers each reserve the next slot before waiting: never the same moment.
  const { createRateLimiter } = await import('../src/runtime/retry.ts');
  const slept: number[] = [];
  const limiter = createRateLimiter(1000, { now: () => 0, sleep: async (ms: number) => { slept.push(ms); } });
  await Promise.all([limiter.acquire(), limiter.acquire(), limiter.acquire()]);
  assert.deepEqual(slept.sort((a, b) => a - b), [1000, 2000]);
  // A timer that wakes late pushes the next grant out: grants stay >= 1 s apart.
  let late = 0;
  const granted: number[] = [];
  const lagging = createRateLimiter(1000, { now: () => late, sleep: async (ms: number) => { late += ms + 500; } });
  await Promise.all([0, 1, 2, 3].map(() => lagging.acquire().then(() => { granted.push(late); })));
  for (let i = 1; i < granted.length; i++) assert.ok(granted[i]! - granted[i - 1]! >= 1000, `grants at ${JSON.stringify(granted)}`);
});
