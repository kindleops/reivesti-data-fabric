/**
 * DF-0Q.1: live, evidence-backed source research, applied to the candidate
 * model DF-0Q introduced.
 *
 * DF-0Q recorded 27 national leads as hypotheses because its runtime had no
 * web access. DF-0Q.1 opened the publishers' own pages, read their terms and,
 * where a public machine interface exists, made a few small metadata requests.
 * What was read is stored as data in `reference/national-source-research/`
 * (one record per candidate, each claim with its URL, a verbatim quote and the
 * retrieval date) so a later pass can re-check it mechanically.
 *
 * Nothing here is a new ranking or a new verdict vocabulary for the runtime:
 *
 *   - a research record is folded onto a `SourceCandidate` (evidence,
 *     verification level, cost / automation / acquisition hypotheses now
 *     backed by evidence), and the candidate is then scored by the existing
 *     `transactionPriority` (or the general `rankCandidate`), whose eligibility
 *     gate is `checkPromotion`;
 *   - the researcher's disposition (VERIFIED_AUTOMATED, MANUAL_ONLY, …) is kept
 *     as a label for reports, and `dispositionConsistency` checks it against
 *     what the evidence actually proves: a record cannot say VERIFIED_AUTOMATED
 *     unless the candidate it produces passes `checkPromotion`.
 *
 * Nothing here touches the source registry. A verified candidate is a
 * candidate; becoming a source is a separate, reviewed change.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AcquisitionClass, AutomationStatus, Capability, CostClass, RefreshFrequency } from '../registry/types.ts';
import { candidateId, checkPromotion, type ResearchEvidence, type SourceCandidate, type VerificationLevel } from './candidates.ts';
import type { TransactionSemanticClass } from './transaction-semantics.ts';

/** The researcher's disposition. A report label, checked against the evidence; never read by the runtime. */
export type ResearchDisposition =
  | 'VERIFIED_AUTOMATED'
  | 'VERIFICATION_PENDING'
  | 'MANUAL_ONLY'
  | 'PAID_OPTIONAL'
  | 'PROHIBITED_AUTOMATION'
  | 'UNKNOWN';

export const RESEARCH_DISPOSITIONS: readonly ResearchDisposition[] = [
  'VERIFIED_AUTOMATED', 'VERIFICATION_PENDING', 'MANUAL_ONLY', 'PAID_OPTIONAL', 'PROHIBITED_AUTOMATION', 'UNKNOWN',
];

export type ResearchRecord = {
  /** Stable research key. */
  readonly key: string;
  /** Present when the record verifies a DF-0Q lead: that lead's candidateId, so ids are preserved. */
  readonly leadCandidateId?: string | null;
  readonly authority: string;
  readonly sourceName: string;
  readonly jurisdiction: {
    readonly states: readonly string[];
    readonly countyFips?: readonly string[] | null;
    readonly description?: string;
    /**
     * Whether the record's evidence establishes coverage of every county in its
     * states. Required when no county list is given; anything but `true` scopes
     * the record to no county.
     */
    readonly coverageComplete?: boolean;
  };
  readonly capabilities: readonly Capability[];
  readonly transactionSemantics: readonly TransactionSemanticClass[];
  readonly evidence: readonly ResearchEvidence[];
  readonly access: {
    readonly mechanism: string;
    readonly endpoint: string | null;
    readonly authentication: string;
    readonly session: string;
    readonly captcha: string;
    readonly pagination: string;
    readonly rateLimit: string;
    readonly bulk: boolean | null;
  };
  readonly legal: {
    readonly sourceDataFee: string;
    readonly automationPermission: 'sanctioned' | 'manual_only' | 'prohibited' | 'unknown';
    readonly redistribution: string;
    readonly commercialUse: string;
    readonly ambiguities: readonly string[];
  };
  readonly content: {
    readonly fields: readonly string[];
    readonly recordSemantics: string;
    readonly propertyIdentifier: string;
    readonly documentIdentifier: string | null;
    readonly historicalDepth: string;
    readonly coverage: string;
    readonly cadence: string;
    readonly publicationLag: string;
  };
  readonly engineering: {
    readonly format: string;
    readonly expectedScale: string;
    readonly platformFamily: string;
    readonly parserComplexity: string;
    readonly identityLinkage: string;
    readonly releaseFingerprint: string;
  };
  readonly accessTest: {
    readonly performed: boolean;
    readonly requests: readonly string[];
    readonly httpStatus: number | null;
    readonly result: string;
    readonly retrievedAt: string | null;
  };
  readonly verdict: ResearchDisposition;
  readonly verdictRationale: string;
  readonly effort: string;
  readonly productionCoreRecommendation: string;
  readonly assumptions: readonly string[];
};

export type MatrixCell = {
  readonly status: ResearchDisposition | 'NONE_FOUND_IN_SEARCH' | 'NOT_RESEARCHED' | 'INTEGRATED';
  readonly source: string | null;
  readonly url: string | null;
  readonly note: string;
};

export const MATRIX_CATEGORIES = [
  'parcel', 'assessment', 'sales', 'deed', 'mortgage', 'lien', 'foreclosure', 'taxDelinquency',
] as const;
export type MatrixCategory = (typeof MATRIX_CATEGORIES)[number];

export type JurisdictionRow = {
  readonly state: string;
  readonly categories: Readonly<Record<MatrixCategory, MatrixCell>>;
  readonly strongestCandidateKey: string | null;
  readonly majorBlockers: readonly string[];
  readonly completeness: 'COMPLETE' | 'PARTIAL' | 'NOT_RESEARCHED';
  readonly notes: string;
};

export const RESEARCH_DIR = join(import.meta.dirname, '..', '..', 'reference', 'national-source-research');

export function loadResearchRecords(dir: string = RESEARCH_DIR): readonly ResearchRecord[] {
  return (JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8')) as { candidates: ResearchRecord[] }).candidates;
}

export function loadJurisdictionMatrix(dir: string = RESEARCH_DIR): readonly JurisdictionRow[] {
  return (JSON.parse(readFileSync(join(dir, 'jurisdiction-matrix.json'), 'utf8')) as { rows: JurisdictionRow[] }).rows;
}

// ---------------------------------------------------------------------------
// Folding a record onto the candidate model
// ---------------------------------------------------------------------------

const CADENCES: ReadonlySet<string> = new Set(['continuous', 'daily', 'weekly', 'biweekly', 'monthly', 'quarterly', 'annual', 'irregular']);

/** The cost class the evidence supports. Only an explicitly free fee is free. */
export function costOf(record: ResearchRecord): CostClass {
  const fee = record.legal.sourceDataFee.toLowerCase();
  if (fee.startsWith('paid')) return fee.includes('subscription') ? 'PAID_SUBSCRIPTION' : 'PAID_PER_RECORD';
  if (!fee.startsWith('free')) return 'UNKNOWN_COST';
  switch (record.engineering.platformFamily) {
    case 'socrata_soda': case 'ckan_datastore': case 'arcgis_rest': case 'carto_sql': return 'FREE_OPEN_DATA';
    case 'documented_api': return 'FREE_API';
    case 'government_bulk_archive': return 'FREE_BULK';
    default: return 'FREE_PUBLIC_DOWNLOAD';
  }
}

/** The acquisition mechanism the evidence supports. */
export function acquisitionOf(record: ResearchRecord): AcquisitionClass {
  if (record.verdict === 'PROHIBITED_AUTOMATION' || record.legal.automationPermission === 'prohibited') return 'PROHIBITED_AUTOMATION';
  if (record.verdict === 'MANUAL_ONLY' || record.legal.automationPermission === 'manual_only') return 'MANUAL_ONLY';
  // A probe that was refused (403) or failed proves no acquisition path.
  if (record.legal.automationPermission !== 'sanctioned' || !accessSucceeded(record)) return 'UNKNOWN_AUTOMATION';
  switch (record.engineering.platformFamily) {
    case 'socrata_soda': case 'ckan_datastore': case 'arcgis_rest': case 'carto_sql': return 'AUTOMATED_OPEN_DATA';
    case 'documented_api': return 'AUTOMATED_API';
    case 'government_bulk_archive': return 'AUTOMATED_BULK_DOWNLOAD';
    default: return 'AUTOMATED_PUBLIC_HTTP';
  }
}

function automationOf(record: ResearchRecord): AutomationStatus {
  return record.legal.automationPermission;
}

const PROMOTION_CLAIMS = ['cost', 'automation', 'terms', 'coverage'] as const;

/** How far the evidence goes, on the existing VerificationLevel scale. */
export function verificationOf(record: ResearchRecord): VerificationLevel {
  const official = record.evidence.filter((e) => e.kind !== 'secondary');
  if (official.length === 0) return 'UNVERIFIED';
  const claims = new Set(official.map((e) => e.claim));
  const complete = PROMOTION_CLAIMS.every((c) => claims.has(c));
  // VERIFIED, never VERIFIED_LIVE: research probes read metadata, counts and at
  // most a two-row sample. VERIFIED_LIVE means bytes were retrieved and parsed by
  // a connector, which only an ingestion can establish.
  if (complete) return 'VERIFIED';
  return official.some((e) => e.kind === 'official_documentation' || e.kind === 'api_metadata' || e.kind === 'official_terms')
    ? 'OFFICIAL_DOCUMENTATION'
    : 'OFFICIAL_PAGE';
}

/** True when the access test ran and the publisher answered 200. */
export function accessSucceeded(record: ResearchRecord): boolean {
  return record.accessTest.performed && record.accessTest.httpStatus === 200;
}

/**
 * The counties a record is evidenced to serve. Explicit FIPS when the record
 * lists them. A record whose own evidence says coverage is partial
 * (`coverageComplete: false` — 44 of 64 Colorado counties, 37 of 39 Rhode
 * Island towns, North Dakota less three counties) without naming the counties
 * is scoped to NO county: it is not scored against counties it may not serve.
 * The fallback is conservative: only a record whose evidence establishes full
 * coverage (`coverageComplete: true`) takes its states' counties; a record that
 * is silent is treated as partial.
 */
export function researchScopeOf(record: ResearchRecord): SourceCandidate['scope'] | null {
  const fips = record.jurisdiction.countyFips ?? [];
  if (fips.length > 0) return { kind: 'counties', countyFips: fips };
  if (record.jurisdiction.coverageComplete !== true) return { kind: 'counties', countyFips: [] };
  return null;
}

function scopeOf(record: ResearchRecord): SourceCandidate['scope'] {
  return researchScopeOf(record) ?? { kind: 'all_counties_in_states', stateCodes: record.jurisdiction.states };
}

const PLATFORMS: Readonly<Record<string, string | null>> = {
  socrata_soda: 'socrata_soda', ckan_datastore: 'ckan_datastore', carto_sql: 'carto_sql',
  government_bulk_archive: 'government_bulk_archive', arcgis_rest: 'arcgis_feature_service', documented_api: null, none: null,
};

/**
 * The candidate a research record proves. When it verifies a DF-0Q lead, the
 * lead's candidateId is kept, so the queue's ids survive verification.
 */
export function candidateFromResearch(record: ResearchRecord, lead?: SourceCandidate): SourceCandidate {
  const cadence = CADENCES.has(record.content.cadence) ? (record.content.cadence as RefreshFrequency) : null;
  const depth = /^\d{4}/.test(record.content.historicalDepth) ? record.content.historicalDepth.slice(0, 4) : null;
  const firstUrl = record.evidence.find((e) => e.kind !== 'secondary')?.url ?? lead?.officialUrl ?? '';
  return {
    candidateId: lead?.candidateId ?? record.leadCandidateId ?? candidateId(record.authority, record.sourceName),
    authority: record.authority,
    sourceName: record.sourceName,
    // Evidence beats the DF-0Q hypothesis: an explicit or partial research scope
    // overrides the lead's; otherwise the lead keeps the scope it was written with.
    scope: researchScopeOf(record) ?? lead?.scope ?? scopeOf(record),
    capabilities: record.capabilities,
    officialUrl: firstUrl,
    accessHypothesis: record.engineering.platformFamily === 'government_bulk_archive' ? 'bulk_download'
      : record.access.mechanism === 'search_ui' || record.access.mechanism === 'request_form' ? 'manual_import' : 'api',
    costHypothesis: costOf(record),
    automationHypothesis: automationOf(record),
    licenseHypothesis: 'unknown',
    bulkAvailable: record.access.bulk,
    apiAvailable: record.access.endpoint !== null && record.access.mechanism !== 'search_ui',
    openDataPortal: ['socrata_soda', 'ckan_datastore', 'arcgis_rest', 'carto_sql'].includes(record.engineering.platformFamily),
    historicalDepth: depth,
    cadence,
    platformId: PLATFORMS[record.engineering.platformFamily] ?? null,
    acquisitionHypothesis: acquisitionOf(record),
    transactionSemantics: record.transactionSemantics,
    verification: verificationOf(record),
    lastResearchedAt: latestRetrieval(record),
    evidence: record.evidence,
    notes: `DF-0Q.1 research (${record.verdict}): ${record.verdictRationale}`,
  };
}

function latestRetrieval(record: ResearchRecord): string {
  return record.evidence.map((e) => e.retrievedAt).sort().at(-1) ?? 'unknown';
}

// ---------------------------------------------------------------------------
// Consistency: a disposition must be what the evidence proves
// ---------------------------------------------------------------------------

export type ConsistencyFinding = { readonly key: string; readonly problem: string };

/**
 * Every way a record's label could outrun its evidence. Empty means every
 * disposition is supported; the test suite requires it empty.
 */
export function dispositionConsistency(records: readonly ResearchRecord[]): readonly ConsistencyFinding[] {
  const out: ConsistencyFinding[] = [];
  const seen = new Set<string>();
  for (const r of records) {
    if (seen.has(r.key)) out.push({ key: r.key, problem: 'duplicate research key' });
    seen.add(r.key);
    if (!RESEARCH_DISPOSITIONS.includes(r.verdict)) out.push({ key: r.key, problem: `unknown verdict ${r.verdict}` });
    for (const e of r.evidence) {
      if (!/^https?:\/\//.test(e.url)) out.push({ key: r.key, problem: `evidence url is not a URL: ${e.url}` });
      if (!/^\d{4}-\d{2}-\d{2}$/.test(e.retrievedAt)) out.push({ key: r.key, problem: `evidence without a retrieval date: ${e.url}` });
      if (e.quote.trim().length === 0) out.push({ key: r.key, problem: `evidence without a quote: ${e.url}` });
    }
    const candidate = candidateFromResearch(r);
    if (r.verdict === 'VERIFIED_AUTOMATED') {
      const promotion = checkPromotion(candidate);
      if (!promotion.ready) out.push({ key: r.key, problem: `VERIFIED_AUTOMATED but not promotable: ${promotion.missing.join('; ')}` });
      if (r.legal.automationPermission !== 'sanctioned') out.push({ key: r.key, problem: 'VERIFIED_AUTOMATED without sanctioned automation' });
      if (!accessSucceeded(r)) out.push({ key: r.key, problem: 'VERIFIED_AUTOMATED without a successful access test' });
      if (!costOf(r).startsWith('FREE')) out.push({ key: r.key, problem: `VERIFIED_AUTOMATED but cost is ${costOf(r)}` });
    }
    if (r.verdict === 'PAID_OPTIONAL' && !r.legal.sourceDataFee.toLowerCase().startsWith('paid')) {
      out.push({ key: r.key, problem: 'PAID_OPTIONAL without a recorded fee' });
    }
    if (r.verdict === 'PROHIBITED_AUTOMATION' && r.legal.automationPermission !== 'prohibited') {
      out.push({ key: r.key, problem: 'PROHIBITED_AUTOMATION without a prohibiting term' });
    }
  }
  return out;
}

export function dispositionCounts(records: readonly ResearchRecord[]): Readonly<Record<ResearchDisposition, number>> {
  const counts = Object.fromEntries(RESEARCH_DISPOSITIONS.map((d) => [d, 0])) as Record<ResearchDisposition, number>;
  for (const r of records) counts[r.verdict] += 1;
  return counts;
}

// ---------------------------------------------------------------------------
// The evidence-backed queue
// ---------------------------------------------------------------------------

export type AppliedResearch = {
  /** Every lead, with its research folded in where a record verifies it; then every new candidate. */
  readonly candidates: readonly SourceCandidate[];
  /** Leads no research record addressed: still the DF-0Q hypothesis, unchanged. */
  readonly unresearchedLeads: readonly string[];
  /** Records that name a lead id no lead carries. Must be empty. */
  readonly orphanedRecords: readonly string[];
};

/**
 * Folds research onto the DF-0Q leads. A lead keeps its candidateId and scope;
 * a record that verifies no lead becomes a new candidate with its own id. Two
 * records may not claim the same lead.
 */
export function applyResearch(leads: readonly SourceCandidate[], records: readonly ResearchRecord[]): AppliedResearch {
  const byLead = new Map<string, ResearchRecord>();
  const orphaned: string[] = [];
  const leadIds = new Set(leads.map((l) => l.candidateId));
  for (const r of records) {
    if (r.leadCandidateId === undefined || r.leadCandidateId === null) continue;
    if (!leadIds.has(r.leadCandidateId)) orphaned.push(r.key);
    else if (byLead.has(r.leadCandidateId)) throw new Error(`two research records claim lead ${r.leadCandidateId}: ${byLead.get(r.leadCandidateId)?.key}, ${r.key}`);
    else byLead.set(r.leadCandidateId, r);
  }
  const candidates: SourceCandidate[] = leads.map((l) => {
    const r = byLead.get(l.candidateId);
    return r === undefined ? l : candidateFromResearch(r, l);
  });
  for (const r of records) {
    if (r.leadCandidateId === undefined || r.leadCandidateId === null) candidates.push(candidateFromResearch(r));
  }
  return {
    candidates,
    unresearchedLeads: leads.filter((l) => !byLead.has(l.candidateId)).map((l) => l.candidateId),
    orphanedRecords: orphaned,
  };
}

/**
 * Transaction leads the research left with no transaction capability it could
 * support (e.g. Maricopa's recorder: no documented API, so no capability is
 * evidenced). The ranking only scores candidates that claim a transaction
 * capability, so without this they would vanish from the report. They are
 * listed with their research disposition instead — never by restoring a
 * capability the evidence does not support.
 */
export type DroppedTransactionLead = {
  readonly candidateId: string;
  readonly sourceName: string;
  readonly originalCapabilities: readonly string[];
  readonly researchKey: string | null;
  readonly disposition: ResearchDisposition | 'UNRESEARCHED';
  readonly reason: string;
};

export function droppedTransactionLeads(
  originalLeads: readonly SourceCandidate[],
  applied: AppliedResearch,
  records: readonly ResearchRecord[],
  isTransactionCapability: (cap: string) => boolean,
): readonly DroppedTransactionLead[] {
  const byLead = new Map(records.filter((r) => r.leadCandidateId).map((r) => [r.leadCandidateId as string, r]));
  const appliedById = new Map(applied.candidates.map((c) => [c.candidateId, c]));
  const out: DroppedTransactionLead[] = [];
  for (const lead of originalLeads) {
    if (!lead.capabilities.some(isTransactionCapability)) continue;
    const now = appliedById.get(lead.candidateId);
    if (now !== undefined && now.capabilities.some(isTransactionCapability)) continue;
    const r = byLead.get(lead.candidateId) ?? null;
    out.push({
      candidateId: lead.candidateId,
      sourceName: lead.sourceName,
      originalCapabilities: lead.capabilities.filter(isTransactionCapability),
      researchKey: r?.key ?? null,
      disposition: r?.verdict ?? 'UNRESEARCHED',
      reason: r?.verdictRationale ?? 'no research record',
    });
  }
  return out.sort((a, b) => (a.candidateId < b.candidateId ? -1 : a.candidateId > b.candidateId ? 1 : 0));
}
