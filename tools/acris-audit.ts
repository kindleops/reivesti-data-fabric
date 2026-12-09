/**
 * Independent audit of the activated ACRIS instrument plane (DF-0R).
 *
 *   node tools/acris-audit.ts <varRoot>
 *
 * Reads the generation each county's manifest names back from disk (every
 * table read is pinned to that generation, so an activation during the audit
 * cannot mix two generations into one report) — not the pipeline's own
 * counters — and reports aggregates only: families by decade,
 * capability totals, amount-semantics conformance, satisfaction → mortgage
 * resolution (re-checked against the plane's own families), lots linked to existing New York properties, and a public-plane
 * scan for party-shaped fields. No row content is printed.
 */
import { countyPartition } from '../src/canonical/partitions.ts';
import { createInstrumentStore } from '../src/runtime/instrument-store.ts';
import { createPartitionStore } from '../src/runtime/partition-store.ts';
import { NYC_ACRIS_SOURCE_ID } from '../src/registry/sources.ts';

const varRoot = process.argv[2];
if (!varRoot) { process.stderr.write('usage: node tools/acris-audit.ts <varRoot>\n'); process.exit(2); }

const store = createInstrumentStore(varRoot, NYC_ACRIS_SOURCE_ID);
const partitions = createPartitionStore(varRoot);
const EXPECTED: Readonly<Record<string, string>> = {
  CONVEYANCE: 'STATED_CONSIDERATION_UNVERIFIED', MORTGAGE: 'PRINCIPAL_STATED_AT_RECORDING',
};
const FORBIDDEN_PUBLIC_KEYS = ['name', 'address1', 'address2', 'salePrice', 'saleEconomics', 'balance', 'outstandingBalance'];

type Inst = { documentId: string; family: string; capability: string | null; recordedAt: string | null; amountSemantics: string; partial: boolean; countyFips: string };

const byFamilyDecade: Record<string, Record<string, number>> = {};
const byCapability: Record<string, number> = {};
let instruments = 0; let semanticViolations = 0; let forbiddenKeys = 0;
const mortgageIds = new Set<string>();
const manifests = await store.manifests();
// No activated generation is no audit at all, never a clean one.
if (manifests.length === 0) { process.stderr.write(`incomplete audit: no activated ACRIS generation under ${varRoot}\n`); process.exit(1); }
// Every read below is of the generation the manifest names, never of CURRENT-now.
const read = (m: (typeof manifests)[number], table: Parameters<typeof store.readTableAt>[2]) => store.readTableAt(m.scopeId, m.generation, table);
for (const m of manifests) {
  for await (const line of read(m, 'instruments')) {
    const i = JSON.parse(line) as Inst & Record<string, unknown>;
    instruments += 1;
    for (const k of FORBIDDEN_PUBLIC_KEYS) if (k in i) forbiddenKeys += 1;
    const decade = i.recordedAt === null ? 'unknown' : `${i.recordedAt.slice(0, 3)}0s`;
    (byFamilyDecade[i.family] ??= {})[decade] = (byFamilyDecade[i.family]![decade] ?? 0) + 1;
    if (i.capability !== null) byCapability[i.capability] = (byCapability[i.capability] ?? 0) + 1;
    const expected = EXPECTED[i.family];
    if (expected !== undefined && i.amountSemantics !== expected) semanticViolations += 1;
    if (i.family === 'MORTGAGE') mortgageIds.add(i.documentId);
  }
}

// Satisfactions → the mortgage they name, as recorded (the pointer kind).
let releaseRefs = 0; let releaseRefsByDocId = 0; let releaseRefsResolved = 0; let releaseRefsByCrfnOrReelOnly = 0;
for (const m of manifests) {
  for await (const line of read(m, 'references')) {
    const r = JSON.parse(line) as { referenceType: string; toDocumentId: string | null; toCrfn: string | null; toReel: string | null; fromDocumentId: string };
    if (r.referenceType !== 'SATISFIES') continue;
    releaseRefs += 1;
    if (r.toDocumentId !== null) {
      releaseRefsByDocId += 1;
      if (mortgageIds.has(r.toDocumentId)) releaseRefsResolved += 1;
    } else if (r.toCrfn !== null || r.toReel !== null) releaseRefsByCrfnOrReelOnly += 1;
  }
}

// Resolution, checked against the plane: one row per reference; EVERY
// RESOLVED satisfaction's target family is what the plane says it is, whatever
// the family. Pass 1 collects the targets, pass 2 looks up only those in the
// instruments (bounded memory: ~3 million ids, not all 17 million), pass 3
// compares.
const resolution = { rows: 0, byMethodState: {} as Record<string, number>, satisfies: { rows: 0, resolved: 0, resolvedToMortgage: 0, targetFamilyConfirmedByPlane: 0, targetFamilyContradicted: 0, targetMissingFromPlane: 0, ambiguous: 0, notFound: 0, noTarget: 0 } };
type Res = { referenceType: string; method: string; state: string; toDocumentId: string | null; toFamily: string | null };
let resolutionRowsEqualReferenceRows = true;
const targets = new Map<string, number>(); // target document id -> family index (-1 until seen)
const FAMILIES: string[] = [];
for (const m of manifests) {
  let n = 0;
  for await (const line of read(m, 'reference_resolutions')) {
    n += 1;
    const r = JSON.parse(line) as Res;
    resolution.byMethodState[`${r.method}:${r.state}`] = (resolution.byMethodState[`${r.method}:${r.state}`] ?? 0) + 1;
    if (r.referenceType !== 'SATISFIES') continue;
    const s = resolution.satisfies;
    s.rows += 1;
    if (r.state === 'AMBIGUOUS') s.ambiguous += 1;
    else if (r.state === 'NOT_FOUND') s.notFound += 1;
    else if (r.state === 'NO_TARGET') s.noTarget += 1;
    else if (r.state === 'RESOLVED') {
      s.resolved += 1;
      if (r.toFamily === 'MORTGAGE') s.resolvedToMortgage += 1;
      if (r.toDocumentId !== null) targets.set(r.toDocumentId, -1);
    }
  }
  resolution.rows += n;
  if (n !== m.tables.references.rows) resolutionRowsEqualReferenceRows = false;
}
for (const m of manifests) {
  for await (const line of read(m, 'instruments')) {
    const i = JSON.parse(line) as Inst;
    if (!targets.has(i.documentId)) continue;
    let k = FAMILIES.indexOf(i.family);
    if (k === -1) { FAMILIES.push(i.family); k = FAMILIES.length - 1; }
    targets.set(i.documentId, k);
  }
}
for (const m of manifests) {
  for await (const line of read(m, 'reference_resolutions')) {
    const r = JSON.parse(line) as Res;
    if (r.referenceType !== 'SATISFIES' || r.state !== 'RESOLVED') continue;
    const s = resolution.satisfies;
    const k = r.toDocumentId === null ? -1 : (targets.get(r.toDocumentId) ?? -1);
    if (k === -1) s.targetMissingFromPlane += 1;
    else if (FAMILIES[k] === r.toFamily) s.targetFamilyConfirmedByPlane += 1;
    else s.targetFamilyContradicted += 1;
  }
}
targets.clear();

// Lots on existing New York properties, by family of the document.
const estate = new Map<string, Set<string>>();
for (const fips of ['36005', '36047', '36061', '36081']) {
  const s = new Set<string>();
  for await (const line of partitions.readTable(countyPartition('PROPERTY_RESOLUTION', fips), 'resolutions')) {
    const r = JSON.parse(line) as { propertyId?: string; state?: string };
    if (r.propertyId && r.state === 'resolved') s.add(r.propertyId);
  }
  estate.set(fips, s);
}
const instFamily = new Map<string, string>();
for (const m of manifests) {
  for await (const line of read(m, 'instruments')) {
    const i = JSON.parse(line) as Inst;
    if (i.capability !== null) instFamily.set(i.documentId, i.capability);
  }
}
const linkedProperties: Record<string, Set<string>> = {};
let lotRows = 0; let lotRowsLinked = 0;
for (const m of manifests) {
  for await (const line of read(m, 'property_links')) {
    const l = JSON.parse(line) as { documentId: string; propertyId: string | null; lotCountyFips: string | null };
    lotRows += 1;
    if (l.propertyId === null || l.lotCountyFips === null) continue;
    if (!estate.get(l.lotCountyFips)?.has(l.propertyId)) continue;
    lotRowsLinked += 1;
    const cap = instFamily.get(l.documentId);
    if (cap !== undefined) (linkedProperties[cap] ??= new Set()).add(l.propertyId);
  }
}
const estateTotal = [...estate.values()].reduce((n, s) => n + s.size, 0);

process.stdout.write(`${JSON.stringify({
  generations: manifests.map((m) => ({ scope: m.scopeId, generation: m.generation, outputDigest: m.outputDigest, rows: Object.fromEntries(Object.entries(m.tables).map(([k, v]) => [k, v.rows])), restrictedRows: m.restricted.parties.rows })),
  instruments,
  byCapability,
  byFamilyDecade,
  amountSemanticViolations: semanticViolations,
  forbiddenPublicKeys: forbiddenKeys,
  satisfactions: { references: releaseRefs, byDocumentId: releaseRefsByDocId, byDocumentIdToMortgageInPlane: releaseRefsResolved, byCrfnOrReelOnly: releaseRefsByCrfnOrReelOnly },
  referenceResolution: { ...resolution, resolutionRowsEqualReferenceRows },
  lots: { rows: lotRows, onExistingNyProperty: lotRowsLinked },
  estateProperties: estateTotal,
  propertiesWithHistory: Object.fromEntries(Object.entries(linkedProperties).map(([k, v]) => [k, v.size])),
}, null, 1)}\n`);
