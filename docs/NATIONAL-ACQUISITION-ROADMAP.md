# National acquisition roadmap (DF-0Q.1)

**Status: research complete. DF-0R (NYC ACRIS) delivered and certified — see
[NYC-ACRIS.md](NYC-ACRIS.md) §12; its measured numbers supersede the estimates
in §6. Next: DF-0S, Illinois PTAX-203 (§7).** Retrieval date for
every claim: **2026-12-08**. Machine-readable evidence:
`reference/national-source-research/`. Run `df sources research` and
`df sources transactions` to regenerate every count below from that data.

Nothing here activated a source, ingested a row, changed the registry or moved a
coverage total: the 260 automated-core parcel jurisdictions (MN 59, WI 72, NY 62,
FL 67) and the 22,754,931 separately certified identities are unchanged, and
`tests/national-source-research.test.ts` holds that.

---

## 1. How this was done, and what it can and cannot claim

| | |
|---|---|
| Execution | Anthropic cloud container (Linux), not the owner's Mac. Repository cloned fresh; work on branch `feat/df-0q1-verified-source-intelligence`, built on PR #7 (merged as `af255a2`). |
| Internet | Live HTTPS from the container (`curl` through the egress proxy), plus a web-fetch tool and web search. Every evidence quote was read off a page or API response fetched **in this session**. |
| Delegation | Seven general-purpose research agents ran in parallel (two deep-verification, five regional), each writing one JSON file against a fixed schema. **The Scout / Forge / Sentry / Atlas hierarchy is not operational in this environment and was not simulated**; the "Sentry" step below is this session reviewing the agents' output itself. |
| Access rules held | Metadata, count and two-row sample requests only (Socrata `/api/views/<id>.json`, `$limit=2` samples whose field names alone were recorded, ArcGIS `?f=json` / `returnCountOnly`, CKAN `package_show`, HTTP `HEAD`). No login, no CAPTCHA, no session-bound app, no bulk ingestion, robots.txt respected. **Two recorded lapses**: one agent fetched an Alaska recorder search path before reading the robots.txt that disallows it (one request, recorded on `ak-dnr-recorders-office`); one Washoe County server ignored a range request and sent a ~75 MB file, which was discarded (recorded on `nv-washoe-assessor-gsa-quickinfo`). |
| What "verified" means | A record is `VERIFIED_AUTOMATED` only when it passes the **existing** `checkPromotion` gate: official evidence for cost, automation, terms and coverage, cost not unknown, plus a successful access test with sanctioned automation and free cost (`dispositionConsistency`, which the suite requires empty). A public website is not permission; unknown permission stays unknown. |

### 1.1 The Sentry review (this session, over the agents' output)

The seven files held 146 records, 56 labelled `VERIFIED_AUTOMATED`. After review **21** of the 138 kept records are.
Every change is recorded in `sentry-adjudications.json`, with the reason:

- **3 rejected** as not property sources: Connecticut SOTS UCC liens (personal
  property; the publisher says real-property liens are in town land records),
  Maryland OFR foreclosure *aggregates* (the publisher: "does not constitute
  foreclosure case records"), New York DTF tax warrants (keyed by debtor, not
  parcel; personal data).
- **3 downgraded on legal grounds**: Philadelphia RTT and OPA (phila.gov terms:
  "Commercial use is prohibited without the prior written permission of the
  City"; the City licence "reserves all rights in the database"), Dallas County
  TRW (no licence or fee statement; owner names).
- **28 downgraded because the evidence did not cover cost, automation, terms
  and coverage.** Before downgrading, three narrow, labelled derivations were
  applied (each derived entry carries a `derivation` field): *cost* from an
  official "free" quote or from an unauthenticated, session-less retrieval of a
  free-stated source; *automation* from an open-licence quote on data the
  publisher serves through a public machine interface; *coverage* from an
  official quote naming the jurisdiction. What still fell short was downgraded.
- **14 semantic corrections** where a record claimed more than its record type
  can carry (`semanticOverclaims`), e.g. ACRIS loses `transfer` and
  `sale_economics` (a recorder index states documents; `document_amt` is stated
  consideration), roll echoes lose `sale_economics`, delinquency lists declare
  `TAX_SALE_EVENT`.
- **1 added** from this session's own requests: Allegheny County delinquent
  real-estate taxes (WPRDC, CC0).
- **Independent re-checks** of load-bearing claims: NYC Open Data terms
  (re-fetched: "There are no restrictions on the use of Open Data."), ACRIS
  Master metadata (rowsUpdatedAt 2026-11-10, attribution DOF), Illinois PTAX-203
  metadata (Public Domain, rowsUpdatedAt 2026-12-06; buyer/seller name columns
  present), Cook County and NYC sales metadata (licence null), WPRDC licences
  (CC0).

Not independently re-checked by this session: the other ~110 records' quotes
(they rest on one agent's fetch each), and every `NONE_FOUND_IN_SEARCH` cell.

---

## 2. Reconciled counts

| | DF-0Q (PR #7) | DF-0Q.1 |
|---|---|---|
| National leads | 27, all `UNVERIFIED`, no evidence | 27 — **every one addressed by a research record; ids preserved** (`leadCandidateId`) |
| Transaction queue | 29 = 27 leads + Dallas notices + WI RETR | 29 lead ids, all researched; the queue (`df sources transactions`) now ranks **lead ids with evidence folded in** plus the new research candidates |
| Platform families | 8 | 8 (reuse verified for 3, see §5) |
| Research records | — | **138** (146 written by the agents, less 5 dropped pointers or duplicates, 1 duplicate merged, 3 rejected; plus 1 added by the review) |

Dispositions of the 138 records:

| VERIFIED_AUTOMATED | VERIFICATION_PENDING | MANUAL_ONLY | PAID_OPTIONAL | PROHIBITED_AUTOMATION | UNKNOWN |
|---:|---:|---:|---:|---:|---:|
| 21 | 62 | 26 | 14 | 10 | 5 |

No record entered the source registry. A verified candidate is a candidate;
becoming a source is a separate, reviewed change.

---

## 3. Top 15, independently re-ranked

The deep-verification set (24 sources: the DF-0Q recorded-instrument and sale
shortlists plus four found on the way), scored by the **existing**
`transactionPriority` with the research folded in. Eligibility is a hard gate:
promotable first, then the queue, then exclusions (score 0). Rows 16–24 are the
excluded ones, shown so nothing is silently dropped.

| # | Research key | Verdict | Eligibility | Score | Transaction capabilities | County-equivalents | Candidate id |
|---|---|---|---|---:|---|---:|---|
| 1 | `il-idor-mydec-ptax-203` | VERIFIED_AUTOMATED | PROMOTABLE | 75.07 | transfer, sale_economics | 102 | `candidate_95430aeeb48fdf7eb1e07ad1eeb1d052` |
| 2 | `pa-allegheny-tax-liens-wprdc` | VERIFIED_AUTOMATED | PROMOTABLE | 72.8 | lien, tax_delinquency | 1 | `candidate_d906d7e51cd46d45b83c6ad9982e6c9a` |
| 3 | `nyc-acris-real-property` | VERIFIED_AUTOMATED | PROMOTABLE | 72.1 | deed, mortgage, mortgage_release, lien | 4 | `candidate_7791269be73e92a13da3afb20540a30d` |
| 4 | `il-cook-county-recorder-historical-2011-2015` | VERIFIED_AUTOMATED | PROMOTABLE | 69.7 | mortgage, deed, foreclosure_notice | 1 | `candidate_54b57dc58aad01e65be9ec84af90a6fc` |
| 5 | `pa-allegheny-property-sale-transactions` | VERIFIED_AUTOMATED | PROMOTABLE | 58.16 | sale_observation, sale_economics | 1 | `candidate_aa84abb45e3ef46aff038b9a312e8364` |
| 6 | `ny-nyc-dof-rolling-annualized-sales` | VERIFIED_AUTOMATED | PROMOTABLE | 56.26 | sale_observation, sale_economics | 5 | `candidate_95d8a5cf21180d30e3b6824acf5799aa` |
| 7 | `ct-opm-real-estate-sales` | VERIFIED_AUTOMATED | PROMOTABLE | 54.39 | sale_observation, sale_economics | 9 | `candidate_49b429014b5e4585370f765f868895d9` |
| 8 | `md-sdat-real-property-assessments-sales` | VERIFIED_AUTOMATED | PROMOTABLE | 48.92 | sale_observation | 24 | `candidate_96792a43fdd23363a12520a6938c52bd` |
| 9 | `in-dlgf-sales-disclosure-stats-indiana` | VERIFICATION_PENDING | VERIFICATION_QUEUE | 77.71 | transfer, sale_economics | 92 | `candidate_1c5c72f4a962be8179b59216c3b64e8b` |
| 10 | `pa-philadelphia-dor-rtt-summary` | VERIFICATION_PENDING | VERIFICATION_QUEUE | 65.3 | transfer, sale_economics, deed, mortgage, mortgage_release | 1 | `candidate_b0ae70cbdbb03be3e9c5f787beeb455e` |
| 11 | `nj-taxation-sr1a-sales-file` | VERIFICATION_PENDING | VERIFICATION_QUEUE | 59.94 | transfer, sale_economics | 21 | `candidate_ff2442732044600397bdaae4f1a99ef4` |
| 12 | `wa-dor-reet-affidavit-data` | UNKNOWN | VERIFICATION_QUEUE | 56.96 | transfer, sale_economics | 39 | `candidate_d2618dcca983a108c48f01b3203fc8d1` |
| 13 | `vt-tax-property-transfer-tax` | UNKNOWN | VERIFICATION_QUEUE | 54.31 | transfer, sale_economics | 14 | `candidate_b076d544523a9fcaef33c29efc56bc49` |
| 14 | `il-cook-assessor-parcel-sales` | VERIFICATION_PENDING | VERIFICATION_QUEUE | 53.9 | sale_observation, sale_economics | 1 | `candidate_5abfdc7c80f84429c87aac95577d992e` |
| 15 | `dc-otr-itspe-public-extract` | VERIFICATION_PENDING | VERIFICATION_QUEUE | 49.8 | sale_observation | 1 | `candidate_3197e1cbe493c215845d79d45cd8c451` |
| 16 | `ak-dnr-recorders-office` | MANUAL_ONLY | EXCLUDED | 0 | — | 30 | `candidate_134e32c6fbff1be5d08ff3f5afcecb0d` |
| 17 | `az-maricopa-recorder-documents` | VERIFICATION_PENDING | EXCLUDED | 0 | — | 1 | `candidate_cc128a953ba64007fc3f82fa6464842e` |
| 18 | `ga-gsccca-statewide-indexes` | PROHIBITED_AUTOMATION | EXCLUDED | 0 | — | 159 | `candidate_f6f4e757d4c1b8177a843bed74801fb4` |
| 19 | `hi-bureau-of-conveyances` | PAID_OPTIONAL | EXCLUDED | 0 | — | 4 | `candidate_b5c41700b4b0db5a527bc61eead7afd6` |
| 20 | `ia-iowa-land-records` | PROHIBITED_AUTOMATION | EXCLUDED | 0 | — | 99 | `candidate_7e279e3e3e1cb31fe345cb772983e4e9` |
| 21 | `mn-dor-ecrv-weekly-sales-extract` | MANUAL_ONLY | EXCLUDED | 0 | transfer, sale_economics | 87 | `candidate_d1b0354e0dd625e4916a21af791f7a6f` |
| 22 | `ny-orpts-salesweb-rp5217` | MANUAL_ONLY | EXCLUDED | 0 | transfer, sale_economics | 57 | `candidate_93f2e8caabfe0d60ec98931b9331b2d6` |
| 23 | `va-sra-circuit-court-land-records` | PAID_OPTIONAL | EXCLUDED | 0 | — | 133 | `candidate_81bb11c20f951f98900643ac3c2166ec` |
| 24 | `wa-king-assessor-rpsale` | MANUAL_ONLY | EXCLUDED | 0 | sale_observation, sale_economics | 1 | `candidate_72734f1386074a7124371b2bb0c69735` |

Reading it: the score is a research order, not a production order. Row 4 is a
recorder extract **frozen since April 2015** — promotable and worthless for
current events. Row 2 is one county. Row 1 is statewide but a transfer
*declaration*, not a recorded instrument.

---

## 4. Best verified source per category

| Category | Best verified source | Why it, and the catch |
|---|---|---|
| Recorded instruments | **NYC ACRIS** (`nyc-acris-real-property`) | Deeds, mortgages, satisfactions, assignments and federal/UCC liens for Bronx, Kings, New York and Queens; Master 17.1M documents, Legals 22.8M, Parties 46.6M, References 8.8M; monthly; NYC Open Data, no use restrictions. Catch: no Staten Island (Richmond County Clerk), no lis pendens, Parties is personal data. |
| Sales / transfers | **Illinois PTAX-203** (`il-idor-mydec-ptax-203`) | Every transfer declaration filed through MyDec since 2013, all 102 counties, weekly, Public Domain, keyed by PIN and recorder document number. Catch: buyer/seller names (restricted plane); Illinois parcels are not integrated, so it names parcels and mints none. |
| Foreclosure / distress | **Allegheny County tax liens** (`pa-allegheny-tax-liens-wprdc`), with Allegheny delinquent taxes | Parcel-keyed tax liens filed and satisfied since 1995, monthly, CC0. Catch: one county; **no verified free automated foreclosure-notice source exists anywhere in this search** — court systems are prohibited or paid (MO, IN, MN, Cook, VA, NE, WI), notices are PDFs or vendor UIs. |
| Property / assessment | **NY ORPTS local assessment rolls** (`ny-orpts-local-assessment-rolls`) | 23.6M rows, every city and town outside NYC, OPEN-NY terms; joins the already-integrated NY parcels by SWIS + print key, adding owner/assessment detail the centroids lack. Runner-up for new states: NC OneMap (5.94M parcels, "free and unrestricted use"). |
| Multi-jurisdiction connector | **Socrata SODA transport** | One verified transport for ACRIS, NYC sales, NY ORPTS rolls, Illinois PTAX-203, CT sales and MD SDAT (six verified or near-verified sources on four domains). Metadata (`/api/views/<id>.json`: rowsUpdatedAt, row count, licence) behaved identically on all of them. |

### Verified free automated counts

| | Count | Which |
|---|---:|---|
| Recorded-instrument sources | **3** (2 current) | NYC ACRIS; Allegheny tax liens; Cook County Recorder 2011–2015 (frozen) |
| Sales sources | **9** | Illinois PTAX-203, NYC rolling sales, CT OPM sales, Allegheny sales, DC CAMA sales, MD SDAT (roll echo), CT CAMA, NC OneMap, Colorado public parcels (the last five are roll or assessor sale fields) |
| Distress sources | **2** current | Allegheny tax liens, Allegheny delinquent taxes (one county) |

### All 21 verified records

| Key | Authority | Capabilities | Scope | Evidence (first official URL) |
|---|---|---|---|---|
| `ar-gis-office-parcel-polygon-camp` | Arkansas GIS Office (AGISO), Arkansas GIS Board - Arkansas Spatial Dat | parcel, assessor, ownership | Counties with published cadastral + CAMA data (~73 counties per AGISO notices; partial within some counties) | https://gis.arkansas.gov/metadata/HTML/asdi.planning_cadastre.PARCEL_POLYGON_CAMP_export.html |
| `ca-la-county-assessor-parcel-roll` | Los Angeles County Office of the Assessor (via LA County eGIS / data.l | assessor, tax | Los Angeles County | https://www.arcgis.com/sharing/rest/content/items/799d631faeae4703949b0061cef7a611/data?f=json |
| `ca-sf-assessor-historical-secured-roll` | City and County of San Francisco, Office of the Assessor-Recorder (Dat | assessor, tax, parcel | San Francisco | https://data.sf.gov/api/views/wv5m-vpq2.json |
| `co-oit-colorado-public-parcels` | Colorado Governor's Office of Information Technology (OIT) GIS Team | parcel, ownership, assessor, sale_observation | 44 of 64 counties that chose 'Public' sharing (distinct countyName query), incl. Denver, El Paso, Arapahoe, Jefferson, Adams, Douglas, Larimer, Boulder, Weld, Mesa, Pueblo | https://gis.colorado.gov/Public/rest/services/Address_and_Parcel/Colorado_Public_Parcels/MapServer?f=json |
| `ct-opm-cama-parcel-layer` | Connecticut Office of Policy and Management (OPM) GIS Office | parcel, assessor, ownership, sale_observation | Statewide, all 169 municipalities (CAMA attribution for all but one) | https://www.arcgis.com/sharing/rest/content/items/82a733423a244c43a9d4bf552954cea9?f=json |
| `ct-opm-real-estate-sales` | Connecticut Office of Policy and Management (OPM) | sale_observation, sale_economics | Statewide Connecticut, all 169 towns (municipalities may skip years after revaluation) | https://data.ct.gov/api/views/5mzw-sjtu.json |
| `dc-otr-cama-property-sales` | DC Office of the Chief Financial Officer, Office of Tax and Revenue (v | parcel, assessor, sale_observation | District of Columbia | https://www.arcgis.com/sharing/rest/content/items/ee35b5aa5ca643679fb37c141c532a92?f=json |
| `il-cook-county-recorder-historical-2011-2015` | Cook County Recorder of Deeds (now merged into Cook County Clerk) | mortgage, deed, foreclosure_notice | Cook County (historical snapshot only) | https://datacatalog.cookcountyil.gov/api/views/4f2q-h3b7.json |
| `il-idor-mydec-ptax-203` | Illinois Department of Revenue (IDOR) | transfer, sale_economics | Statewide Illinois (102 counties observed in line_1_county) | https://tax.illinois.gov/localgovernments/property/mydecdatafiles.html |
| `md-sdat-real-property-assessments-sales` | Maryland State Department of Assessments and Taxation (SDAT) and Maryl | sale_observation | Statewide Maryland (23 counties + Baltimore City); per-county views exist (e.g. w3eb-4mzd, kb22-is2w) | https://opendata.maryland.gov/api/views/ed4q-f8tm.json |
| `nc-onemap-statewide-parcels` | NC Center for Geographic Information and Analysis (CGIA), NC Departmen | parcel, assessor, ownership, sale_observation | All 100 NC counties plus Eastern Band of Cherokee Indians lands | https://services.nconemap.gov/secure/rest/services/NC1Map_Parcels/FeatureServer/1?f=json |
| `nd-gishub-statewide-parcels` | North Dakota GIS Hub / NDIT (State Parcel Program) | parcel, assessor, ownership | North Dakota counties participating (rural focus; update frequency varies by county) | https://www.arcgis.com/sharing/rest/content/items/ac6da1176038457db16e8debe3f1abaf?f=json |
| `ny-nyc-dof-rolling-annualized-sales` | New York City Department of Finance (DOF) | sale_observation, sale_economics | New York City, all five boroughs | https://data.cityofnewyork.us/api/views/usep-8jbt.json |
| `ny-orpts-local-assessment-rolls` | New York State Department of Taxation and Finance, Office of Real Prop | assessor, ownership, tax | All cities and towns outside New York City (996 local governments); villages excluded | https://data.ny.gov/api/views/7vem-aaz7.json |
| `nyc-acris-real-property` | NYC Department of Finance, Office of the City Register | deed, mortgage, mortgage_release, lien | Manhattan, Bronx, Brooklyn, Queens. Staten Island (Richmond, 36085) is NOT covered: those deeds are recorded by the Richmond County Clerk. Master recorded_borough cached stats show values 1-4 only. | https://data.cityofnewyork.us/api/views/bnx9-e6tj.json |
| `pa-allegheny-delinquent-real-estate-taxes` | Allegheny County (Treasurer), published on the Western Pennsylvania Re | tax_delinquency | Allegheny County | https://data.wprdc.org/api/3/action/package_show?id=delinquent-real-estate-taxes |
| `pa-allegheny-property-sale-transactions` | Allegheny County (Dept of Administrative Services, Real Estate Divisio | sale_observation, sale_economics | Allegheny County | https://data.wprdc.org/api/3/action/package_show?id=real-estate-sales |
| `pa-allegheny-tax-liens-wprdc` | Allegheny County (data from Department of Court Records), published vi | lien, tax_delinquency | Allegheny County | https://data.wprdc.org/api/3/action/package_show?id=allegheny-county-tax-liens-filed-and-satisfied |
| `ut-ugrc-lir-parcels` | Utah Geospatial Resource Center (UGRC), State of Utah SGID | parcel, assessor | Statewide feature service of county parcels with LIR tax-roll attributes (counties vary) | https://gis.utah.gov/data/cadastre/parcels |
| `va-vgin-statewide-parcels` | Virginia Geographic Information Network (VGIN), Virginia Department of | parcel | Statewide aggregation of locality submissions (not all localities confirmed) | https://www.arcgis.com/sharing/rest/content/items/29627d7c051a47dc8ce71b4484531ab3?f=json |
| `wv-statewide-surface-tax-parcels` | WV Property Tax Division (State Tax Department) with WV GIS Technical  | parcel, ownership | All 55 counties (surface parcels only, no mineral parcels) | https://mapwv.gov/parcel/template/helpPanel.html |

---

## 5. Platform families: verified reuse vs hypothetical reuse

| Family | Reuse status | Evidence and boundary |
|---|---|---|
| `socrata_soda` | **VERIFIED transport reuse** | `/api/views/<id>.json` and `/resource/<id>.json?$limit` worked unchanged on data.cityofnewyork.us, data.ny.gov, data.illinois.gov, data.ct.gov, opendata.maryland.gov, datacatalog.cookcountyil.gov. Boundary: the licence field is null on NYC and Cook (terms must be read per portal); the national discovery API does not index data.illinois.gov; large ACRIS tables return 503 or time out on aggregate queries, so a connector must page by `:id` and use the export endpoint. (DF-0R: retried with the page outage window, `count(*)` did answer for all five tables and is now the reconciliation witness; the cached count lags.) |
| `arcgis_rest` (FeatureServer/MapServer) | **VERIFIED transport reuse; legal reuse NOT** | Statewide parcel services answered `?f=json` / `returnCountOnly` in ~20 states. But Nevada DCNR, Idaho IDWR and Michigan publish queryable statewide compilations whose terms forbid sharing; licence must be read from the item's `licenseInfo`, and most disclaimers do not grant use. Same platform ≠ same permission. |
| `ckan_datastore` | **VERIFIED transport reuse** (WPRDC, Milwaukee) | `package_show` + `datastore_search`; WPRDC robots.txt welcomes API use and exposes ETL fingerprints (`last_etl_update`). catalog.data.gov's CKAN API returned an error in this session. |
| `carto_sql` | hypothetical | One deployment (Philadelphia), legally unresolved. |
| `government_bulk_archive` | hypothetical | IIS listings (MT, WV, MS) and zips (NJ SR-1A, Dallas TRW) share only HTTP; formats are per publisher. |
| `recorder_vendor_portal` | **verified as a barrier** | GSCCCA, Iowa Land Records and eHawaii carry near-identical anti-robot terms; Landmark, RecordEASE and publicsearch.us are search UIs. No reuse. |
| `court_case_portal` | **verified as a barrier** | Prohibited or paid in every state examined. |
| `auction_vendor_platform` | **verified as a barrier** | RealAuction returns 403 to non-browser clients; listings copy notices held elsewhere. |
| `sharepoint_rest_listing` | not observed | No deployment found in this search. |

---

## 6. DF-0R recommendation — **NYC ACRIS recorded-instrument connector**

**Recommended; delivered in DF-0R.** The table below is the pre-build research
record, kept as written. Measured at certification (NYC-ACRIS.md §12): Parties
is 46,772,868 rows by `count(*)` — the cached 46,614,049 lags — and the full-table
counts that timed out here answered once retried (§2 of NYC-ACRIS.md).

Why ACRIS over the higher-scoring Illinois PTAX-203: the brief's first priority is
deeds and transfers, and second mortgages. ACRIS is the only verified source of
*recorded instruments* (deeds **and** mortgages **and** releases) in the country
in this search, and it lands on parcels that are **already integrated**: its
Legals key (borough, block, lot) is the 10-digit BBL the certified New York
identity already uses inside New York City (`ny-statewide-parcels` identity:
SWIS + SBL, where the SBL is the BBL). Illinois PTAX-203 would add transfers in a
state with no integrated parcels, so every row would name a parcel and mint none.
PTAX-203 is the natural DF-0S on the same transport.

| | |
|---|---|
| Source | NYC Department of Finance, Office of the City Register — ACRIS on NYC Open Data: Real Property Master `bnx9-e6tj`, Legals `8h5j-fqxa`, Parties `636b-3b5g`, References `pwkr-dpni`, Document Control Codes `7isb-wh4c` |
| Capabilities | `deed`, `mortgage`, `mortgage_release`, `lien` (as evidenced document classes). **Not** `transfer`, `sale_economics` or `foreclosure_notice` (no lis pendens code; a deed's amount is stated consideration). |
| Counties | 4: Bronx 36005, Kings 36047, New York 36061, Queens 36081. Richmond (36085) is **not** in ACRIS. |
| Records | Master 17,143,212; Legals 22,833,692; Parties 46,614,049; References 8,766,106; 126 document control codes in 4 classes (from `/api/views` cached counts; full-table counts time out) |
| History / cadence | 1966 to present (sparse earlier rows); monthly refresh (rowsUpdatedAt 2026-11-10), lag ~1–6 weeks |
| Engineering effort | **M**: a Socrata transport (new, reusable), four-table document assembly on `document_id`, control-code → `InstrumentFamily` mapping, BBL → SWIS+SBL linkage |
| Reuse | `RecordedInstrumentRecord`, `InstrumentFamily`, `InstrumentPropertyLink` (`src/canonical/instruments.ts`, from the Hennepin recorder work); NY borough county table (`ny-statewide-parcels/counties.ts`); streaming ingestion, off-heap indexing and external sort; restricted-plane handling for Parties |
| Storage (estimate, not measured) | ~15 GB of CSV across the four tables at ~150–200 bytes a row, ~3–4 GB compressed; content-addressed artifacts, never in Git |
| Compute | streaming; peak memory bounded by the existing off-heap index; well under the FL NAL run (11.09M rows) per table, Parties ~4× it |
| Release identity | our retrieval: `rowsUpdatedAt` + row count per table as the NOOP witness, export bytes hashed (the DF-0Q Socrata pattern); incremental via `modified_date` / `good_through_date` |
| Certification tests | (1) control-code coverage: every `doc_type` seen maps to a family or an explicit OTHER; (2) every Legals BBL in the four boroughs resolves to an integrated NY property id, with the unresolved rate measured and bounded; (3) no Richmond rows; (4) Parties never reaches the public plane; (5) satisfactions link to their mortgage through References where present; (6) replay of one monthly release is a NOOP; (7) DEED/MORTGAGE/MORTGAGE_RELEASE/LIEN coverage rises only for the four counties, and PARCEL stays 260 |
| Risks | 503s and timeouts on the large tables (page by `:id`, export endpoint, backoff); Socrata throttling without an app token (request one through the credential flow, never in Git); condo and air-rights lots (`partial_lot`, `air_rights`) need a linkage rule; NYC Open Data terms carry no explicit automation clause — the FAQ's "no restrictions on the use" is the basis, recorded as such |

---

## 7. Roadmap after DF-0R (order, not commitments)

1. **DF-0S — Illinois PTAX-203** on the same Socrata transport (transfers + declared
   consideration, 102 counties; restricted plane for names; mints no parcels).
2. **NY ORPTS assessment rolls** onto the integrated NY parcels (owner/assessment
   depth for 57 counties).
3. **Licence questions that unlock large sources** (a person asks; Reivesti does not
   pay): Philadelphia (RTT is a full recorder index: deeds, mortgages, releases,
   lis pendens), NJ SR-1A (statewide declarations; no licence statement), Indiana
   SDF (STATS Indiana terms), Cook County Open Data (licence null).
4. **Statewide parcels for new states** where verified: NC, CT, CO, AR, ND, UT, WV, VA.
5. Recorded instruments elsewhere remain county-by-county behind UIs, paywalls or
   anti-robot terms (§7 of `RECORDED-INSTRUMENT-ACQUISITION.md`); there is no
   national shortcut in this search.

---

## 8. The 51-jurisdiction matrix

Legend: **VA** verified automated · VP verification pending · MO manual only · $
paid · PX automation prohibited · ? unknown · — **no eligible source found in this
search (not "none exists")** · NR not researched in this phase · INT already
integrated (registry fact: active automated core).

| State | Parcel | Assess. | Sales | Deed | Mortgage | Lien | Foreclosure | Tax delinq. | Completeness | Strongest candidate |
|---|---|---|---|---|---|---|---|---|---|---|
| AK | VP | VP | — | MO | MO | MO | MO | NR | PARTIAL | `ak-anchorage-property-information` |
| AL | — | — | NR | — | — | NR | NR | VP | PARTIAL | `al-dor-state-inventory-tax-delinquent-transcripts` |
| AR | **VA** | **VA** | — | — | — | NR | NR | MO | PARTIAL | `ar-gis-office-parcel-polygon-camp` |
| AZ | VP | VP | VP | VP | VP | VP | — | $ | COMPLETE | `az-maricopa-assessor-data-downloads` |
| CA | VP | **VA** | — | MO | MO | MO | MO | VP | COMPLETE | `ca-la-county-assessor-parcel-roll` |
| CO | **VA** | **VA** | VP | NR | NR | NR | — | VP | PARTIAL | `co-oit-colorado-public-parcels` |
| CT | **VA** | **VA** | **VA** | — | — | — | — | — | COMPLETE | `ct-opm-cama-parcel-layer` |
| DC | **VA** | **VA** | **VA** | MO | MO | MO | — | VP | COMPLETE | `dc-otr-cama-property-sales` |
| DE | VP | VP | — | — | — | — | — | — | COMPLETE | `de-firstmap-state-parcels` |
| FL | INT | INT | INT | PX | PX | PX | MO | MO | COMPLETE | `fl-realauction-clerk-tax-deed-foreclosure-sales` |
| GA | — | — | — | PX | PX | PX | — | — | COMPLETE | `ga-gsccca-statewide-indexes` |
| HI | VP | VP | — | $ | $ | $ | NR | NR | PARTIAL | `hi-op-statewide-tmk-parcels` |
| IA | — | — | — | PX | PX | PX | MO | NR | PARTIAL | `ia-iowa-land-records` |
| ID | VP | NR | — | NR | NR | NR | NR | NR | PARTIAL | `id-ada-assessor-gis-downloads` |
| IL | VP | VP | **VA** | ? | ? | ? | PX | $ | PARTIAL | `il-cook-assessor-open-data` |
| IN | VP | VP | VP | — | — | — | PX | VP | COMPLETE | `in-igio-parcel-boundaries-2025` |
| KS | — | $ | $ | — | — | — | ? | NR | PARTIAL | `ks-pvd-cama-records-request` |
| KY | — | — | NR | MO | MO | MO | MO | MO | PARTIAL | `ky-county-clerk-certificates-of-delinquency` |
| LA | — | — | NR | $ | $ | — | NR | MO | PARTIAL | `la-lcraa-statewide-clerk-portal` |
| MA | VP | VP | VP | ? | ? | ? | — | — | COMPLETE | `ma-massgis-l3-property-tax-parcels` |
| MD | VP | VP | VP | — | — | — | — | — | COMPLETE | `md-imap-parcel-boundaries` |
| ME | VP | VP | VP | — | — | — | — | — | COMPLETE | `me-geolibrary-parcels-organized-towns` |
| MI | VP | VP | VP | — | — | — | — | — | COMPLETE | `mi-detroit-property-sales` |
| MN | INT | INT | INT | NR | NR | NR | PX | — | PARTIAL | `mn-dor-ecrv-weekly-sales-extract` |
| MO | — | ? | ? | — | — | — | PX | — | PARTIAL | `mo-stlouis-city-assessor-open-data` |
| MS | VP | VP | NR | — | — | NR | NR | ? | PARTIAL | `ms-maris-mdeq-statewide-parcels` |
| MT | VP | VP | — | NR | NR | NR | NR | VP | PARTIAL | `mt-msl-msdi-cadastral-parcels-cama` |
| NC | **VA** | **VA** | **VA** | — | — | $ | MO | — | COMPLETE | `nc-onemap-statewide-parcels` |
| ND | **VA** | **VA** | — | $ | $ | $ | NR | NR | PARTIAL | `nd-gishub-statewide-parcels` |
| NE | VP | VP | VP | NR | NR | NR | $ | NR | PARTIAL | `ne-ocio-statewide-parcels` |
| NH | VP | — | — | — | — | — | — | — | COMPLETE | `nh-dra-parcel-mosaic` |
| NJ | VP | VP | VP | — | — | — | — | — | COMPLETE | `nj-ogis-parcels-modiv-composite` |
| NM | VP | — | — | — | — | — | NR | MO | PARTIAL | `nm-trd-ptd-delinquent-auctions` |
| NV | $ | VP | VP | $ | — | — | — | NR | PARTIAL | `nv-washoe-assessor-gsa-quickinfo` |
| NY | INT | INT | **VA** | **VA** | **VA** | **VA** | — | VP | COMPLETE | `ny-orpts-local-assessment-rolls` |
| OH | VP | VP | VP | — | — | — | ? | VP | COMPLETE | `oh-ogrip-statewide-parcels` |
| OK | — | — | — | MO | MO | MO | MO | MO | COMPLETE | `ok-oklahoma-county-clerk-okcc` |
| OR | VP | VP | VP | — | — | — | — | $ | PARTIAL | `or-metro-rlis-taxlots-public` |
| PA | VP | VP | VP | VP | VP | **VA** | — | **VA** | COMPLETE | `phl-opa-properties-public` |
| RI | VP | — | — | — | — | — | — | — | COMPLETE | `ri-ridem-tax-parcels` |
| SC | — | — | NR | — | — | NR | — | — | PARTIAL | `None` |
| SD | — | — | — | NR | NR | NR | MO | NR | PARTIAL | `sd-ujs-ecourts` |
| TN | MO | MO | — | — | — | NR | NR | — | PARTIAL | `tn-comptroller-county-parcel-shapefiles` |
| TX | VP | VP | VP | $ | $ | $ | MO | VP | COMPLETE | `tx-txgio-stratmap-land-parcels` |
| UT | **VA** | **VA** | — | $ | $ | $ | — | MO | COMPLETE | `ut-ugrc-lir-parcels` |
| VA | **VA** | VP | — | NR | NR | NR | PX | NR | PARTIAL | `va-vgin-statewide-parcels` |
| VT | VP | VP | ? | — | — | — | — | — | COMPLETE | `vt-vcgi-standardized-parcels-grand-list` |
| WA | VP | VP | ? | MO | MO | MO | — | MO | COMPLETE | `wa-watech-statewide-parcels` |
| WI | INT | INT | VP | — | — | $ | $ | VP | COMPLETE | `wi-milwaukee-assessor-sales-mprop` |
| WV | **VA** | VP | NR | — | — | NR | NR | MO | PARTIAL | `wv-statewide-surface-tax-parcels` |
| WY | VP | VP | — | — | — | — | — | — | PARTIAL | `wy-osli-parcels2025` |

Each cell names its records (`candidateKeys`) and URL in `jurisdiction-matrix.json`.

### 8.1 Reconnaissance status: initial pass complete, 26 jurisdictions need further research

The **initial nationwide reconnaissance is complete for all 51 jurisdictions**:
every row exists and every category carries a status. That is not the same as a
finished survey. **25 rows are COMPLETE** — all eight categories carry an
evidence-backed disposition, including `NONE_FOUND_IN_SEARCH` after an actual
search. **26 rows are PARTIAL and require further research** before their open or
thinly searched categories can be read as findings. The register below is also
machine-readable (`reference/national-source-research/further-research.json`),
and a test holds it equal to the matrix's PARTIAL rows.

| State | Not researched in this phase | Why further research is needed |
|---|---|---|
| AK | taxDelinquency | Not researched in this phase: taxDelinquency. |
| AL | sales, lien, foreclosure | Not researched in this phase: sales, lien, foreclosure. |
| AR | lien, foreclosure | Not researched in this phase: lien, foreclosure. |
| CO | deed, mortgage, lien | Not researched in this phase: deed, mortgage, lien. |
| HI | foreclosure, taxDelinquency | Not researched in this phase: foreclosure, taxDelinquency. |
| IA | taxDelinquency | Not researched in this phase: taxDelinquency. |
| ID | assessment, deed, mortgage, lien, foreclosure, taxDelinquency | Not researched in this phase: assessment, deed, mortgage, lien, foreclosure, taxDelinquency. |
| IL | — (all categories dispositioned, some thinly) | Outside Cook County and PTAX-203 the searches were general; Cook recorder behind a bot challenge, licence terms unread. |
| KS | taxDelinquency | Not researched in this phase: taxDelinquency. |
| KY | sales | Not researched in this phase: sales. |
| LA | sales, foreclosure | Not researched in this phase: sales, foreclosure. |
| MN | deed, mortgage, lien | Not researched in this phase: deed, mortgage, lien. |
| MO | — (all categories dispositioned, some thinly) | No statewide parcel source found; St. Louis city portal unreachable during the search; categories rest on general searches. |
| MS | sales, lien, foreclosure | Not researched in this phase: sales, lien, foreclosure. |
| MT | deed, mortgage, lien, foreclosure | Not researched in this phase: deed, mortgage, lien, foreclosure. |
| ND | foreclosure, taxDelinquency | Not researched in this phase: foreclosure, taxDelinquency. |
| NE | deed, mortgage, lien, taxDelinquency | Not researched in this phase: deed, mortgage, lien, taxDelinquency. |
| NM | foreclosure | Not researched in this phase: foreclosure (court records). Deed, mortgage and lien thinly searched. |
| NV | taxDelinquency | Not researched in this phase: taxDelinquency. |
| OR | — (all categories dispositioned, some thinly) | Deed, mortgage, lien and foreclosure dispositions rest on general searches only. |
| SC | sales, lien | Not researched in this phase: sales, lien. |
| SD | deed, mortgage, lien, taxDelinquency | Not researched in this phase: deed, mortgage, lien, taxDelinquency. |
| TN | lien, foreclosure | Not researched in this phase: lien, foreclosure. |
| VA | deed, mortgage, lien, taxDelinquency | Not researched in this phase: deed, mortgage, lien, taxDelinquency. |
| WV | sales, lien, foreclosure | Not researched in this phase: sales, lien, foreclosure. |
| WY | — (all categories dispositioned, some thinly) | Deed, mortgage, lien, foreclosure and tax delinquency not specifically searched beyond general Wyoming queries. |

Causes, in order: deed, mortgage, lien and foreclosure received only general
searches in several Western and Plains states; the shared web-search allowance ran
out near the end of the Midwest pass; and some publishers were unreachable or
behind bot challenges during the search. None of these is evidence that a source
does not exist.
