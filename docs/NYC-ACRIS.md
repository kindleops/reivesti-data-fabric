# NYC ACRIS recorded-instrument intelligence (DF-0R)

**Status: certified for release 2026-11-10 (§12).** Source: New York City Department of Finance,
Office of the City Register — ACRIS on NYC Open Data. Counties: Bronx (36005),
Kings (36047), New York (36061), Queens (36081). Staten Island (36085) records with
the Richmond County Clerk and is not in ACRIS.

The next high-priority acquisition after this one remains **Illinois PTAX-203**
(DF-0Q.1 roadmap §7), on the Socrata transport built here.

---

## 1. Authority, access, terms

| | |
|---|---|
| Publisher | NYC Department of Finance (DOF), attribution on every table's metadata |
| Tables | Real Property Master `bnx9-e6tj`, Legals `8h5j-fqxa`, Parties `636b-3b5g`, References `pwkr-dpni`; Document Control Codes `7isb-wh4c` |
| Terms | NYC Open Data FAQ: "Are there restrictions on how I can use Open Data? Open Data belongs to all New Yorkers. There are no restrictions on the use of Open Data." (fetched 2026-12-08, re-fetched independently) |
| Cost | none: unauthenticated public export and unauthenticated SODA2 resource reads |
| Automation | the portal's own machine interface: at most one request in flight per table and at most two tables at once, a minimum request interval, and backoff that honours Retry-After |

### Endpoints, and the two refused

| Endpoint | Used? | Evidence (2026-12-08) |
|---|---|---|
| `GET /api/views/<id>.json` | **yes** — metadata | rowsUpdatedAt, columns, cached per-column counts |
| `GET /api/v3/views/<id>/export.csv` | **yes** — Master | full table as one streamed CSV, no token required. Time to first byte grows with table size: References 34 s, Master ≈ 150 s when the portal was quiet. An export is one request: a stall restarts the whole table. A 400 `no-secondaries-for-all-datasets` (no replica could serve it) is retried like a 5xx |
| `GET /resource/<id>.csv?$select=*,:id&$order=:id&$limit=200000[&$where=:id > '<last>']` | **yes** — Legals, Parties, References, Control Codes | SODA2 keyset paging, no token required, ≈ 21 s per 200k rows. The export of Legals never starts within the portal's ≈ 300 s gateway limit (curl: empty reply at 302 s; the connector: HTTP 400), and Parties is twice as large. References and Control Codes moved here during certification: with the portal degraded (one-row queries hanging, intermittent 503) the References export sent no byte in 20 minutes, then the References and Control Codes exports both answered 400 `no-secondaries-for-all-datasets`; pages are retried one at a time |
| `GET /api/views/<id>/rows.csv?accessType=DOWNLOAD` | **no** | responds with `Deprecation` and `Sunset: Tue, 22 Dec 2026 00:00:00 GMT` (and 503 at the time) |
| `GET /api/v3/views/<id>/query.json` | **no** | 403 `authentication_required` without an application token; the export needs none |

## 2. The Socrata transport (`src/runtime/socrata.ts`)

Reusable for every Socrata source (Illinois PTAX-203 next):

- `fetchViewMetadata` / `parseViewMetadata` — release facts and the schema
  (system `:` columns excluded), `columnsDigest`, and the publisher's cached
  row count from the first real column — advisory only: it lags (§4), and is
  used to size the preflight, never to reconcile.
- `countSocrataRows` — `$select=count(*)`, stamped with the
  `X-SODA2-Truth-Last-Modified` of the state it counted: the publisher's
  authoritative row count.
- `downloadSocrataExport` — streams the export into the content-addressed
  artifact store (sha256 as the bytes pass), then reads the metadata again;
  `changedDuringRead` when rowsUpdatedAt or the schema moved.
- `downloadSocrataPaged` — SODA2 keyset paging over the system row id
  (`:id`, stable and unique), one page in flight, written into the artifact as
  ONE CSV (one header, plus the `:id` column). Every page's
  `X-SODA2-Truth-Last-Modified` header must be identical: a page served from a
  different dataset version fails the table (`changedDuringRead`), so a paged
  table is as much one snapshot as an export. The page ledger (rows, first and
  last `:id`) is kept in the acquisition pin. A page gets ten attempts (backoff
  2 s doubling to a 120 s cap, ≈ 8 minutes) rather than a single request's six
  (≈ 1 minute): during certification one Legals page met 503s for longer than a
  minute — page 88 of 115, an hour into the table — and the same page answered
  normally when asked again.
- `politeRequest` — one request in flight per download, `SOCRATA_MIN_INTERVAL_MS` between
  requests, 429/5xx/network faults retried with exponential backoff; 401/403/404 are
  answers and are never retried. **One rate limiter spaces a whole run**
  (`withSharedRateLimiter`: discovery, metadata, counts, exports, pages). Before,
  each request made its own limiter, and a new limiter's first acquire never
  waits. Grants are serialized: each caller waits for the previous grant, then
  for its own deadline, and the next deadline is set from the moment it is
  actually granted. The two concurrent table downloads therefore get distinct
  slots and never send at the same moment, and a timer that wakes late pushes
  the next slot out rather than shortening the gap. **`Retry-After` is honoured in full**: the wait is the longer of the
  capped backoff and the publisher's delay, and the delay is never cut to the
  cap. A delay beyond an hour fails the request, because asking early spends
  the attempt budget and waiting in-process would hold a scheduled run for days.
- `socrataReleaseFingerprint` — order-independent over (view, rowsUpdatedAt,
  columnsDigest): Socrata exports carry no ETag.
- `checkSnapshotConsistency` — the metadata half of the four-table rule (§4).

## 3. Acquisition: unattended and incremental

`df acris run` discovers, plans, preflights, acquires, verifies, derives,
activates, links and diffs with nobody watching. `df acris run --acquire-only`
stops after pinning the exports. `df acris replay <manifest>` rebuilds from
retained bytes with the network off.

- **Same publication, same code** (the fingerprint is in the ledger and the
  run id — over the five artifact sha256s and the connector, parser,
  normalization and schema versions — is the one that ingested it):
  `NOOP_SAME_RELEASE`, nothing read, provided the live state agrees: every
  county's CURRENT manifest must carry that run id and this release's
  fingerprint. A replay of an older release into the same var root activates
  it without touching the ledger, so the ledger alone is not trusted; a
  county that differs is re-derived. **Same publication, newer code**: the
  release is re-derived from its pinned exports (`acris.rederive`), nothing
  downloaded.
- **Generations are reserved, never shared**: before anything is staged, the
  run claims its generation name with an exclusive mkdir in every county, and
  rolls the claim back if any county already has it. Generation files are
  created `wx` and never truncated. CURRENT is renamed into place from a
  temporary file unique to the writer. A forced re-derivation of an unchanged
  run id therefore takes the next free name (`…-r2`, `…-r3` for two
  concurrent runs) and never touches the generation CURRENT points at. A run
  that ends without activating releases its reservation. Output digests cover
  content only, so the name changes no digest.
- **Durable before derived**: with a durable artifact store configured
  (`DF_ARTIFACT_*`), every export is committed there, re-read and re-hashed,
  before anything is derived. With `DF_ARTIFACT_DURABILITY=required`, a
  missing backend is refused at start and a failed commit activates nothing.
  A durable backend's receipt (key, sha256) is recorded per table in the
  pinned release manifest; a disposable store's receipt never is. A replay
  commits nothing. Under required durability it accepts only a manifest
  whose every table carries a receipt for its sha256. The check is offline,
  so a network-off replay remains possible.
  With none configured, which is the interim workflow and the one used in this
  certification, the workspace archive holds the pinned exports.
- **Pinned as it lands**: each table's acquisition is pinned the moment its
  artifact is stored, so an interrupted acquisition keeps the tables it
  finished. At most two tables download at once.
- **Incremental at table granularity**: a table whose (rowsUpdatedAt, schema)
  matches a retained, sha256-verified export is `REUSED`, not downloaded, and
  the capacity preflight does not charge it again. An acquire-only run is
  charged for the exports it must fetch, with no scratch or outputs. The
  control-code table refreshes on its own schedule and is normally reused.
- **Incremental at document granularity**: every county generation carries a
  sorted `document_index` (DOCUMENT ID → digest over the document's rows in all
  four tables, order-independent). A new generation is merge-compared with the
  previous one: new, revised, unchanged and removed documents per county.
- A county that loses all its documents still receives a new, empty generation
  — it can never keep serving the previous one as current.

## 4. Snapshot consistency across four independently published tables

Each table is exported separately, minutes or hours apart, while the publisher
may refresh. The run refuses (`REFUSED_INCONSISTENT_SNAPSHOT`) unless all hold:

1. no table's rowsUpdatedAt or schema moved while it was read;
2. the four tables' rowsUpdatedAt fall within one refresh window (6 h; the
   2026-11-10 refresh wrote them between 17:34:53 and 17:38:14 UTC);
3. the four tables state the same **maximum** GOOD THROUGH DATE. The column is a
   per-row refresh stamp, not a snapshot marker: in References 5.0 million rows
   say 2015-07-31. The maximum is the publication cycle each table reflects;
4. referential integrity is measured: child rows whose document has no Master
   row are quarantined as `ORPHAN_NO_MASTER` and counted, never joined.

Every relational table must then **reconcile exactly**: the rows read equal
the publisher's `count(*)` for the same state — counted after the read, with
rowsUpdatedAt and schema unchanged around the count and, for a paged table,
the same truth timestamp its pages carried — or the run is refused
(`REFUSED_UNRECONCILED`). The count is pinned with the table. The metadata's
cached count is reported beside it and not used: for the certified release it
said 46,614,049 Parties rows, while count(*) at the very truth timestamp of the
pages said 46,772,868 — the number of distinct `:id` rows retrieved (no `:id`
repeats in the 6.3 GB artifact).

## 5. Bounded memory at ~95 million rows

ACRIS is relational, so documents are assembled by sorting, not in memory:

1. **stage** — each export is read once (sha256-verified first), the header is
   checked against the pin, and every row becomes `documentId \t rank \t JSON`
   in a gzip bucket chosen by the first four characters of the document id
   (years 2002–2026 plus the legacy `FT_`/`BK_` forms: ≈ 30 buckets);
2. **sort** — buckets are sorted one at a time, ascending, with the existing
   external sort (bounded chunks, gzip spills, k-way merge). A bucket's file is
   deleted once drained, so scratch shrinks as the join advances;
3. **join** — the globally ordered stream is grouped by document: one document
   (Master first, then lots, parties, references) is held at a time.

Peak heap is one sort chunk plus one document; a chunk is bounded by lines
(400k) and by characters (64 Mi), whichever is reached first, because Parties
lines are several times wider than References lines. Peak scratch is the gzip
buckets plus one bucket's spills. The CSV reader is a slicing splitter (≈ 930k rows/s on
References) rather than the generic character loop.

Slicing has one hazard, met twice in certification: V8 keeps a whole parent
string alive behind every slice of it. A staged line waits in its bucket's
1 MiB buffer, and a rarely-fed bucket (1966, `FT_4`) waits for most of a
table; Legals arrives in `:id` order, which is random in document id, so a
line holding a sliced document id held the 1 MiB read chunk behind it, and
with it every chunk read since. The first certification run died at a 1 GiB
heap a third of the way into Legals. The document id is now copied before it
is buffered (`flatString`); Master then Legals stage at 70–106 MB of heap, and
a regression test reproduces the pinning in miniature. The page ledger had
the same flaw (§2).

It came back a third time through the cross-reference resolution keys (§8),
written during the join into 46 buckets (`D_2019`, `C_2019`, `R_3_19`…): a key
line is a template over a document id sliced from a joined line, so each
buffered ~40-character key held a line hundreds of characters wide. The second
certification re-derive died at a 1 GiB heap after 7.3 of 17.1 million
documents. The fix went into the bucket set itself rather than one more
caller. Every buffered line is copied flat. All buckets together are also
bounded at 32 Mi characters, and the fullest bucket is flushed when that bound
is reached, so memory no longer grows with the number of buckets. The
regression test (60 buckets, keys sliced from 4 KB lines) grows the heap by
253 MB without the fix and by under 16 MB with it.

A run that ends without activating, whether refused or failed, releases its
reserved generation (§3). A process killed outright gets no chance to. It
leaves an uncommitted generation: per-table files with no `manifest.json`,
never named by `CURRENT`, and so never read. Its reservation still stands, and
the next run cannot tell an abandoned reservation from one a live run holds.
It takes the next free name rather than delete it. Abandoned generations are
removed by the operator for now. Automatic removal needs the ownership
proof that scratch directories carry (`.owner.json`, same host and boot, pid
not running), which is a follow-up. The one abandoned generation from
certification was removed after its process was confirmed gone.

## 6. Taxonomy (`taxonomy.ts`)

All 126 published control codes are mapped **one by one** (pinned list:
`reference/nyc-acris/control-codes.json`); a code added later maps to `OTHER`
and is reported as unmapped. The class is never used as a family: "DEEDS AND
OTHER CONVEYANCES" contains leases, easements, condominium declarations,
contracts of sale and corrections.

| Family | Capability | Codes (examples) |
|---|---|---|
| CONVEYANCE | `deed` | DEED, DEEDO, DEEDP, DEED, RC/LE/TS, CONDEED, REIT |
| MORTGAGE, MORTGAGE_ASSIGNMENT | `mortgage` | MTGE, CMTG, M&CON, SMTG, MMTG; ASST |
| MORTGAGE_RELEASE | `mortgage_release` | SAT, REL; partial: PSAT, PREL, CERR |
| LIEN, LIEN_RELEASE | `lien` | FL, FTL, NTXL, CNFL, AMFL, TLS, ATL, AMTL, LOCC; RFL, RFTL, DTL, TOLCC, RTXL… |
| not conveyances | — | CORRD (correction), TODD (transfer on death), IDED (in rem deed), LEAS, EASE, CNTR, RPTT/RETT (transfer tax returns) |
| not real-property liens | — | INIC/UCC1 (co-op shares, personal property) |

**Party roles come from the document type, not the family**, exactly as the
publisher's Control Codes label PARTY 1 and PARTY 2 of that type
(`ACRIS_PARTY_ROLES`). Within one family the labels differ. MMTG (mortgage
spreader) names the **mortgagee/lender** as party 1. REL and PREL say only
"PARTY 1/PARTY 2", so their parties are `OTHER`, never presumed to be the
borrower and the lender. A type whose labels name no role, and every party 3,
is `OTHER`, with the raw PARTY TYPE kept beside it. A test checks the table
against all 126 pinned codes. A family-wide rule, used until PR #9 review,
called MMTG lenders mortgagors (normalization `nyc_acris_norm_3` corrects
it).

## 7. What the instruments may and may not be read as

- **A deed's amount is not a sale price.** DOC. AMOUNT is kept as `amount` with
  `amountSemantics: STATED_CONSIDERATION_UNVERIFIED`. No sale, no sale
  economics, no `transfer` capability.
- **A mortgage's amount is not a balance.** `PRINCIPAL_STATED_AT_RECORDING`.
- **A satisfaction is not proof of no remaining debt.** A release names the
  mortgage it releases (References → `SATISFIES`, by DOCUMENT ID, CRFN or
  reel/page; resolved in §8) and says nothing about any other mortgage,
  unrecorded debt, or what remains after a partial release (PSAT/PREL/CERR
  are flagged `partial`). A resolved satisfaction links two recorded
  documents; it is not a statement about a loan's status.
- **No foreclosure notices.** ACRIS has no lis pendens code; those are filed
  with the County Clerks.

## 8. Property linkage

A lot's BBL is borough(1) + block(5) + lot(4), never padded into a different
number; the property id is `nyParcelIdentity(county, borough SWIS, BBL)` — the
same function the New York statewide parcel source uses, so the two converge
without consulting each other (Manhattan `6201001001230045`). Whether that
property **exists** is measured against the live New York property partitions,
read-only. Condominium unit lots (lot ≥ 1001) are units, not the billing lots
the parcel layer carries, and are reported separately. A lot is never used to
create a property.

### Cross-references (`reference_resolutions`)

A References row names its target by DOCUMENT ID, else CRFN (City Register
File Number, 2003 onward), else reel/page — the older index, where one page
can hold several documents. Every document contributes its keys
(`D_<document id>`, `C_<crfn>`, `R_<borough>_<year>_<reel>_<page>`, numbers
without leading zeros) and every reference its one key; the keys are bucketed
by six characters, sorted, and joined. One candidate document: `RESOLVED`
(with the target's family). Several: `AMBIGUOUS`, with up to ten candidate
ids, and never chosen between. None: `NOT_FOUND` — outside this release, or a
document quarantined as a differing duplicate. No pointer: `NO_TARGET`. One
resolution row per reference, public (ids, codes and counts only).

## 9. Restricted data

Parties (names, addresses) are written only to
`var/restricted/instruments/nyc_acris_real_property/<county>/<gen>/parties.ndjson.gz`
(directory 0700, file 0600). The public instrument carries role counts. The
Parties export artifact is marked `carriesRestrictedContact`. Lot street
addresses are property locations and stay public. Scratch buckets and spills
are owner-only. A malformed CSV record fails with its table and position only:
the parser's message, which quotes the surrounding text (a name, in Parties),
is withheld, as is a V8 JSON error in the join. CSV is read losslessly: an
empty line inside a quoted field is part of the value. Only between records is
it formatting.

Every run audits the public rows it writes, two independent ways:

- **Sentinel, every document with parties**: the document is normalized again
  with every party column (name, both address lines, city, state, zip,
  country) replaced by a marker, and its public rows must be byte-identical
  (`sentinelLeaks` = 0). The content digest covers the party rows by design
  (change detection) and is the one field set aside.
- **Search**: each party value of four or more characters is searched for in
  the public fields copied from publisher text — an exhaustive, type-checked
  map classifies every public field as `copied` or `derived`
  (`ACRIS_PUBLIC_FIELD_ORIGIN`). A hit must be explained by the document's own
  public source columns (an owner whose mailing line is the lot's street);
  unexplained hits are `leaks` and must be 0. A short value occurring inside a
  derived field — a date, an id, a digest, a vocabulary word — is counted as
  `coincidentalInDerivedFields`, not hidden.

`tools/acris-git-audit.ts` checks the repository side. It samples restricted
values and searches the **committed blobs of the pinned commit**, never the
working tree. Text is normalized: lowercase, with quotes, commas, brackets,
pipes, colons and line breaks as hard boundaries and other punctuation as a
space. A value is therefore found inside JSON, CSV or markup as well as prose,
on whole words, but never stitched together across two separate strings.
Matches introduced by the branch are classified. A **public entity** is an
exact public agency or place name. **Publisher vocabulary** is a value that
occurs verbatim in the publisher's own control-code list, such as a party
recorded under a role label. Anything else must be 0. The audit refuses an
invalid sampling interval, and reports a run that read no party rows as
incomplete, not clean.

## 10. The instrument plane, and zero writes to property partitions

Instruments are observations, not resolutions, and live in their own
county-scoped plane (`src/runtime/instrument-store.ts`): generation directories,
an atomic CURRENT per county, a manifest with order-independent table digests
and restricted-table digests (counts only). ACRIS contributes nothing to
PROPERTY, TRANSACTION or ORGANIZATION partitions; no partition file is opened
for writing.

## 11. Provenance and replay

Run ids are deterministic over (source, release fingerprint, the five artifact
sha256s, connector/parser/normalization/schema versions). The pinned release
manifest records, per table, the URL, sha256, bytes, rowsUpdatedAt,
columnsDigest, the publisher's count(*) with its truth timestamp, the cached
count, the page ledger for a paged table, and the retrieval instant. Replay verifies
every artifact by sha256 and touches no network. `tools/acris-audit.ts` pins
every read to the generation its manifest names, so an activation during an
audit cannot mix two generations into one report.

## 12. Certification

Release **2026-11-10** (fingerprint `126bb7645f7c…`), certified 2026-12-09 on
the unattended path, with no manual step, under normalization
`nyc_acris_norm_3` (run `run_5738f32d65d5dc563253335c73ebbf03`). This is the
second certification round. The first, on 2026-12-08 under `nyc_acris_norm_2`
(output digest `1dc5cd0ce8f9…a733`, every gate below also passed), was
superseded when PR #9 review found that party roles were assigned by family
(§6, incident 9). Every code change in that review is covered by the round
below. The one exception is the durable-receipt bookkeeping (373fab5,
092c935), which landed while run1 was in progress; with no durable store
configured, that path is inert. run2–run4 ran on 092c935; the one later code change, 2361f78, touches only the rate limiter's request spacing (see below). Evidence, aggregates only:
`reference/nyc-acris/2026-11-10/` (`run-report.json`, `release.json`,
`generations.json`, `capacity.json`, `idempotency.json`,
`replay-network-off.json`, `isolation.json`, `audit.json`, `git-audit.json`).
Paths in the evidence are written as `$DF_VAR`, `$REPLAY_VAR` and `$REPO`.

**Acquisition.** All five tables were acquired by the scheduled run itself:
Master by SODA3 export, and Legals, Parties, References and Control Codes by
SODA2 keyset paging, every page under one truth timestamp. Each table was
pinned with its sha256. The tables were updated within 201 s of each other,
and each is good through 2026-10-31. The certified run (run1) found that the
release had been ingested under an older normalization version, so it
re-derived from the pinned exports (`acris.rederive`, five tables
`REUSED`, nothing downloaded). The pinned records already carried the
`count(*)` witnesses, which had been backfilled on reuse without downloading
any rows (§4).

| Gate | Result |
|---|---|
| Snapshot consistency | consistent; update spread 201 s; max GOOD THROUGH 2026-10-31 in all four |
| Reconciliation vs `count(*)` | Master 17,143,212 · Legals 22,833,692 · Parties 46,772,868 · References 8,766,106 — every difference **0** (Parties' `cachedRowCount` still says 46,614,049) |
| Header drift, staging quarantine | none; 0 rows refused in staging |
| Control codes | 126 published, 126 mapped, 0 unmapped document types |
| Documents | 17,127,595 groups → **17,112,205** emitted; 15,390 `DUPLICATE_MASTER` quarantined; 0 orphans |
| Amount semantics (independent audit) | 0 violations; 0 forbidden public keys |
| Restricted-data audit | 17,112,205 documents and 81,067,614 party values searched: 15,324 found in copied public fields, **all** explained by public columns; **0 leaks**; 313 coincidental hits in derived fields; sentinel on 17,112,042 documents: **0** |
| Repository audit (final tree, commit `0fb7e99`) | 485,861 sampled party strings vs the 392 committed blobs, quoted text included: 32 introduced matches, 30 exact public entities and 2 publisher vocabulary, **0 unclassified** |
| Isolation | 63 property partitions and 1 index: 0 added, removed or changed — after run1 and after all four runs (the replay used hard links) |

**Documents by family:** mortgage 4,306,828 · conveyance 3,817,886 · other
3,053,459 · mortgage release 2,935,814 · mortgage assignment 2,214,004 ·
lease-related 436,359 · lien release 180,835 · title-related 91,064 ·
correction 46,198 · lien 29,747 · foreclosure-related 11. By capability:
`mortgage` 6,520,832 · `deed` 3,817,886 · `mortgage_release` 2,935,814 ·
`lien` 210,582. By county: Bronx 1,588,414 · Kings 4,332,561 · New York
6,266,624 · Queens 4,924,606. Rows: 22,619,659 lots, 46,687,317 parties
(restricted plane), 8,739,273 references, one resolution row per reference.

**Recorded dates before coverage.** `coverageStart` is 1966, the year ACRIS's
own index begins. A small tail of documents carries earlier recorded dates
back to the 1900s (for example 1,312 mortgages from the 1950s and 129 from the
1920s; the counts by decade are in `audit.json`). These are kept as the
publisher states them. They are older instruments indexed later, not evidence
of complete coverage before 1966.

**Linkage.** 14,738,920 of the 22,619,659 lot rows (65.2%) fall on a property
already in the New York partitions. All lot rows carry a BBL. The estate
holds 731,134 NYC properties: 702,596 have at least one deed, 673,015 a
mortgage, 623,157 a mortgage release and 129,259 a lien. Most of the
unlinked rows are condominium units. 6,415,322 lot rows name a unit lot, and
only 38,524 of them reach a property, because the parcel layer carries the
billing lot. Manhattan links 38,085 of its 202,104 distinct BBLs for the same
reason. No property was created from a lot.

**Cross-references.** Of 8,739,273 references: by CRFN 4,910,997 resolved and
32,227 not found; by document id 1,368,429 resolved and 10,169 not found; by
reel/page 2,027,107 resolved, 245,639 not found and 1 ambiguous; 144,704 name
no usable target. **Satisfactions:** 3,042,965 of 3,125,771 (97.4%) resolve
to one document. 2,464,530 of those are mortgages and 231,065 mortgage
assignments. The rest are other families, such as 224,463 `OTHER` and
102,575 lease-related, because a satisfaction can release instruments other
than a mortgage. The independent audit looked up the target of **every**
resolved satisfaction in the plane: all 3,042,965 were found, with the
recorded family, 0 contradicted and 0 missing. Before resolution only 279,287 satisfactions
carried a document id, which is why the table exists. A resolved satisfaction
is still only a link between two recorded documents (§7).

**Party roles.** Under `nyc_acris_norm_3`, 291,383 documents carry different
roles than under the family rule. 171,478 REL and 119,815 PREL documents now
report their 665,862 parties as `OTHER`, because the publisher's labels name
no role. 90 MMTG documents report 93 lenders as `MORTGAGEE`, where the family
rule had called them mortgagors.

**Change detection.** Against the round-1 generation of the same release:
0 new, 0 revised, 0 removed, and 17,112,205 unchanged. The content digests are
over the publisher's rows, so they are stable across a normalization change,
including the role correction, which touches derived fields only.

**Idempotency and replay.**

| Run | Outcome | Output digest |
|---|---|---|
| run1, scheduled (re-derive) | `INGESTED`, `gen-5738f32d65d5dc563253335c` | `6b2ff7626501…e1b1` |
| run2, same release | `NOOP_SAME_RELEASE` (ledger and every county's live manifest agree), nothing downloaded | — |
| run3, `--force` (tables reused, nothing downloaded) | `INGESTED`, `gen-5738f32d65d5dc563253335c-r2`: the active generation was not rewritten | `6b2ff7626501…e1b1`, **identical**, per county too |
| run4, `acris replay <pinned manifest>` under `unshare -n` | `INGESTED` into a fresh var root (property partitions hard-linked, archive shared) | `6b2ff7626501…e1b1`, **identical**, per county too |

The replay ran in its own network namespace (`net:[4026532263]`, distinct
from the worker's). Its only interface was `lo`, and the publisher was
unreachable from it, checked at 2026-12-09T08:31:39Z
(`replay-network-off.json`). It read only the pinned release manifest and the
archived exports, each verified by sha256. run3 and run4 ran concurrently, at
peak RSS of 535 MB and 539 MB. run1 ran on a9768af. run2, run3 and run4 ran
on 092c935 and reproduced run1's output byte for byte. The one later change,
2361f78, serializes the rate limiter's grants. That affects request spacing
only and touches no derivation path. None of these runs made a publisher
request beyond discovery and counts.

**Capacity, planned vs measured (run1).**

| | Plan | Measured |
|---|---|---|
| Exports (archive) | 12.13 GB (charged 0: all five retained) | 12.12 GB (sum of the pinned artifacts) |
| Instrument plane | 4.80 GB | 4.32 GB |
| Restricted plane | 2.10 GB | 1.63 GB |
| Scratch | 6.00 GB | 3.12 GB peak (sampled every 20 s) |
| Heap / RSS | 1 GiB limit | 289 MB heap · 714 MB RSS peak |

The first plan put the exports at 11.15 GB, 8% low. It came from 1,000-row
samples of the export form, but four tables are acquired as paged CSV, which
carries `:id` and is wider. Only the 10% preflight margin covered the gap.
The per-row figures are now the measured ones (`ACRIS_FOOTPRINT`: Master
118 B, Legals 127, Parties 135, References 104). The plan now matches the
artifacts to 0.1%. Because every export was retained, this run was charged
nothing for exports. The plane and scratch estimates are conservative:
scratch peaked at 52% of plan.

Timings (run1): discovery 34 s; stage 388 s (Master 116 s, Legals 80 s, Parties 166 s,
References 27 s); join, normalize and write 5,455 s; resolve references
1,253 s; diff 52 s; linkage 245 s.

**Incidents found and fixed during certification.**

1. **Export stalls, 503s and 400 `no-secondaries-for-all-datasets`.** The
   Legals export never starts within the portal's ≈ 300 s gateway limit. With
   the portal degraded, the References export sent no byte in 20 minutes and
   then answered 400, as did Control Codes. Legals, Parties, References and
   Control Codes now use SODA2 keyset paging by `:id`, one page retried at a
   time, every page under one truth timestamp. An export's 400 is retried like
   a 5xx (§1–2).
2. **Master export dates in `MM/DD/YYYY`.** The export served US-format dates
   with no time, unlike the paged form. `parseAcrisDate` accepts every form
   the publisher serves and refuses a date the calendar does not have. Tests
   stage the export and paged forms to identical lines.
3. **Out of memory while staging Legals.** A buffered sliced string pinned its
   read chunk (§5).
4. **Stale `cachedRowCount`.** Parties differed by 158,819 rows. There were 0
   duplicate `:id` values, and `count(*)` under the same truth timestamp
   matched the export exactly. Reconciliation now uses `count(*)` as its
   witness, with its own gate (§4).
5. **290 false-positive "leaks".** Every hit was a short party value
   appearing inside a derived field (ids, digests, codes). The audit now
   searches copied fields only, counts coincidences separately, and runs the
   sentinel on every document (§9).
6. **Low satisfaction linkage.** Only 279,287 of 3,125,771 satisfactions
   carried a document id. Resolution by CRFN and reel/page was added (§8).
7. **A no-op run ignored code versions, and a forced run rewrote the active
   generation.** The no-op check now compares run ids, and a forced run takes
   the next free generation name (§3).
8. **Out of memory in the join.** The resolution keys pinned their parent
   lines (§5).
9. **Party roles assigned by family (PR #9 review).** MMTG names the lender
   as party 1, and REL and PREL name no roles, but the family rule called the
   former mortgagors and asserted mortgagor and mortgagee for the latter.
   Roles now follow each document type's published labels, with a test over
   all 126 codes (§6). This required normalization `nyc_acris_norm_3` and
   the second certification round.
10. **The rest of the PR #9 review**, each fixed with a test. Round 2's run1
    ran on a9768af. Some fixes landed while it was running: the durable
    receipts, the limiter changes, and the audit tools' empty-input refusal
    and linear trim (373fab5, 092c935, 2361f78). The audits and run2–run4
    ran on 092c935:
    - CSV is read losslessly (an empty line inside a quoted field);
    - parser errors carry positions, not row text;
    - a NOOP requires the live generations to agree with the ledger;
    - generation names are reserved atomically, files are created `wx`, and
      pointers are renamed from writer-unique files;
    - exports are committed durably before derivation, and a replay under
      required durability requires recorded receipts;
    - retained exports are not charged twice, and acquire-only runs are
      charged no scratch;
    - one rate limiter per run serializes its grants, and `Retry-After` is
      honoured in full;
    - both audit tools pin what they read, check every target family,
      refuse empty or invalid input, read committed blobs, and match inside
      quoted text without stitching strings together.

    The broader repository matching surfaced a synthetic test-fixture address
    that happened to equal a real address line, so the fixture was made
    unmistakably synthetic.
11. **Host reboots.** The worker rebooted three times during certification,
    each time killing the run in progress: the first run3/run4 pair twice,
    and round 2's first run1 eleven minutes in. A fourth container restart
    left the run alive. Each run was repeated
    from scratch after its abandoned generation was confirmed ownerless and
    removed (§5). The certified runs are the complete ones above.
