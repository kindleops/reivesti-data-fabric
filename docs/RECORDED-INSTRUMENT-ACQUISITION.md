# Recorded-instrument acquisition (DF-0Q.1)

**Research only. Nothing activated, nothing ingested.** Retrieval date: 2026-12-08.
Evidence: `reference/national-source-research/candidates.json`. The roadmap and
the DF-0R recommendation are in `NATIONAL-ACQUISITION-ROADMAP.md`.

Recorded-instrument coverage on `main` is **0** for deed, mortgage,
mortgage_release, lien and foreclosure_notice (computed by
`automatedCoreJurisdictions`; unchanged by this phase). This document records
what the live search found for closing that gap, and why most of the country
stays closed.

---

## 1. What counts as a recorded instrument here

The DF-0Q semantic model (`src/discovery/transaction-semantics.ts`) is applied
unchanged: a `RECORDED_INSTRUMENT` record states that a document of a type,
naming parties in roles, was recorded on a date under an instrument number. It
may claim `deed`, `mortgage`, `mortgage_release`, `lien`, `foreclosure_notice`
— and only for document types actually evidenced. It never claims `transfer` or
`sale_economics`: a transfer declaration (eCRV, RETR, PTAX-203, SR-1A, RP-5217,
REET) is a different record, and a deed's stated amount is not a price. The
review applied this to the agents' output (ACRIS lost `transfer` and
`sale_economics`; delinquency lists were reclassed `TAX_SALE_EVENT`).

## 2. Verified free automated recorded-instrument sources: 3 (2 current)

| Source | Coverage | Instruments evidenced | Notes |
|---|---|---|---|
| **NYC ACRIS** (`nyc-acris-real-property`) | Bronx, Kings, New York, Queens | DEED and other conveyances (34 codes), MTGE and instruments incl. SAT, ASST (23), UCC and federal liens (29), other (40) | 17.1M documents since 1966; monthly; NYC Open Data, "no restrictions on the use". Parties (46.6M rows, names and addresses) → restricted plane. No lis pendens code: NYC lis pendens sit with the County Clerks. **DF-0R.** |
| **Allegheny County tax liens** (`pa-allegheny-tax-liens-wprdc`) | Allegheny County, PA | county, municipal, school and water/sewer tax liens filed and satisfied, by parcel | 3.25M rows since 1995; monthly; CC0; WPRDC robots.txt welcomes API use. |
| Cook County Recorder 2011–2015 (`il-cook-county-recorder-historical-2011-2015`) | Cook County, IL | deeds, mortgages, foreclosure-related documents | **Frozen since April 2015.** Verified, promotable by the gate, useless for current events; not recommended. |

## 3. The near misses (VERIFICATION_PENDING)

- **Philadelphia Real Estate Transfers (`pa-philadelphia-dor-rtt-summary`)** — the
  strongest unverified recorded-instrument source found: a full Department of
  Records index on CARTO, 5.16M rows, 36 document types (mortgages 1.53M, deeds
  1.10M, satisfactions, assignments, lis pendens). Blocked on law, not
  engineering: phila.gov terms say "Commercial use is prohibited without the
  prior written permission of the City", the City licence "reserves all rights
  in the database", the licence text itself would not render, and the latest
  valid `recording_date` (2026-08-11) contradicts "Updated daily". A person must
  ask the City; Reivesti does not pay.
- **Maricopa County Recorder (`az-maricopa-recorder-documents`)** — a
  `publicapi.recorder.maricopa.gov` host exists, but there is no official
  documentation; its root, robots.txt and /swagger return 404, and the main site
  sits behind a bot challenge. Nothing was called beyond those. Undocumented is
  not sanctioned.

## 4. Statewide recorder networks: closed

| Network | Verdict | The deciding term |
|---|---|---|
| Georgia GSCCCA | PROHIBITED_AUTOMATION (+ $14.95–$29.95/month) | terms ban "any robot, spider or other automated device" |
| Iowa Land Records | PROHIBITED_AUTOMATION | account required; robots banned; 10–120 document views/day; bulk requests referred to counties |
| Virginia Secure Remote Access | PAID_OPTIONAL | clerk subscriptions up to $50/month plus image fees; Va. Code 17.1-294(D) bars redistribution |
| Hawaii Bureau of Conveyances | PAID_OPTIONAL | bulk index $500/month, images $1,000/month; eHawaii terms ban scripts |
| North Dakota NDRIN | PAID_OPTIONAL | $30/month |
| Louisiana LCRAA | PAID_OPTIONAL | statewide clerk portal subscription |
| Alaska DNR Recorder | MANUAL_ONLY | search UI only; robots.txt disallows the search path |
| Kentucky (KRS 65.032 portals) | MANUAL_ONLY | statute requires every clerk to run a portal; fees permitted; no bulk |
| MyFloridaCounty official records | PROHIBITED_AUTOMATION | robots.txt disallows all |

The pattern is national: recorders publish through search interfaces (Landmark,
RecordEASE, publicsearch.us, ESS), often vendor-operated, under terms that
forbid robots or sell the index. NYC and Philadelphia are exceptions because a
*city* department publishes its register to an open-data portal.

## 5. Mortgages and releases

Only ACRIS (MTGE, SAT, ASST, with References linking a satisfaction to its
mortgage) and the frozen Cook extract carry mortgages in verified form;
Philadelphia carries them but is legally pending. No transfer declaration is a
mortgage source: a declared financing type describes the purchase, not a lien
(this is why the Minnesota eCRV mapping no longer claims `deed` or `mortgage`).

## 6. Foreclosure and distress

- **Foreclosure notices: none verified.** Court case systems are prohibited
  (Missouri Case.net, Indiana MyCase, Minnesota MCRO, Cook Circuit Clerk,
  Virginia OCIS) or paid (Wisconsin WCCA REST $12,500/year, Nebraska $1,000/month
  bulk); trustee-sale and sheriff postings are PDFs or vendor pages (Dallas,
  Harris, Tulsa, California AG with parcel numbers redacted); auction vendors
  return 403 to non-browser clients. Maryland's OFR open data is monthly county
  totals, which the publisher says are not case records — rejected.
- **Tax delinquency / tax sale:** Allegheny tax liens and Allegheny delinquent
  real-estate taxes are verified (one county). Pending: Milwaukee delinquent tax
  (CC-BY; evidence incomplete), Hamilton and Cuyahoga (OH), Dallas TRW (no
  licence statement; owner names), DC and NYC tax-lien sale lists (annual PDFs or
  terms unread), Alabama ADOR state-held inventory (weekly PDFs).

## 7. Every recorder, lien, foreclosure and tax-sale record found

| Verdict | Key | Where | Semantics | Capabilities | Why (from the record) |
|---|---|---|---|---|---|
| VERIFIED_AUTOMATED | `il-cook-county-recorder-historical-2011-2015` | Cook County (historical snapshot only) | RECORDED_INSTRUMENT | mortgage, deed, foreclosure_notice | Official recorder publisher, public-domain licence, open SODA API, access test succeeded - but frozen since April 2015. |
| VERIFIED_AUTOMATED | `nyc-acris-real-property` | Manhattan, Bronx, Brooklyn, Queens. Staten Island (Richmond, 36085) is NOT covered: those deeds are recorded by the Richmond County Clerk. Master recorded_borough cached stats show values 1-4 only. | RECORDED_INSTRUMENT | deed, mortgage, mortgage_release, lien | Official DOF publisher on NYC Open Data (Socrata), free, open SODA API with no use restrictions per NYC Open Data FAQ, and metadata + Master sample access tests succeeded. Doc types deed/mortgage/satisfaction/assignme… |
| VERIFIED_AUTOMATED | `pa-allegheny-delinquent-real-estate-taxes` | Allegheny County | TAX_SALE_EVENT | tax_delinquency | Added by the Sentry review from its own requests: county authority, CC0 licence, WPRDC robots.txt welcomes API use, unauthenticated DataStore access returned 200. |
| VERIFIED_AUTOMATED | `pa-allegheny-tax-liens-wprdc` | Allegheny County | RECORDED_INSTRUMENT, TAX_SALE_EVENT | lien, tax_delinquency | County-owned dataset on an official regional open-data portal with CC0 licence, documented CKAN API explicitly welcomed for scripts in robots.txt, monthly updates, and successful datastore tests. |
| VERIFICATION_PENDING | `al-dor-state-inventory-tax-delinquent-transcripts` | All counties (state-held tax sale certificates/deeds) | TAX_SALE_EVENT | tax_delinquency, tax_sale | Official free weekly bulk PDFs reachable; terms of use not established; PDF parsing required. |
| VERIFICATION_PENDING | `az-maricopa-recorder-documents` | Maricopa County | RECORDED_INSTRUMENT | — | An official-domain API host exists and the recorder index is rich (1871-present, incl. lis pendens and trustee's sale notices), but no official documentation, terms, fee statement or rate limits could be read; main si… |
| VERIFICATION_PENDING | `co-larimer-tax-lien-advertising-list` | Larimer County | TAX_SALE_EVENT | tax_delinquency, tax_sale | Official treasurer states a downloadable Excel list exists seasonally; file itself, schema and terms not tested. |
| VERIFICATION_PENDING | `dc-otr-tax-lien-sale-list` | District of Columbia | TAX_SALE_EVENT | tax_delinquency, tax_sale | Official free annual PDF; terms and parseability not established. |
| VERIFICATION_PENDING | `in-county-tax-sale-notices` | Example: Grant County; pattern repeats on in.gov/counties/<county> | TAX_SALE_EVENT | tax_delinquency, tax_sale | Official public notices, free, but PDFs per county; parsing/terms unestablished. |
| VERIFICATION_PENDING | `mt-yellowstone-delinquent-parcel-list` | Yellowstone County (Billings) | TAX_SALE_EVENT | tax_delinquency, tax_sale | Official seasonal list; file format/terms not observed. |
| VERIFICATION_PENDING | `nyc-dof-tax-lien-sale-lists` | New York City, five boroughs | TAX_SALE_EVENT | tax_delinquency, tax_sale | Official DOF dataset with working SODA API; NYC Open Data terms not confirmed in this session. |
| VERIFICATION_PENDING | `oh-cuyahoga-delinquent-parcels-snapshot` | Cuyahoga County delinquent homestead parcels (one-off analysis layer) | TAX_SALE_EVENT | tax_delinquency | Reachable but stale analysis layer with ambiguous terms. |
| VERIFICATION_PENDING | `oh-hamilton-auditor-exports` | Hamilton County, Ohio (Cincinnati) | ASSESSOR_SALE_OBSERVATION, TAX_SALE_EVENT | assessor, ownership, tax, sale_observation, sale_economics, tax_delinquency | Official free bulk files reachable, but terms of use page not found and commercial-use position unverified. |
| VERIFICATION_PENDING | `pa-philadelphia-dor-rtt-summary` | City and County of Philadelphia | RECORDED_INSTRUMENT, TRANSFER_DECLARATION | transfer, sale_economics, deed, mortgage, mortgage_release | Sentry review downgraded VERIFIED_AUTOMATED to VERIFICATION_PENDING: phila.gov terms of use state 'Commercial use is prohibited without the prior written permission of the City.' and the City of Philadelphia License '… |
| VERIFICATION_PENDING | `phl-revenue-real-estate-tax-balances` | Philadelphia | TAX_SALE_EVENT | tax_delinquency | Official data; parcel-level table not documented on the current dataset page, so sanctioned machine use for that table not established. Aggregates are documented. |
| VERIFICATION_PENDING | `tx-dallas-county-trw-tax-roll` | Dallas County (accounts collected by Dallas County Tax Office) | TAX_SALE_EVENT | tax, tax_delinquency | Sentry review downgraded VERIFIED_AUTOMATED to VERIFICATION_PENDING: No licence or fee statement on the publisher's page (only a no-support disclaimer); the record layout was not read; rows name owners (personal data)… |
| VERIFICATION_PENDING | `wi-milwaukee-delinquent-re-tax` | City of Milwaukee | TAX_SALE_EVENT | tax_delinquency | Sentry review downgraded VERIFIED_AUTOMATED to VERIFICATION_PENDING: official evidence does not establish: coverage. Researcher's rationale: Official, CC-BY, CKAN API, test succeeded. |
| UNKNOWN | `il-cook-clerk-recordings` | Cook County | RECORDED_INSTRUMENT | — | Official pages blocked (403); terms and data licence unread. |
| MANUAL_ONLY | `ak-dnr-recorders-office` | All Alaska recording districts (statewide) | RECORDED_INSTRUMENT | — | Only an interactive search UI exists; robots.txt disallows the search paths; bulk images only via 'contact us' CD-ROM request. |
| MANUAL_ONLY | `ar-cosl-tax-delinquent-auction-catalog` | All 75 counties on a rolling auction schedule | TAX_SALE_EVENT, AUCTION_LISTING | tax_delinquency, tax_sale | Official statewide tax-delinquent sale catalog, but only HTML UI/PDFs; no machine interface or automation terms found. |
| MANUAL_ONLY | `ca-oag-foreclosure-sales-eligible-bidders` | Statewide, post-sale reports only for sales to eligible bidders | FORECLOSURE_NOTICE | foreclosure_notice | Searchable HTML summary only, redacted identifiers, no machine distribution. |
| MANUAL_ONLY | `fl-realauction-clerk-tax-deed-foreclosure-sales` | Most FL counties (per clerk pages; e.g. Alachua) | AUCTION_LISTING, TAX_SALE_EVENT, FORECLOSURE_NOTICE | tax_sale, foreclosure_notice | Official clerk sales run on vendor sites that block non-browser clients; no machine interface. |
| MANUAL_ONLY | `ia-iowa-courts-online` | Statewide | FORECLOSURE_NOTICE | foreclosure_notice | Interactive docket search only; no bulk interface found. |
| MANUAL_ONLY | `ky-county-clerk-certificates-of-delinquency` | 120 counties, county-by-county | TAX_SALE_EVENT | tax_delinquency | Statutory notice via county clerk websites and newspapers; no statewide machine source. |
| MANUAL_ONLY | `ky-krs-65-032-county-clerk-recorded-instrument-portals` | All 120 county clerks, each its own portal | RECORDED_INSTRUMENT | deed, mortgage, lien, foreclosure_notice | Statute guarantees public remote online access to deeds/mortgages/liens/lis pendens in every county, but via per-county interactive portals with possible fees; no machine interface evidenced. |
| MANUAL_ONLY | `la-state-land-office-tax-adjudicated` | State-held adjudications (tax years 1973 and prior only) | TAX_SALE_EVENT | tax_sale | Agency states it keeps no list; modern adjudications are parish-administered. |
| MANUAL_ONLY | `nc-ecourts-portal` | eCourts counties (statewide conversion announced) | FORECLOSURE_NOTICE | foreclosure_notice | Free anonymous interactive search; no public machine interface found. |
| MANUAL_ONLY | `nm-trd-ptd-delinquent-auctions` | Statewide (PTD conducts sales county by county) | TAX_SALE_EVENT | tax_sale, tax_delinquency | Statewide official source but PDF only, irregular. |
| MANUAL_ONLY | `ok-oklahoma-county-clerk-okcc` | Oklahoma County | RECORDED_INSTRUMENT | deed, mortgage, lien | Search UI only for real property records. |
| MANUAL_ONLY | `ok-oklahoma-county-treasurer-resale` | Oklahoma County | TAX_SALE_EVENT | tax_sale | Web page only. |
| MANUAL_ONLY | `ok-tulsa-sheriff-foreclosure-sales` | Tulsa County | AUCTION_LISTING | foreclosure_notice | Vendor-hosted list, no documented machine interface. |
| MANUAL_ONLY | `sd-ujs-ecourts` | Statewide | FORECLOSURE_NOTICE | foreclosure_notice | Interactive registered search only. |
| MANUAL_ONLY | `tx-dallas-clerk-foreclosure-notices` | Dallas County | FORECLOSURE_NOTICE | foreclosure_notice | Official postings exist only as PDFs and a search UI; clerk explicitly produces no list. |
| MANUAL_ONLY | `tx-harris-tax-sale-listing` | Harris County | TAX_SALE_EVENT | tax_sale, tax_delinquency | Interactive listing only. |
| MANUAL_ONLY | `ut-slco-tax-sale-list` | Salt Lake County | TAX_SALE_EVENT | tax_sale, tax_delinquency | Web list/PDF only; annual. |
| MANUAL_ONLY | `wa-king-recorder-landmark` | King County | RECORDED_INSTRUMENT | deed | Free but interactive search only. |
| MANUAL_ONLY | `wa-king-tax-foreclosure` | King County | TAX_SALE_EVENT, AUCTION_LISTING | tax_sale, tax_delinquency | Annual list/vendor auction site only. |
| MANUAL_ONLY | `wv-sao-county-collections-certified-lands` | Statewide tax-delinquent lands certified to the State | TAX_SALE_EVENT, AUCTION_LISTING | tax_delinquency, tax_sale | Official statewide search UI; no download or API found. |
| PAID_OPTIONAL | `az-maricopa-treasurer-tax-sale-advertising-list` | Maricopa County | TAX_SALE_EVENT | tax_delinquency, tax_sale | Official list sold per order ($25) via order form/FTP. |
| PAID_OPTIONAL | `hi-bureau-of-conveyances` | Statewide (Regular System; Land Court not assessed) | RECORDED_INSTRUMENT | — | A bulk grantor/grantee index product exists but costs $500/month (images $1000/month); free search requires an account and eHawaii terms forbid scripts/crawlers and commercial use without written agreement. |
| PAID_OPTIONAL | `il-cook-treasurer-delinquency-lists` | Cook County | TAX_SALE_EVENT | tax_delinquency, tax_sale | Electronic lists sold for $250+. |
| PAID_OPTIONAL | `la-lcraa-statewide-clerk-portal` | All 64 parishes (statutory mandate by 2026-01-01) | RECORDED_INSTRUMENT | deed, mortgage | Statewide official recorder access exists but via paid subscriptions/user fees. |
| PAID_OPTIONAL | `nc-aoc-civil-tax-lien-extract` | Statewide (NC court system) | RECORDED_INSTRUMENT | lien | Official statewide machine extract exists but requires paid licence and bond. |
| PAID_OPTIONAL | `nd-ndrin-recorders` | ND counties except McKenzie, Mountrail, Williams | RECORDED_INSTRUMENT | — | Subscription required. |
| PAID_OPTIONAL | `ne-justice-courts` | Statewide | FORECLOSURE_NOTICE | foreclosure_notice | Paid per-record or monthly bulk subscription. |
| PAID_OPTIONAL | `or-multnomah-dart-data-files` | Multnomah County | ASSESSOR_SALE_OBSERVATION, TAX_SALE_EVENT | assessor, sale_observation, sale_economics, tax_delinquency | Data files sold by application and check. |
| PAID_OPTIONAL | `tx-harris-clerk-bulk-data` | Harris County | RECORDED_INSTRUMENT, FORECLOSURE_NOTICE | foreclosure_notice, deed | Clerk offers bulk index/image data and FTP only by purchase. |
| PAID_OPTIONAL | `ut-slco-recorder-data-services` | Salt Lake County | RECORDED_INSTRUMENT | deed | Detailed recorder data requires purchased data units; free search is UI only. |
| PAID_OPTIONAL | `va-sra-circuit-court-land-records` | Participating Virginia circuit court clerks' offices | RECORDED_INSTRUMENT | — | Statute mandates SRA be a paid subscription per clerk (up to $50/month + per-image), and 17.1-294(D) bars redistribution/posting of SRA data; free index-only mode is UI-only. |
| PAID_OPTIONAL | `wi-wcca-rest` | Statewide circuit courts | FORECLOSURE_NOTICE | foreclosure_notice | Licensed paid subscription ($12,500/yr) confirmed in current agreement PDF. |
| PROHIBITED_AUTOMATION | `ga-gsccca-statewide-indexes` | All 159 Georgia counties (Superior Court Clerks) | RECORDED_INSTRUMENT, TRANSFER_DECLARATION | — | Terms of Use explicitly forbid robots/spiders/automated devices and screen scraping, and compilation/redistribution without written permission; index access also requires a paid monthly subscription. |
| PROHIBITED_AUTOMATION | `ia-iowa-land-records` | All 99 Iowa counties | RECORDED_INSTRUMENT | — | ESS Terms of Service forbid robots/spiders/automated devices, cap views at 10-120 docs/day, and explicitly refuse database population; bulk is redirected to individual counties. |
| PROHIBITED_AUTOMATION | `il-cook-circuit-clerk-cases` | Cook County | FORECLOSURE_NOTICE | foreclosure_notice | Terms forbid commercial use and redistribution. |
| PROHIBITED_AUTOMATION | `in-mycase-courts` | Statewide (Odyssey courts) | FORECLOSURE_NOTICE | foreclosure_notice | Terms forbid robots/spiders; bulk only via approved application. |
| PROHIBITED_AUTOMATION | `mn-mcro-courts` | Statewide | FORECLOSURE_NOTICE | foreclosure_notice | Terms prohibit unauthorized reproduction/commercial exploitation. |
| PROHIBITED_AUTOMATION | `mo-casenet` | Statewide | FORECLOSURE_NOTICE | foreclosure_notice | Explicit anti-scraper prohibition. |

## 8. What would change the picture

1. A licence answer from Philadelphia (one request by a person) would add a full
   recorder index for one county.
2. Statewide transfer declarations are the closest national substitute for deed
   *events* (not instruments): Illinois PTAX-203 is verified; NJ SR-1A and
   Indiana SDF need a terms statement; Washington REET and Vermont PTT found
   only aggregates; NYS RP-5217 is a search UI.
3. Recorded mortgages outside NYC require county-by-county work behind search
   UIs or paid subscriptions. There is no free national route in this search.
