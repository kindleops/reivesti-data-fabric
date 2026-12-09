/**
 * ACRIS document taxonomy (DF-0R).
 *
 * ACRIS publishes its own document control codes (dataset 7isb-wh4c, 126 codes
 * in four classes). The class is NOT a safe family: "DEEDS AND OTHER
 * CONVEYANCES" holds leases, easements, condominium declarations, contracts of
 * sale and corrections, none of which conveys title. So every code is mapped
 * here explicitly, by its own description, and a code the publisher adds later
 * maps to nothing until someone reads it — `classifyAcrisDocType` reports it
 * as UNMAPPED rather than guessing from the class.
 *
 * What the families permit (the rules `instrument-graph.ts` and the docs apply):
 *
 *   CONVEYANCE        a recorded deed. Evidence that a conveyance was recorded,
 *                     never a sale price: ACRIS's DOC. AMOUNT on a deed is the
 *                     stated consideration, unverified, and is never published
 *                     as sale economics.
 *   MORTGAGE          a recorded mortgage. Its amount is the principal stated
 *                     when it was recorded — NOT a current balance.
 *   MORTGAGE_ASSIGNMENT  a mortgage changed hands; not a new loan.
 *   MORTGAGE_RELEASE  a satisfaction or release of a stated mortgage. It is NOT
 *                     proof that the property carries no remaining debt: other
 *                     mortgages, unrecorded debt and partial releases exist.
 *   LIEN / LIEN_RELEASE  real-property liens: federal and estate tax liens,
 *                     NYC tax-lien sale certificates, liens of common charges.
 *                     Co-op UCC filings are liens on shares (personal property)
 *                     and are OTHER.
 */
import type { InstrumentFamily } from '../../canonical/instruments.ts';

export type AcrisFamilyEntry = {
  readonly family: InstrumentFamily;
  /** A partial satisfaction/release: lifecycle-relevant, never a full release. */
  readonly partial?: true;
  /** Why it is in this family, when that is not obvious from the description. */
  readonly note?: string;
};

/** Every control code ACRIS published on 2026-12-08, by DOC. TYPE. */
export const ACRIS_DOC_TYPE_FAMILY: Readonly<Record<string, AcrisFamilyEntry>> = {
  // --- DEEDS AND OTHER CONVEYANCES -----------------------------------------
  'DEED': { family: 'CONVEYANCE' },
  'DEEDO': { family: 'CONVEYANCE', note: 'DEED, OTHER' },
  'DEEDP': { family: 'CONVEYANCE', note: 'DEED, PRE RPT TAX' },
  'DEED, RC': { family: 'CONVEYANCE', note: 'deed with restrictive covenant' },
  'DEED, LE': { family: 'CONVEYANCE', note: 'life estate deed' },
  'DEED, TS': { family: 'CONVEYANCE', note: 'timeshare deed' },
  'CONDEED': { family: 'CONVEYANCE', note: 'confirmatory deed' },
  'REIT': { family: 'CONVEYANCE', note: 'real estate investment trust deed' },
  'IDED': { family: 'FORECLOSURE_RELATED', note: 'in rem deed: the City takes title after tax foreclosure; not a market conveyance' },
  'TODD': { family: 'TITLE_RELATED', note: 'transfer-on-death deed: conveys nothing until death' },
  'RTOD': { family: 'TITLE_RELATED', note: 'revocation of a transfer-on-death deed' },
  'CORRD': { family: 'CORRECTION', note: 'correction deed: amends an earlier deed, conveys nothing of its own' },
  'CORR, LE': { family: 'CORRECTION', note: 'office use' },
  'DEED COR': { family: 'CORRECTION', note: 'office use' },
  'SI CORR': { family: 'CORRECTION', note: 'billing update, office use' },
  'LEAS': { family: 'LEASE_RELATED' },
  'MLEA': { family: 'LEASE_RELATED' },
  'SUBL': { family: 'LEASE_RELATED', note: 'subordination of lease' },
  'EASE': { family: 'TITLE_RELATED' },
  'AIRRIGHT': { family: 'TITLE_RELATED', note: 'air rights' },
  'DEVR': { family: 'TITLE_RELATED', note: 'development rights' },
  'CDEC': { family: 'TITLE_RELATED', note: 'condominium declaration' },
  'SCDEC': { family: 'TITLE_RELATED', note: 'declaration of condominium in condominium' },
  'DECM': { family: 'TITLE_RELATED', note: 'declaration of merger' },
  'TORREN': { family: 'TITLE_RELATED' },
  'LTPA': { family: 'TITLE_RELATED', note: 'letters patent' },
  'DCTO': { family: 'TITLE_RELATED', note: 'court order, adverse possession' },
  'CODP': { family: 'TITLE_RELATED', note: 'condemnation proceedings' },
  'NAPP': { family: 'TITLE_RELATED', note: 'notice of appropriation' },
  'VAC': { family: 'OTHER', note: 'vacate order' },
  'CNTR': { family: 'OTHER', note: 'contract of sale: an agreement to convey, not a conveyance (and not a contract for deed)' },
  'MCON': { family: 'OTHER', note: 'memorandum of contract' },
  'ACON': { family: 'OTHER', note: 'assignment/termination of contract or bid' },
  'ASTU': { family: 'OTHER', note: 'unit assignment' },

  // --- MORTGAGES & INSTRUMENTS ---------------------------------------------
  'MTGE': { family: 'MORTGAGE' },
  'CMTG': { family: 'MORTGAGE', note: 'collateral mortgage' },
  'M&CON': { family: 'MORTGAGE', note: 'mortgage and consolidation' },
  'SMTG': { family: 'MORTGAGE', note: 'sundry mortgage' },
  'MMTG': { family: 'MORTGAGE', note: 'master mortgage' },
  'ASST': { family: 'MORTGAGE_ASSIGNMENT' },
  'ASPM': { family: 'OTHER', note: 'assumption of mortgage: a new obligor on an existing loan, not a new loan' },
  'SAT': { family: 'MORTGAGE_RELEASE' },
  'REL': { family: 'MORTGAGE_RELEASE', note: 'release' },
  'PSAT': { family: 'MORTGAGE_RELEASE', partial: true, note: 'partial satisfaction' },
  'PREL': { family: 'MORTGAGE_RELEASE', partial: true, note: 'partial release of mortgage' },
  'CERR': { family: 'MORTGAGE_RELEASE', partial: true, note: 'certificate of reduction' },
  'WSAT': { family: 'OTHER', note: 'withheld satisfaction' },
  'CORRM': { family: 'CORRECTION', note: 'correction mortgage' },
  'AGMT': { family: 'OTHER', note: 'agreement (commonly consolidation, extension, modification)' },
  'DEMM': { family: 'OTHER', note: 'declaration of modification of mortgage' },
  'SPRD': { family: 'OTHER', note: 'mortgage spreader agreement' },
  'SUBM': { family: 'OTHER', note: 'subordination of mortgage' },
  'AL&R': { family: 'LEASE_RELATED', note: 'assignment of leases and rents' },
  'AALR': { family: 'LEASE_RELATED', note: 'assignment of assignment of leases and rents' },
  'AMTX': { family: 'OTHER', note: 'additional mortgage tax' },
  'APPRT': { family: 'OTHER', note: 'office use' },
  'XXXX': { family: 'OTHER', note: 'office use' },

  // --- UCC AND FEDERAL LIENS -----------------------------------------------
  'FL': { family: 'LIEN', note: 'federal lien (IRS)' },
  'FTL': { family: 'LIEN', note: 'federal lien, other' },
  'NTXL': { family: 'LIEN', note: 'notice of estate tax lien' },
  'CNFL': { family: 'LIEN', note: 'continuation of federal lien' },
  'AMFL': { family: 'LIEN', note: 'amendment of federal lien' },
  'RFL': { family: 'LIEN_RELEASE' },
  'RFTL': { family: 'LIEN_RELEASE' },
  'PRFL': { family: 'LIEN_RELEASE', partial: true },
  'DPFTL': { family: 'LIEN_RELEASE', partial: true, note: 'discharge of property from federal tax lien' },
  'WFL': { family: 'LIEN_RELEASE', note: 'withdrawal of federal lien' },
  'PWFL': { family: 'LIEN_RELEASE', partial: true },
  'NAFTL': { family: 'LIEN_RELEASE', note: 'certificate of nonattachment' },
  'RCRFL': { family: 'OTHER', note: 'revocation of a release: reinstates; not itself a lien' },
  'PRCFL': { family: 'OTHER', note: 'partial revocation of a release' },
  'UCC1': { family: 'OTHER', note: 'UCC financing statement: personal property' },
  'INIT': { family: 'OTHER', note: 'initial UCC1: personal property' },
  'INIC': { family: 'OTHER', note: 'initial co-op UCC1: a lien on co-op shares, personal property' },
  'UCC ADEN': { family: 'OTHER', note: 'co-op addendum' },
  'UCC3': { family: 'OTHER' },
  'AMND': { family: 'OTHER' },
  'ASGN': { family: 'OTHER' },
  'PSGN': { family: 'OTHER' },
  'ASUM': { family: 'OTHER' },
  'BRUP': { family: 'OTHER' },
  'CONT': { family: 'OTHER' },
  'CORP': { family: 'CORRECTION', note: 'UCC 5 correction statement' },
  'RLSE': { family: 'OTHER' },
  'SUBO': { family: 'OTHER' },
  'TERM': { family: 'OTHER' },

  // --- OTHER DOCUMENTS -----------------------------------------------------
  'TLS': { family: 'LIEN', note: 'NYC tax lien sale certificate' },
  'ATL': { family: 'LIEN', note: 'assignment of tax lien' },
  'AMTL': { family: 'LIEN', note: 'amendment of tax lien' },
  'DTL': { family: 'LIEN_RELEASE', note: 'discharge of tax lien' },
  'LOCC': { family: 'LIEN', note: 'lien of common charges' },
  'TOLCC': { family: 'LIEN_RELEASE', note: 'termination of lien of common charges' },
  'RTXL': { family: 'LIEN_RELEASE', note: 'release of estate tax lien' },
  'JUDG': { family: 'OTHER', note: 'judgment: its effect on title is not stated by the index' },
  'RPTT': { family: 'OTHER', note: 'NYC real property transfer tax return: a transfer declaration filed with a deed, never a deed' },
  'RETT': { family: 'OTHER', note: 'NYS real estate transfer tax return' },
  'RPTT&RET': { family: 'OTHER', note: 'both transfer tax returns' },
  'ADEC': { family: 'TITLE_RELATED', note: 'amended condominium declaration' },
  'TERDECL': { family: 'TITLE_RELATED', note: 'termination of condominium declaration' },
  'ZONE': { family: 'TITLE_RELATED', note: 'zoning lot description' },
  'LDMK': { family: 'TITLE_RELATED', note: 'landmark designation' },
  'STP': { family: 'TITLE_RELATED', note: 'street procedure' },
  'MAPS': { family: 'OTHER' },
  'ASSTO': { family: 'LEASE_RELATED', note: 'assignment of lease' },
  'TERL': { family: 'LEASE_RELATED', note: 'termination of lease or memorandum' },
  'CALR': { family: 'LEASE_RELATED', note: 'cancel/terminate assignment of leases and rents' },
  'TL&R': { family: 'LEASE_RELATED', note: 'termination of assignment of leases and rents' },
  'CORR': { family: 'CORRECTION', note: 'office use' },
  'BOND': { family: 'OTHER' },
  'CERT': { family: 'OTHER' },
  'CONS': { family: 'OTHER' },
  'CTOR': { family: 'OTHER', note: 'court order' },
  'DECL': { family: 'OTHER' },
  'ESRM': { family: 'OTHER' },
  'ESTL': { family: 'OTHER' },
  'LIC': { family: 'OTHER' },
  'MERG': { family: 'OTHER' },
  'MISC': { family: 'OTHER' },
  'PAT': { family: 'OTHER', note: 'power of attorney' },
  'RPAT': { family: 'OTHER' },
  'RESO': { family: 'OTHER' },
  'SAGE': { family: 'OTHER' },
  'SMIS': { family: 'OTHER' },
  'TERA': { family: 'OTHER' },
  'TERT': { family: 'OTHER' },
  'WILL': { family: 'OTHER' },
};

export type AcrisClassification = {
  readonly docTypeRaw: string;
  readonly family: InstrumentFamily;
  readonly partial: boolean;
  /** False when the code is not in the map: the family is OTHER and the code is reported. */
  readonly mapped: boolean;
};

/** Exact lookup on the code as published (outer whitespace trimmed). Never inferred from the class. */
export function classifyAcrisDocType(docType: string | null): AcrisClassification {
  const raw = (docType ?? '').trim();
  const entry = ACRIS_DOC_TYPE_FAMILY[raw];
  if (entry === undefined) return { docTypeRaw: raw, family: 'OTHER', partial: false, mapped: false };
  return { docTypeRaw: raw, family: entry.family, partial: entry.partial === true, mapped: true };
}

/** The registry capability a family evidences, when it evidences one. */
export function capabilityOfFamily(family: InstrumentFamily): 'deed' | 'mortgage' | 'mortgage_release' | 'lien' | null {
  switch (family) {
    case 'CONVEYANCE': return 'deed';
    case 'MORTGAGE': case 'MORTGAGE_ASSIGNMENT': return 'mortgage';
    case 'MORTGAGE_RELEASE': return 'mortgage_release';
    case 'LIEN': case 'LIEN_RELEASE': return 'lien';
    default: return null;
  }
}

/**
 * What DOC. AMOUNT means for a family. The amount is retained verbatim with
 * this label and never promoted: not a sale price, not a balance.
 */
export function amountSemanticsOf(family: InstrumentFamily): string {
  switch (family) {
    case 'CONVEYANCE': return 'STATED_CONSIDERATION_UNVERIFIED';
    case 'MORTGAGE': return 'PRINCIPAL_STATED_AT_RECORDING';
    case 'MORTGAGE_ASSIGNMENT': return 'AMOUNT_STATED_ON_ASSIGNMENT';
    case 'MORTGAGE_RELEASE': return 'AMOUNT_STATED_ON_RELEASE';
    case 'LIEN': return 'LIEN_AMOUNT_STATED_AT_RECORDING';
    default: return 'AMOUNT_STATED_ON_DOCUMENT';
  }
}

export type AcrisPartyRole = 'GRANTOR' | 'GRANTEE' | 'MORTGAGOR' | 'MORTGAGEE' | 'ASSIGNOR' | 'ASSIGNEE' | 'OTHER';

/**
 * Party roles by DOCUMENT TYPE, as the publisher's Control Codes label PARTY 1
 * and PARTY 2 of that type. Not by family: within one family the labels
 * differ. MMTG (mortgage spreader) names the MORTGAGEE/LENDER as party 1, and
 * REL and PREL say only "PARTY 1/PARTY 2". A family-wide rule called those
 * lenders mortgagors and asserted roles the publisher does not state. Only
 * types whose labels name a role are listed. Every other type, and every
 * party 3, is OTHER, with the raw PARTY TYPE kept beside it. A test checks
 * this table against every code in the pinned Control Codes
 * (`reference/nyc-acris/control-codes.json`).
 */
export const ACRIS_PARTY_ROLES: Readonly<Record<string, readonly [AcrisPartyRole, AcrisPartyRole]>> = {
  'DEED': ['GRANTOR', 'GRANTEE'],
  'DEEDO': ['GRANTOR', 'GRANTEE'],
  'DEEDP': ['GRANTOR', 'GRANTEE'],
  'DEED, RC': ['GRANTOR', 'GRANTEE'],
  'DEED, LE': ['GRANTOR', 'GRANTEE'],
  'DEED, TS': ['GRANTOR', 'GRANTEE'],
  'CONDEED': ['GRANTOR', 'GRANTEE'],
  'REIT': ['GRANTOR', 'GRANTEE'],
  'MTGE': ['MORTGAGOR', 'MORTGAGEE'],
  'CMTG': ['MORTGAGOR', 'MORTGAGEE'],
  'M&CON': ['MORTGAGOR', 'MORTGAGEE'],
  'SMTG': ['MORTGAGOR', 'MORTGAGEE'],
  'MMTG': ['MORTGAGEE', 'OTHER'],
  'SAT': ['MORTGAGOR', 'MORTGAGEE'],
  'PSAT': ['MORTGAGOR', 'MORTGAGEE'],
  'CERR': ['MORTGAGOR', 'MORTGAGEE'],
  'ASST': ['ASSIGNOR', 'ASSIGNEE'],
};

/** Party role for a document type and ACRIS PARTY TYPE (1, 2, 3); OTHER when the publisher names none. */
export function partyRoleOf(docType: string | null, partyType: string): AcrisPartyRole {
  const roles = docType === null ? undefined : ACRIS_PARTY_ROLES[docType.trim()];
  if (roles === undefined) return 'OTHER';
  const t = partyType.trim();
  return t === '1' ? roles[0] : t === '2' ? roles[1] : 'OTHER';
}
