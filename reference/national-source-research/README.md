# National source research (DF-0Q.1)

Evidence from the DF-0Q.1 live official-source research, retrieved 2026-12-08.
Read by `src/discovery/research-evidence.ts` and held to its evidence by
`tests/national-source-research.test.ts`. Narrative:
`docs/NATIONAL-ACQUISITION-ROADMAP.md`, `docs/RECORDED-INSTRUMENT-ACQUISITION.md`.

**Nothing here is a registered source.** A research record is folded onto the
existing `SourceCandidate` model and scored by the existing `transactionPriority`
/ `checkPromotion`; becoming a source is a separate, reviewed change.

| File | Contents |
|---|---|
| `candidates.json` | 138 research records (schema below) |
| `jurisdiction-matrix.json` | 51 rows (50 states + DC) × 8 categories, each cell with status, URL, note and `candidateKeys` |
| `platform-findings.json` | what each research pass learned about shared platforms |
| `further-research.json` | the 26 PARTIAL jurisdictions that require further research, with their not-researched categories and why (initial reconnaissance is complete for all 51; 25 are COMPLETE) |
| `sentry-adjudications.json` | every rejection, downgrade, semantic correction, merge and derived evidence entry the review applied, with reasons |

## Record schema (`candidates.json`)

- `key`: stable kebab-case id. `leadCandidateId`: the DF-0Q lead it verifies,
  so lead ids survive.
- `authority`, `sourceName`, and `jurisdiction`: `states`, optional `countyFips`,
  and a `description`.
- `capabilities` and `transactionSemantics`: must pass `semanticOverclaims`.
- `evidence[]`: each entry has `claim`, `url`, a verbatim `quote`,
  `retrievedAt`, and `kind`. The kinds are `official_authority`,
  `official_terms`, `official_documentation`, `api_metadata` and `secondary`.
  The review adds a `derivation` field to any entry it derived.
- `access`: `mechanism`, `endpoint`, `authentication`, `session`, `captcha`,
  `pagination`, `rateLimit` and `bulk`.
- `legal`: `sourceDataFee`, `automationPermission`, `redistribution`,
  `commercialUse` and `ambiguities`. `automationPermission` is one of
  `sanctioned`, `manual_only`, `prohibited` or `unknown`.
- `content`: `fields`, `recordSemantics`, `propertyIdentifier`,
  `documentIdentifier`, `historicalDepth`, `coverage`, `cadence` and
  `publicationLag`.
- `engineering`: `format`, `expectedScale`, `platformFamily`,
  `parserComplexity`, `identityLinkage` and `releaseFingerprint`.
- `accessTest`: `performed`, `requests`, `httpStatus`, `result` and
  `retrievedAt`. See "Access probes" below for what the probes did and returned.
- `verdict` is one of `VERIFIED_AUTOMATED`, `VERIFICATION_PENDING`,
  `MANUAL_ONLY`, `PAID_OPTIONAL`, `PROHIBITED_AUTOMATION` or `UNKNOWN`. It
  comes with `verdictRationale`, `effort`, `productionCoreRecommendation` and
  `assumptions`.

`VERIFIED_AUTOMATED` requires that the candidate pass `checkPromotion`. That
means official evidence for cost, automation, terms and coverage, plus
sanctioned automation, a free cost and a 200 access test (`dispositionConsistency`).

## Access probes: what was asked, what came back, what was kept

The intended limit was a few small requests per source: metadata
(`/api/views/<id>.json`, ArcGIS `?f=json`, CKAN `package_show`), counts
(`returnCountOnly`, `$select=count(*)`, `datastore_search?limit=0`), HTTP `HEAD`,
and at most a two-row sample (`$limit=2`) to confirm field names. What actually
happened, including the exceptions:

- **Row samples.** A few probes returned up to two data rows (for example the
  NYC ACRIS Master `$limit=2`). Only field NAMES were recorded; no row value
  was copied into these files.
- **Washoe County (NV).** The server ignored an HTTP range request and sent the
  whole ~75 MB file. It was discarded unread; nothing from it is retained
  (recorded on `nv-washoe-assessor-gsa-quickinfo`).
- **Alaska DNR Recorder.** One request reached the search path before its
  robots.txt (which disallows it) was read; recorded on
  `ak-dnr-recorders-office`.
- No login, CAPTCHA, session-bound application or bulk ingestion was used.

A research probe never parses a record into canonical form, so no record here
reaches `VERIFIED_LIVE`: complete official evidence gives `VERIFIED` at most.

## Matrix statuses

| Status | Meaning |
|---|---|
| The verdicts above | Taken from the cell's records (`candidateKeys`) |
| `NONE_FOUND_IN_SEARCH` | **No eligible source was found in this search. It does not mean none exists.** |
| `NOT_RESEARCHED` | The category was not searched in this phase |
| `INTEGRATED` | The registry's active automated core, and nothing else. A test checks that |

No personal data: field names only, never sample values. Agency contact email
addresses were replaced with `[contact address omitted]`. These files hold no
bulk data.
