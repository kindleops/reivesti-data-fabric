/**
 * One ACRIS document → canonical instrument rows (DF-0R).
 *
 * What this file refuses to do — each refusal is tested:
 *
 *  - It never emits a sale, a price or sale economics. A deed's DOC. AMOUNT is
 *    kept as `amount` with `amountSemantics: STATED_CONSIDERATION_UNVERIFIED`.
 *  - It never states a balance. A mortgage's amount is
 *    `PRINCIPAL_STATED_AT_RECORDING`; nothing here knows what is owed today.
 *  - It never treats a satisfaction as proof the property is free of debt. A
 *    release links to the mortgage it names, when it names one, and says
 *    nothing about any other.
 *  - It never puts a person's name or address on the public plane. Parties go
 *    to the restricted rows only; the public instrument carries role counts.
 *  - It never mints a property. A lot's BBL becomes a property id computed
 *    exactly as the New York statewide parcel source computes it
 *    (`nyParcelIdentity`), and whether that property EXISTS in the estate is
 *    a separate, measured fact (`linkage` in `pipeline.ts`).
 */
import { canonicalJson, deterministicId, sha256 } from '../../core/hash.ts';
import { NYC_ACRIS_SOURCE_ID } from '../../registry/sources.ts';
import { instrumentIdOf } from '../../canonical/instruments.ts';
import type { InstrumentFamily } from '../../canonical/instruments.ts';
import { nyParcelIdentity } from '../ny-statewide-parcels/identity.ts';
import type { AcrisDocumentGroup } from './derive.ts';
import { ACRIS_BOROUGHS, parseAcrisDate, parseAcrisNumber } from './tables.ts';
import { amountSemanticsOf, capabilityOfFamily, classifyAcrisDocType, partyRoleOf } from './taxonomy.ts';

export const ACRIS_SOURCE_ID = NYC_ACRIS_SOURCE_ID;
/**
 * norm_2: reference resolution (CRFN, reel/page, DOCUMENT ID → the target
 * document) as its own public table.
 */
export const ACRIS_NORMALIZATION_VERSION = 'nyc_acris_norm_3';

/** Public plane. */
export type AcrisInstrument = {
  readonly instrumentId: string;
  readonly sourceId: string;
  readonly documentId: string;
  readonly crfn: string | null;
  readonly countyFips: string;
  readonly recordedBorough: string;
  readonly documentTypeRaw: string;
  readonly family: InstrumentFamily;
  readonly familyMapped: boolean;
  readonly partial: boolean;
  /** The registry capability this document evidences, if any. */
  readonly capability: 'deed' | 'mortgage' | 'mortgage_release' | 'lien' | null;
  readonly documentDate: string | null;
  readonly recordedAt: string | null;
  readonly modifiedAt: string | null;
  /** DOC. AMOUNT verbatim. Read `amountSemantics` before reading this. */
  readonly amount: number | null;
  readonly amountSemantics: string;
  readonly percentTransferred: number | null;
  readonly reel: string | null;
  readonly goodThrough: string | null;
  readonly lotCount: number;
  readonly partyRoleCounts: Readonly<Record<string, number>>;
  readonly referenceCount: number;
  /** sha256 over the document's four tables' rows: the change-detection key. */
  readonly contentDigest: string;
};

export type AcrisPropertyLink = {
  readonly instrumentId: string;
  readonly documentId: string;
  readonly ordinal: number;
  readonly lotCountyFips: string | null;
  readonly borough: string;
  readonly block: number | null;
  readonly lot: number | null;
  /** 10-digit BBL, or null when the lot cannot form one. */
  readonly bbl: string | null;
  /** nyParcelIdentity(county, borough SWIS, BBL).propertyId, or null. */
  readonly propertyId: string | null;
  readonly linkState: 'DIRECT_PARCEL' | 'UNRESOLVED';
  readonly linkMethod: string;
  readonly propertyType: string | null;
  readonly easement: boolean;
  readonly partialLot: string | null;
  readonly airRights: boolean;
  readonly subterraneanRights: boolean;
  /** The lot's situs as the index states it: property location, not a person's address. */
  readonly streetNumber: string | null;
  readonly streetName: string | null;
  readonly unit: string | null;
};

export type AcrisReference = {
  readonly referenceId: string;
  readonly fromInstrumentId: string;
  readonly fromDocumentId: string;
  readonly referenceType: 'SATISFIES' | 'RELEASES' | 'ASSIGNS' | 'AMENDS' | 'REFERENCES';
  /**
   * The target, by ACRIS DOCUMENT ID (citywide-unique). Resolved against the
   * estate by document id in the fold, never by a computed instrument id: the
   * target may be recorded in another borough.
   */
  readonly toDocumentId: string | null;
  readonly toCrfn: string | null;
  readonly toReel: string | null;
};

/**
 * A reference's target, resolved deterministically against every document in
 * the same release. A reference names its target by DOCUMENT ID, else CRFN
 * (City Register File Number, 2003 onward), else reel/page (older records,
 * where one page may hold several documents). Exactly one candidate document
 * → RESOLVED; several → AMBIGUOUS (never chosen between); none → NOT_FOUND
 * (outside this release, or a quarantined document); no pointer → NO_TARGET.
 */
export type AcrisReferenceResolution = {
  readonly referenceId: string;
  readonly fromDocumentId: string;
  readonly referenceType: AcrisReference['referenceType'];
  readonly method: 'DOCUMENT_ID' | 'CRFN' | 'REEL' | 'NONE';
  readonly state: 'RESOLVED' | 'AMBIGUOUS' | 'NOT_FOUND' | 'NO_TARGET';
  readonly toDocumentId: string | null;
  readonly toFamily: InstrumentFamily | null;
  readonly candidates: number;
  /** AMBIGUOUS only: the first ten candidate DOCUMENT IDs, sorted. */
  readonly candidateDocumentIds: readonly string[];
};

/**
 * Where every public field's value comes from. `copied`: a publisher text
 * column, verbatim (trimmed). `derived`: a code from a closed vocabulary, a
 * number, a date, a boolean, an id or a digest computed by this connector.
 * The restricted-data audit searches the copied fields for party values; the
 * sentinel proves the derived ones never depend on a party column. Exhaustive
 * by type: adding a public field without classifying it does not compile.
 */
type Origin = 'copied' | 'derived';
export const ACRIS_PUBLIC_FIELD_ORIGIN = {
  instrument: {
    instrumentId: 'derived', sourceId: 'derived', documentId: 'copied', crfn: 'copied', countyFips: 'derived',
    recordedBorough: 'copied', documentTypeRaw: 'copied', family: 'derived', familyMapped: 'derived', partial: 'derived',
    capability: 'derived', documentDate: 'derived', recordedAt: 'derived', modifiedAt: 'derived', amount: 'derived',
    amountSemantics: 'derived', percentTransferred: 'derived', reel: 'copied', goodThrough: 'derived', lotCount: 'derived',
    partyRoleCounts: 'derived', referenceCount: 'derived', contentDigest: 'derived',
  } satisfies Record<keyof AcrisInstrument, Origin>,
  link: {
    instrumentId: 'derived', documentId: 'copied', ordinal: 'derived', lotCountyFips: 'derived', borough: 'copied',
    block: 'derived', lot: 'derived', bbl: 'derived', propertyId: 'derived', linkState: 'derived', linkMethod: 'derived',
    propertyType: 'copied', easement: 'derived', partialLot: 'copied', airRights: 'derived', subterraneanRights: 'derived',
    streetNumber: 'copied', streetName: 'copied', unit: 'copied',
  } satisfies Record<keyof AcrisPropertyLink, Origin>,
  reference: {
    referenceId: 'derived', fromInstrumentId: 'derived', fromDocumentId: 'copied', referenceType: 'derived',
    toDocumentId: 'copied', toCrfn: 'copied', toReel: 'copied',
  } satisfies Record<keyof AcrisReference, Origin>,
};

const copiedKeys = <T extends Record<string, Origin>>(m: T): string[] => Object.keys(m).filter((k) => m[k] === 'copied');
const COPIED = {
  instrument: copiedKeys(ACRIS_PUBLIC_FIELD_ORIGIN.instrument),
  link: copiedKeys(ACRIS_PUBLIC_FIELD_ORIGIN.link),
  reference: copiedKeys(ACRIS_PUBLIC_FIELD_ORIGIN.reference),
};

/** The document's copied public values, NUL-separated so no match can span two fields. */
export function copiedPublicText(instrument: AcrisInstrument, links: readonly AcrisPropertyLink[], references: readonly AcrisReference[]): string {
  const out: string[] = [];
  const take = (o: Record<string, unknown>, keys: readonly string[]): void => {
    for (const k of keys) { const v = o[k]; if (typeof v === 'string') out.push(v); }
  };
  take(instrument, COPIED.instrument);
  for (const l of links) take(l, COPIED.link);
  for (const r of references) take(r, COPIED.reference);
  return out.join('\u0000');
}

// ---------------------------------------------------------------------------
// Reference resolution keys
// ---------------------------------------------------------------------------

/** Digits only, leading zeros dropped; null for anything else, or zero. */
function reelPart(v: string | undefined): string | null {
  const t = (v ?? '').trim();
  if (!/^[0-9]+$/.test(t)) return null;
  const n = t.replace(/^0+/, '');
  return n === '' ? null : n;
}

/**
 * The keys a document can be found by: `D_<document id>`, `C_<crfn>`,
 * `R_<borough>_<reel year>_<reel number>_<page>`. Characters [0-9A-Z_] only,
 * so a key's prefix names a scratch bucket.
 */
export function documentResolutionKeys(instrument: AcrisInstrument): string[] {
  const keys = [`D_${instrument.documentId}`];
  if (instrument.crfn !== null && /^[0-9A-Z]+$/.test(instrument.crfn)) keys.push(`C_${instrument.crfn}`);
  if (instrument.reel !== null) {
    const [yr, nbr, pg] = instrument.reel.split('/');
    const b = reelPart(instrument.recordedBorough); const y = reelPart(yr); const n = reelPart(nbr); const p = reelPart(pg);
    if (b !== null && y !== null && n !== null && p !== null) keys.push(`R_${b}_${y}_${n}_${p}`);
  }
  return keys;
}

/** The one key a reference names its target by (DOCUMENT ID, else CRFN, else reel/page), or null. */
export function referenceResolutionKey(r: AcrisReference): { key: string; method: 'DOCUMENT_ID' | 'CRFN' | 'REEL' } | null {
  if (r.toDocumentId !== null && /^[0-9A-Z_]+$/.test(r.toDocumentId)) return { key: `D_${r.toDocumentId}`, method: 'DOCUMENT_ID' };
  if (r.toCrfn !== null && /^[0-9A-Z]+$/.test(r.toCrfn)) return { key: `C_${r.toCrfn}`, method: 'CRFN' };
  if (r.toReel !== null) {
    // toReel is year/borough/number/page, as the References table orders them.
    const [yr, borough, nbr, pg] = r.toReel.split('/');
    const b = reelPart(borough); const y = reelPart(yr); const n = reelPart(nbr); const p = reelPart(pg);
    if (b !== null && y !== null && n !== null && p !== null) return { key: `R_${b}_${y}_${n}_${p}`, method: 'REEL' };
  }
  return null;
}

/** Restricted plane only. */
export type AcrisParty = {
  readonly instrumentId: string;
  readonly documentId: string;
  readonly ordinal: number;
  readonly partyType: string;
  readonly role: string;
  readonly name: string | null;
  readonly address1: string | null;
  readonly address2: string | null;
  readonly city: string | null;
  readonly state: string | null;
  readonly zip: string | null;
  readonly country: string | null;
};

export type NormalizedAcrisDocument =
  | {
    readonly kind: 'DOCUMENT';
    readonly instrument: AcrisInstrument;
    readonly links: readonly AcrisPropertyLink[];
    readonly references: readonly AcrisReference[];
    readonly parties: readonly AcrisParty[];
  }
  | {
    readonly kind: 'QUARANTINED';
    readonly documentId: string;
    readonly reason: 'ORPHAN_NO_MASTER' | 'DUPLICATE_MASTER' | 'BOROUGH_NOT_RECORDED_IN_ACRIS' | 'UNPARSEABLE';
    readonly childRows: number;
    readonly detail?: string;
  };

const text = (v: string | undefined): string | null => {
  if (v === undefined) return null;
  const t = v.trim();
  return t === '' ? null : t;
};
const flag = (v: string | undefined): boolean => (v ?? '').trim().toUpperCase() === 'Y';

function referenceTypeOf(family: InstrumentFamily): AcrisReference['referenceType'] {
  switch (family) {
    case 'MORTGAGE_RELEASE': return 'SATISFIES';
    case 'LIEN_RELEASE': return 'RELEASES';
    case 'MORTGAGE_ASSIGNMENT': return 'ASSIGNS';
    case 'CORRECTION': return 'AMENDS';
    default: return 'REFERENCES';
  }
}

/** The instrument id ACRIS's DOCUMENT ID maps to: citywide-unique, scoped to the recording county. */
export function acrisInstrumentId(countyFips: string, documentId: string): string {
  return instrumentIdOf(countyFips, 'unknown', documentId);
}

/**
 * The BBL of a lot: borough(1) + block(5) + lot(4). Null when the parts do not
 * fit — never padded into a different number.
 */
export function bblOf(borough: string, block: number | null, lot: number | null): string | null {
  if (!/^[1-5]$/.test(borough) || block === null || lot === null) return null;
  if (!Number.isInteger(block) || !Number.isInteger(lot) || block < 0 || block > 99_999 || lot < 0 || lot > 9_999) return null;
  return `${borough}${String(block).padStart(5, '0')}${String(lot).padStart(4, '0')}`;
}

export function normalizeAcrisDocument(group: AcrisDocumentGroup): NormalizedAcrisDocument {
  const childRows = group.legals.length + group.parties.length + group.references.length;
  if (group.masters.length === 0) return { kind: 'QUARANTINED', documentId: group.documentId, reason: 'ORPHAN_NO_MASTER', childRows };
  if (group.masters.length > 1) {
    // Identical restatements are one row; differing ones are a publisher defect we will not choose between.
    const distinct = new Set(group.masters.map((m) => JSON.stringify(m)));
    if (distinct.size > 1) return { kind: 'QUARANTINED', documentId: group.documentId, reason: 'DUPLICATE_MASTER', childRows, detail: `${distinct.size} differing master rows` };
  }
  const m = group.masters[0] as string[];
  const recordedBorough = (m[3] ?? '').trim();
  const borough = ACRIS_BOROUGHS[recordedBorough];
  if (borough === undefined || borough.countyFips === '36085') {
    return { kind: 'QUARANTINED', documentId: group.documentId, reason: 'BOROUGH_NOT_RECORDED_IN_ACRIS', childRows, detail: recordedBorough };
  }
  try {
    const instrumentId = acrisInstrumentId(borough.countyFips, group.documentId);
    const cls = classifyAcrisDocType(m[4] ?? null);
    const reelYr = text(m[9]); const reelNbr = text(m[10]); const reelPg = text(m[11]);
    const links: AcrisPropertyLink[] = group.legals
      .map((l) => l)
      .sort(compareRows)
      .map((l, i) => linkOf(instrumentId, group.documentId, i + 1, l));
    const references: AcrisReference[] = group.references
      .slice().sort(compareRows)
      .map((r, i) => referenceOf(instrumentId, group.documentId, cls.family, i + 1, r));
    const parties: AcrisParty[] = group.parties
      .slice().sort(compareRows)
      .map((p, i) => ({
        instrumentId,
        documentId: group.documentId,
        ordinal: i + 1,
        partyType: (p[2] ?? '').trim(),
        role: partyRoleOf(cls.docTypeRaw, p[2] ?? ''),
        name: text(p[3]),
        address1: text(p[4]),
        address2: text(p[5]),
        country: text(p[6]),
        city: text(p[7]),
        state: text(p[8]),
        zip: text(p[9]),
      }));
    const roleCounts: Record<string, number> = {};
    for (const p of parties) roleCounts[p.role] = (roleCounts[p.role] ?? 0) + 1;
    const instrument: AcrisInstrument = {
      instrumentId,
      sourceId: ACRIS_SOURCE_ID,
      documentId: group.documentId,
      crfn: text(m[2]),
      countyFips: borough.countyFips,
      recordedBorough,
      documentTypeRaw: cls.docTypeRaw,
      family: cls.family,
      familyMapped: cls.mapped,
      partial: cls.partial,
      capability: capabilityOfFamily(cls.family),
      documentDate: parseAcrisDate(m[5] ?? ''),
      recordedAt: parseAcrisDate(m[7] ?? ''),
      modifiedAt: parseAcrisDate(m[8] ?? ''),
      amount: parseAcrisNumber(m[6] ?? ''),
      amountSemantics: amountSemanticsOf(cls.family),
      percentTransferred: parseAcrisNumber(m[12] ?? ''),
      reel: reelYr !== null && reelYr !== '0' ? `${reelYr}/${reelNbr ?? ''}/${reelPg ?? ''}` : null,
      goodThrough: parseAcrisDate(m[13] ?? ''),
      lotCount: links.length,
      partyRoleCounts: roleCounts,
      referenceCount: references.length,
      contentDigest: documentDigest(group),
    };
    return { kind: 'DOCUMENT', instrument, links, references, parties };
  } catch (e) {
    return { kind: 'QUARANTINED', documentId: group.documentId, reason: 'UNPARSEABLE', childRows, detail: e instanceof Error ? e.message : String(e) };
  }
}

function compareRows(a: readonly string[], b: readonly string[]): number {
  const x = JSON.stringify(a); const y = JSON.stringify(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

/** Order-independent within each table, so publisher row order never changes a document's digest. */
export function documentDigest(group: AcrisDocumentGroup): string {
  const sorted = (rows: readonly string[][]): string[] => rows.map((r) => JSON.stringify(r)).sort();
  return sha256(canonicalJson({
    m: sorted(group.masters as string[][]), l: sorted(group.legals as string[][]),
    p: sorted(group.parties as string[][]), r: sorted(group.references as string[][]),
  }));
}

function linkOf(instrumentId: string, documentId: string, ordinal: number, l: string[]): AcrisPropertyLink {
  const borough = (l[2] ?? '').trim();
  const block = parseAcrisNumber(l[3] ?? '');
  const lot = parseAcrisNumber(l[4] ?? '');
  const b = ACRIS_BOROUGHS[borough];
  const bbl = bblOf(borough, block, lot);
  let propertyId: string | null = null;
  let method = 'bbl';
  if (bbl === null || b === undefined) {
    method = b === undefined ? 'no_borough' : 'no_bbl';
  } else {
    propertyId = nyParcelIdentity(b.countyFips, b.swis, bbl, 'acris_legal').propertyId;
  }
  return {
    instrumentId,
    documentId,
    ordinal,
    lotCountyFips: b?.countyFips ?? null,
    borough,
    block,
    lot,
    bbl,
    propertyId,
    linkState: propertyId === null ? 'UNRESOLVED' : 'DIRECT_PARCEL',
    linkMethod: method,
    propertyType: text(l[9]),
    easement: flag(l[5]),
    partialLot: text(l[6]),
    airRights: flag(l[7]),
    subterraneanRights: flag(l[8]),
    streetNumber: text(l[10]),
    streetName: text(l[11]),
    unit: text(l[12]),
  };
}

function referenceOf(
  instrumentId: string, documentId: string, family: InstrumentFamily, ordinal: number, r: string[],
): AcrisReference {
  const toDocumentId = text(r[3]);
  const reelYr = text(r[4]);
  const toReel = reelYr !== null && reelYr !== '0' ? `${reelYr}/${text(r[5]) ?? ''}/${text(r[6]) ?? ''}/${text(r[7]) ?? ''}` : null;
  return {
    referenceId: deterministicId('acris_ref', documentId, String(ordinal), JSON.stringify(r)),
    fromInstrumentId: instrumentId,
    fromDocumentId: documentId,
    referenceType: referenceTypeOf(family),
    toDocumentId,
    toCrfn: text(r[2]),
    toReel,
  };
}
