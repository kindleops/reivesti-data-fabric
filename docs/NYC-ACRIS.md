# NYC ACRIS recorded-instrument intelligence (DF-0R)

**Status: see §12 (certification).** Source: New York City Department of Finance,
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
  (system `:` columns excluded), `columnsDigest`, the publisher's cached row
  count from the first real column.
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
  requests, 429/5xx/network faults retried with exponential backoff that never
  waits less than `Retry-After`; 401/403/404 are answers and are never retried.
- `socrataReleaseFingerprint` — order-independent over (view, rowsUpdatedAt,
  columnsDigest): Socrata exports carry no ETag.
- `checkSnapshotConsistency` — the metadata half of the four-table rule (§4).

## 3. Acquisition: unattended and incremental

`df acris run` discovers, plans, preflights, acquires, verifies, derives,
activates, links and diffs with nobody watching. `df acris run --acquire-only`
stops after pinning the exports. `df acris replay <manifest>` rebuilds from
retained bytes with the network off.

- **Same publication** (same fingerprint in the ledger): `NOOP_SAME_RELEASE`,
  nothing read.
- **Pinned as it lands**: each table's acquisition is pinned the moment its
  artifact is stored, so an interrupted acquisition keeps the tables it
  finished. At most two tables download at once.
- **Incremental at table granularity**: a table whose (rowsUpdatedAt, schema)
  matches a retained, sha256-verified export is `REUSED`, not downloaded. The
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

Each table's export row count is reconciled against the publisher's own cached
count.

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

## 7. What the instruments may and may not be read as

- **A deed's amount is not a sale price.** DOC. AMOUNT is kept as `amount` with
  `amountSemantics: STATED_CONSIDERATION_UNVERIFIED`. No sale, no sale
  economics, no `transfer` capability.
- **A mortgage's amount is not a balance.** `PRINCIPAL_STATED_AT_RECORDING`.
- **A satisfaction is not proof of no remaining debt.** A release names the
  mortgage it releases (References → `SATISFIES` + target DOCUMENT ID) and says
  nothing about any other mortgage, unrecorded debt, or what remains after a
  partial release (PSAT/PREL/CERR are flagged `partial`).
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

## 9. Restricted data

Parties (names, addresses) are written only to
`var/restricted/instruments/nyc_acris_real_property/<county>/<gen>/parties.ndjson.gz`
(directory 0700, file 0600). The public instrument carries role counts. The
Parties export artifact is marked `carriesRestrictedContact`. Lot street
addresses are property locations and stay public. Scratch buckets and spills
are owner-only.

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
columnsDigest, the publisher's count and the retrieval instant. Replay verifies
every artifact by sha256 and touches no network.

## 12. Certification

(Filled from the certified run's evidence in `reference/nyc-acris/<period>/`.)
