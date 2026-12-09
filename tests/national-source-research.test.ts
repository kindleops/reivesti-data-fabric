/**
 * DF-0Q.1: the live source research, held to what its evidence proves.
 *
 * The research lives as data in `reference/national-source-research/`. These
 * tests are the reason a label there cannot outrun its evidence, a lead id
 * cannot be lost, an unverified source cannot reach the registry, and the
 * active coverage cannot move because research was recorded.
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { assertUniqueCandidates, checkPromotion } from '../src/discovery/candidates.ts';
import { SOURCE_CANDIDATES } from '../src/discovery/catalogue.ts';
import { NATIONAL_TRANSACTION_CANDIDATES } from '../src/discovery/national-catalogue.ts';
import {
  MATRIX_CATEGORIES, RESEARCH_DIR, RESEARCH_DISPOSITIONS, applyResearch, candidateFromResearch,
  dispositionConsistency, loadJurisdictionMatrix, loadResearchRecords, researchScopeOf, type ResearchRecord,
} from '../src/discovery/research-evidence.ts';
import { rankTransactionCandidates, transactionPriority } from '../src/discovery/transaction-priority.ts';
import { TRANSACTION_SEMANTIC_CLASSES, semanticOverclaims } from '../src/discovery/transaction-semantics.ts';
import { DASHBOARD_CAPABILITIES, automatedCoreJurisdictions, lifecycleOf, mappingClaims, type DashboardCapability } from '../src/registry/lifecycle.ts';
import { defaultRegistry } from '../src/registry/sources.ts';

const registry = defaultRegistry();
const records = loadResearchRecords();
const matrix = loadJurisdictionMatrix();
const leads = [...NATIONAL_TRANSACTION_CANDIDATES, ...SOURCE_CANDIDATES];
const applied = applyResearch(leads, records);

const CAPABILITIES = new Set([
  'parcel', 'assessor', 'tax', 'ownership', 'transfer', 'sale_observation', 'sale_economics', 'deed', 'mortgage',
  'mortgage_release', 'foreclosure_notice', 'tax_delinquency', 'tax_sale', 'lien',
]);
const STATES = new Set([
  'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'DC', 'FL', 'GA', 'HI', 'ID', 'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME',
  'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ', 'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI',
  'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY',
]);

test('research: every record has the full evidence schema', () => {
  assert.ok(records.length > 0);
  for (const r of records) {
    assert.match(r.key, /^[a-z0-9]+(-[a-z0-9]+)*$/, r.key);
    assert.ok(RESEARCH_DISPOSITIONS.includes(r.verdict), `${r.key}: ${r.verdict}`);
    assert.ok(r.authority.length > 0 && r.sourceName.length > 0, r.key);
    assert.ok(r.jurisdiction.states.length > 0, r.key);
    for (const s of r.jurisdiction.states) assert.ok(STATES.has(s), `${r.key}: state ${s}`);
    for (const f of r.jurisdiction.countyFips ?? []) assert.match(f, /^\d{5}$/, `${r.key}: fips ${f}`);
    for (const c of r.capabilities) assert.ok(CAPABILITIES.has(c), `${r.key}: capability ${c}`);
    for (const k of r.transactionSemantics) assert.ok(TRANSACTION_SEMANTIC_CLASSES.includes(k), `${r.key}: class ${k}`);
    assert.ok(['sanctioned', 'manual_only', 'prohibited', 'unknown'].includes(r.legal.automationPermission), r.key);
    assert.ok(r.evidence.length > 0, `${r.key}: no evidence`);
    assert.equal(typeof r.accessTest.performed, 'boolean', r.key);
    assert.ok(r.verdictRationale.length > 0, r.key);
  }
});

test('research: a record without a county list declares whether it covers its states in full; silence is partial', () => {
  const PARTIAL_WORDING = /\bexcept\b|\bexclud|\bparticipating\b|\bmost (\w+ )?counties\b|\bnot all\b|\b\d+\+? of \d+\b|\blacks\b|\bcounties with\b|\bcommunities with\b/i;
  for (const r of records) {
    if ((r.jurisdiction.countyFips ?? []).length > 0) continue;
    assert.equal(typeof r.jurisdiction.coverageComplete, 'boolean', `${r.key}: coverageComplete must be stated`);
    if (PARTIAL_WORDING.test(r.jurisdiction.description ?? '')) assert.equal(r.jurisdiction.coverageComplete, false, `${r.key}: its own description is partial`);
  }
  // CodeRabbit on PR #8: North Dakota's recorder network omits three counties.
  const nd = records.find((r) => r.key === 'nd-ndrin-recorders');
  assert.ok(nd);
  assert.deepEqual(researchScopeOf(nd), { kind: 'counties', countyFips: [] });
  // The fallback itself is conservative: a silent record takes no county.
  const silent = { ...nd, jurisdiction: { states: ['ND'], countyFips: [] } };
  assert.deepEqual(researchScopeOf(silent), { kind: 'counties', countyFips: [] });
  assert.equal(researchScopeOf({ ...nd, jurisdiction: { states: ['ND'], countyFips: [], coverageComplete: true } }), null);
});

test('research: no disposition outruns its evidence', () => {
  assert.deepEqual(dispositionConsistency(records), []);
});

test('research: no duplicate keys, and candidate ids stay unique across the whole catalogue', () => {
  assert.equal(new Set(records.map((r) => r.key)).size, records.length);
  assert.doesNotThrow(() => assertUniqueCandidates(applied.candidates));
});

test('research: every DF-0Q lead id survives verification', () => {
  assert.deepEqual(applied.orphanedRecords, [], 'a record names a lead that does not exist');
  const ids = new Set(applied.candidates.map((c) => c.candidateId));
  for (const l of leads) assert.ok(ids.has(l.candidateId), `lost lead ${l.candidateId}`);
  for (const r of records.filter((x) => x.leadCandidateId)) {
    const c = applied.candidates.find((x) => x.candidateId === r.leadCandidateId);
    assert.ok(c !== undefined && c.evidence === r.evidence, `${r.key} not folded onto its lead`);
  }
});

test('research: no record claims more than its record semantics can carry', () => {
  for (const r of records) assert.deepEqual(semanticOverclaims(r.capabilities, r.transactionSemantics), [], r.key);
});

test('gates: only VERIFIED_AUTOMATED research is promotable; manual, paid and prohibited are excluded', () => {
  for (const r of records) {
    const c = candidateFromResearch(r);
    const promotable = checkPromotion(c).ready && c.acquisitionHypothesis !== undefined
      && c.acquisitionHypothesis.startsWith('AUTOMATED') && c.automationHypothesis === 'sanctioned' && c.costHypothesis.startsWith('FREE');
    if (promotable) assert.equal(r.verdict, 'VERIFIED_AUTOMATED', `${r.key} is promotable but labelled ${r.verdict}`);
    if (r.verdict === 'VERIFIED_AUTOMATED') assert.ok(promotable, `${r.key}: labelled VERIFIED_AUTOMATED but not promotable`);
    const tx = transactionPriority(c, registry);
    if (tx.transactionCapabilities.length > 0 || tx.eligibility === 'EXCLUDED') {
      if (tx.eligibility === 'PROMOTABLE') assert.equal(r.verdict, 'VERIFIED_AUTOMATED', r.key);
      if (['MANUAL_ONLY', 'PAID_OPTIONAL', 'PROHIBITED_AUTOMATION'].includes(r.verdict)) {
        assert.equal(tx.eligibility, 'EXCLUDED', `${r.key} (${r.verdict}) reached ${tx.eligibility}`);
        assert.equal(tx.score, 0, r.key);
      }
    }
    if (r.verdict === 'PAID_OPTIONAL') assert.ok(c.costHypothesis.startsWith('PAID'), r.key);
    if (r.verdict === 'UNKNOWN' || r.verdict === 'VERIFICATION_PENDING') assert.notEqual(tx.eligibility, 'PROMOTABLE', r.key);
  }
});

test('ranking: the evidence-backed queue is deterministic and order-independent', () => {
  const a = rankTransactionCandidates(applied.candidates, registry);
  const b = rankTransactionCandidates([...applied.candidates].reverse(), registry);
  assert.deepEqual(a.map((x) => x.candidateId), b.map((x) => x.candidateId));
  assert.deepEqual(a, rankTransactionCandidates(applied.candidates, registry));
  for (const x of a) if (x.eligibility === 'EXCLUDED') assert.equal(x.score, 0, x.candidateId);
});

test('registry: research reaches no registered source and moves no active total', () => {
  const sourceIds = new Set(registry.sources.map((s) => s.sourceId));
  for (const c of applied.candidates) assert.ok(!sourceIds.has(c.candidateId), c.candidateId);
  for (const r of records) assert.ok(!sourceIds.has(r.key), r.key);
  assert.equal(automatedCoreJurisdictions(registry, 'PARCEL'), 59 + 72 + 62 + 67, 'active parcel coverage unchanged');
  for (const cap of DASHBOARD_CAPABILITIES) {
    assert.ok(automatedCoreJurisdictions(registry, cap) <= 260, cap);
  }
});

test('matrix: 50 states and DC, each once, every category dispositioned', () => {
  assert.equal(matrix.length, 51);
  assert.deepEqual(new Set(matrix.map((r) => r.state)), STATES);
  const keys = new Set(records.map((r) => r.key));
  const integrated = new Set(['MN', 'WI', 'NY', 'FL']);
  for (const row of matrix) {
    for (const cat of MATRIX_CATEGORIES) {
      const cell = row.categories[cat];
      assert.ok(cell !== undefined, `${row.state}.${cat} missing`);
      assert.ok([...RESEARCH_DISPOSITIONS, 'NONE_FOUND_IN_SEARCH', 'NOT_RESEARCHED', 'INTEGRATED'].includes(cell.status),
        `${row.state}.${cat}: ${cell.status}`);
      if (RESEARCH_DISPOSITIONS.includes(cell.status as ResearchRecord['verdict'])) {
        assert.ok(cell.url !== null && /^https?:\/\//.test(cell.url), `${row.state}.${cat}: a disposition needs its url`);
      }
      if (cell.status === 'INTEGRATED') assert.ok(integrated.has(row.state), `${row.state}.${cat}: INTEGRATED outside the active states`);
      if (row.completeness === 'COMPLETE') assert.notEqual(cell.status, 'NOT_RESEARCHED', `${row.state}.${cat}`);
    }
    if (row.strongestCandidateKey !== null) assert.ok(keys.has(row.strongestCandidateKey), `${row.state}: ${row.strongestCandidateKey}`);
    assert.match(row.notes, /NONE_FOUND_IN_SEARCH/, `${row.state}: the none-found caveat must travel with the row`);
  }
});

test('matrix: INTEGRATED is exactly the registry\'s active coverage, never research', () => {
  const DASH: Partial<Record<string, DashboardCapability>> = { parcel: 'PARCEL', assessment: 'ASSESSOR', sales: 'SALE_OBSERVATION' };
  const active = new Set<string>();
  for (const m of registry.mappings) {
    if (lifecycleOf(registry.source(m.sourceId), m).lifecycle !== 'ACTIVE_AUTOMATED_CORE') continue;
    for (const [cat, cap] of Object.entries(DASH)) {
      if (cap === undefined || !mappingClaims(m, cap)) continue;
      for (const j of registry.expand(m)) if (j.jurisdictionType === 'county') active.add(`${j.stateCode}.${cat}`);
    }
  }
  // Which sources: every INTEGRATED cell names its registry sources, and each
  // has active automated-core coverage of that cell's capability in that state.
  const activeBySource = new Set<string>();
  for (const m of registry.mappings) {
    if (lifecycleOf(registry.source(m.sourceId), m).lifecycle !== 'ACTIVE_AUTOMATED_CORE') continue;
    for (const [cat, cap] of Object.entries(DASH)) {
      if (cap === undefined || !mappingClaims(m, cap)) continue;
      for (const j of registry.expand(m)) if (j.jurisdictionType === 'county') activeBySource.add(`${m.sourceId}|${j.stateCode}.${cat}`);
    }
  }
  for (const row of matrix) {
    for (const cat of MATRIX_CATEGORIES) {
      const cell = row.categories[cat] as typeof row.categories[typeof cat] & { registrySourceIds?: string[] };
      const integrated = cell.status === 'INTEGRATED';
      assert.equal(integrated, active.has(`${row.state}.${cat}`), `${row.state}.${cat}`);
      if (!integrated) continue;
      assert.ok((cell.registrySourceIds ?? []).length > 0, `${row.state}.${cat} names no registry source`);
      for (const id of cell.registrySourceIds ?? []) assert.ok(activeBySource.has(`${id}|${row.state}.${cat}`), `${row.state}.${cat}: ${id} is not active coverage here`);
    }
  }
});

test('matrix: initial reconnaissance covers all 51; the further-research register is exactly the PARTIAL rows', () => {
  const register = JSON.parse(readFileSync(join(RESEARCH_DIR, 'further-research.json'), 'utf8')) as {
    jurisdictions: { state: string; notResearchedCategories: string[]; reason: string }[];
  };
  const partial = matrix.filter((r) => r.completeness !== 'COMPLETE');
  assert.deepEqual(register.jurisdictions.map((j) => j.state).sort(), partial.map((r) => r.state).sort());
  assert.equal(matrix.filter((r) => r.completeness === 'COMPLETE').length + partial.length, 51);
  for (const j of register.jurisdictions) {
    const row = partial.find((r) => r.state === j.state);
    assert.ok(row !== undefined && j.reason.length > 0, j.state);
    const open = MATRIX_CATEGORIES.filter((c) => row.categories[c].status === 'NOT_RESEARCHED');
    assert.deepEqual([...j.notResearchedCategories].sort(), [...open].sort(), j.state);
  }
  // A COMPLETE row has no open category; NOT_RESEARCHED appears only on PARTIAL rows.
  for (const row of matrix.filter((r) => r.completeness === 'COMPLETE')) {
    for (const c of MATRIX_CATEGORIES) assert.notEqual(row.categories[c].status, 'NOT_RESEARCHED', `${row.state}.${c}`);
  }
});

test('reference: research files are small, and carry no personal contact data or local paths', () => {
  for (const name of readdirSync(RESEARCH_DIR)) {
    const path = join(RESEARCH_DIR, name);
    assert.ok(statSync(path).size < 2_000_000, `${name} is too large for source control`);
    const text = readFileSync(path, 'utf8');
    assert.doesNotMatch(text, /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.(com|gov|org|net|us)\b/, `${name}: an email address`);
    assert.doesNotMatch(text, /\(\d{3}\)\s?\d{3}-\d{4}|\b\d{3}-\d{3}-\d{4}\b/, `${name}: a phone number`);
    assert.doesNotMatch(text, /\/Users\/|\/home\/user\b|~\/Desktop|~\/Downloads/, `${name}: a local path`);
  }
});
