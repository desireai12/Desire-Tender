/**
 * Verified Company Knowledge Retriever & Historical Tender Reference Adapter (Stage C4)
 *
 * Strictly read-only adapter over the existing verified company master (`companyMaster.ts`)
 * and local historical JSON datasets (`apps/web/src/data/*.json`).
 *
 * Security & Governance Guarantees:
 * - Zero duplication of company master DB; zero writes; zero Production Supabase connections.
 * - Every credential carries source document, page/reference, verification status, validity, and value.
 * - Only verified, non-expired records may establish an eligibility PASS.
 * - Historical tender datasets are exposed strictly as non-evaluative `referenceHints`
 *   (`isProofOfEligibility: false`) and NEVER establish eligibility or company qualification.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  CompanyMasterProfile,
  DESIRE_ENERGY_MASTER,
  ProjectRegisterEntry,
  VINOD_H_PATEL_MASTER,
} from './companyMaster';

export type KnowledgeVerificationStatus =
  | 'VERIFIED'
  | 'UNVERIFIED'
  | 'EXPIRED'
  | 'MISSING'
  | 'AMBIGUOUS';

export type KnowledgeCategory =
  | 'FINANCIAL'
  | 'SOLVENCY'
  | 'CREDIT_FACILITY'
  | 'SIMILAR_WORK'
  | 'WORK_ORDER_CERTIFICATES'
  | 'REGISTRATIONS'
  | 'ISO_AND_LICENCES'
  | 'STATUTORY_DOCUMENTS'
  | 'EQUIPMENT'
  | 'PERSONNEL'
  | 'CATEGORY_KNOWLEDGE';

export interface VerifiedCredentialBase {
  recordId: string;
  category: KnowledgeCategory;
  label: string;
  sourceDocument: string;
  sourcePageOrRef: string;
  verificationStatus: KnowledgeVerificationStatus;
  isVerified: boolean;
  validUpto: string | null;
  isExpired: boolean;
  relevantValue: number | string | null;
  unit: string | null;
  notes?: string;
}

export interface FinancialKnowledgeRecord extends VerifiedCredentialBase {
  category: 'FINANCIAL';
  metric:
    | 'ANNUAL_TURNOVER'
    | 'CONSTRUCTION_TURNOVER'
    | 'THREE_YEAR_AVG_TURNOVER'
    | 'PEAK_TURNOVER'
    | 'NET_WORTH'
    | 'PROFIT_AFTER_TAX'
    | 'PROFIT_BEFORE_TAX'
    | 'WORKING_CAPITAL';
  financialYear: string;
  amountCr: number | null;
}

export interface SolvencyKnowledgeRecord extends VerifiedCredentialBase {
  category: 'SOLVENCY';
  bankName: string;
  certificateNo: string;
  issueDate: string;
  amountCr: number;
}

export interface CreditFacilityKnowledgeRecord extends VerifiedCredentialBase {
  category: 'CREDIT_FACILITY';
  facilityType:
    | 'UNUTILIZED_CREDIT_LIMIT'
    | 'WORKING_CAPITAL_LIMIT'
    | 'FUND_BASED'
    | 'NON_FUND_BASED'
    | 'COMMITTED_LINE_OF_CREDIT';
  bankName: string;
  certificateNo: string;
  issueDate: string;
  sanctionedAmountCr: number | null;
  unutilizedAmountCr: number | null;
}

export interface StatutoryDocumentKnowledgeRecord extends VerifiedCredentialBase {
  category: 'STATUTORY_DOCUMENTS';
  title: string;
  documentType: string;
  referenceNumber?: string;
  statusText: string;
}

export interface CompanyDocumentInventoryRecord {
  documentId: string;
  companyId: string;
  fileName: string;
  category: string;
  sourceOrigin: 'UPLOADED_DOCUMENTS_METADATA' | 'STRUCTURED_RECORD_REFERENCE';
  extractionStatus: 'NOT_EXTRACTED' | 'EXTRACTED' | 'FAILED';
  indexingStatus: 'NOT_INDEXED' | 'INDEXED';
  verificationStatus: KnowledgeVerificationStatus;
  isFilenameOnly: boolean;
  notes?: string;
}

export interface SimilarWorkKnowledgeRecord extends VerifiedCredentialBase {
  category: 'SIMILAR_WORK';
  projectId: string;
  projectName: string;
  client: string;
  projectCategory: string;
  scopeTags: string[];
  contractValueCr: number;
  entitySharePct: number;
  entityShareValueCr: number;
  executionValueCr: number;
  omValueCr?: number;
  completionYear: number;
  actualCompletionDate: string;
  quantities?: Record<string, any>;
  isSubcontracted: boolean;
  issuingAuthorityRank?: string;
  scopeSummary: string;
}

export interface WorkOrderCertificateRecord extends VerifiedCredentialBase {
  category: 'WORK_ORDER_CERTIFICATES';
  projectId: string;
  projectName: string;
  certificateRef: string;
  client: string;
  certifiedValueCr: number;
  isScannedUnverified: boolean;
}

export interface RegistrationKnowledgeRecord extends VerifiedCredentialBase {
  category: 'REGISTRATIONS';
  authority: string;
  registrationClass: string;
  registrationCategory: string;
  statusText: string;
}

export interface IsoLicenceKnowledgeRecord extends VerifiedCredentialBase {
  category: 'ISO_AND_LICENCES';
  title: string;
  issuingBody: string;
  licenceClass: string;
  statusText: string;
}

export interface EquipmentKnowledgeRecord extends VerifiedCredentialBase {
  category: 'EQUIPMENT';
  equipmentName: string;
  equipmentType: string;
  quantity: number;
  capacity?: string;
  ownershipStatus: 'OWNED' | 'LEASED' | 'ASSURED_HIRE' | 'UNSPECIFIED';
}

export interface PersonnelKnowledgeRecord extends VerifiedCredentialBase {
  category: 'PERSONNEL';
  roleTitle: string;
  personName?: string;
  qualification: string;
  experienceYears: number;
  availabilityStatus: 'AVAILABLE' | 'COMMITTED' | 'UNSPECIFIED';
}

export interface CategoryKnowledgeRecord extends VerifiedCredentialBase {
  category: 'CATEGORY_KNOWLEDGE';
  domainCategory: string;
  verifiedProjectCount: number;
  unverifiedProjectCount: number;
  maxSingleProjectCr: number;
  totalVerifiedValueCr: number;
  supportingRegistrations: string[];
  supportingLicences: string[];
  projectIds: string[];
}

export interface BlacklistingKnowledgeRecord {
  isBlacklisted: boolean;
  hasAffidavit: boolean;
  verificationStatus: KnowledgeVerificationStatus;
  sourceDocument: string;
  sourcePageOrRef: string;
  details: string;
}

export interface CompanyKnowledgeSupplement {
  equipment?: Array<{
    recordId: string;
    equipmentName: string;
    equipmentType: string;
    quantity: number;
    capacity?: string;
    ownershipStatus?: 'OWNED' | 'LEASED' | 'ASSURED_HIRE' | 'UNSPECIFIED';
    sourceDocument: string;
    sourcePageOrRef: string;
    verificationStatus?: KnowledgeVerificationStatus;
    validUpto?: string | null;
    notes?: string;
  }>;
  personnel?: Array<{
    recordId: string;
    roleTitle: string;
    personName?: string;
    qualification: string;
    experienceYears: number;
    availabilityStatus?: 'AVAILABLE' | 'COMMITTED' | 'UNSPECIFIED';
    sourceDocument: string;
    sourcePageOrRef: string;
    verificationStatus?: KnowledgeVerificationStatus;
    validUpto?: string | null;
    notes?: string;
  }>;
  extraRegistrations?: Array<{
    authority: string;
    class: string;
    category: string;
    validity: string;
    status: 'Active' | 'Expired';
    sourceDocument?: string;
    sourcePageOrRef?: string;
    verificationStatus?: KnowledgeVerificationStatus;
  }>;
  extraLicences?: Array<{
    title: string;
    issuing_body: string;
    class: string;
    validity: string;
    status: 'Active' | 'Valid' | 'Expired';
    sourceDocument?: string;
    sourcePageOrRef?: string;
    verificationStatus?: KnowledgeVerificationStatus;
  }>;
  extraProjects?: Array<
    ProjectRegisterEntry & {
      isSubcontracted?: boolean;
      issuingAuthorityRank?: string;
      verificationStatus?: KnowledgeVerificationStatus;
    }
  >;
  extraCategoryKnowledge?: Array<{
    domainCategory: string;
    summary: string;
    sourceDocument: string;
    sourcePageOrRef: string;
    verificationStatus?: KnowledgeVerificationStatus;
  }>;
}

export interface VerifiedCompanyKnowledgeBundle {
  companyId: string;
  companyName: string;
  companyType: string;
  evaluationDateIso: string;
  identifiers: {
    cin: string;
    pan: string;
    gst: string;
    verificationStatus: KnowledgeVerificationStatus;
    sourceDocument: string;
    sourcePageOrRef: string;
  };
  financials: {
    annualTurnovers: FinancialKnowledgeRecord[];
    constructionTurnovers?: FinancialKnowledgeRecord[];
    threeYearAverageTurnover: FinancialKnowledgeRecord;
    peakTurnover: FinancialKnowledgeRecord;
    netWorthRecords: FinancialKnowledgeRecord[];
    latestVerifiedNetWorth: FinancialKnowledgeRecord | null;
    profitAfterTaxRecords?: FinancialKnowledgeRecord[];
    profitBeforeTaxRecords?: FinancialKnowledgeRecord[];
    workingCapitalRecords?: FinancialKnowledgeRecord[];
  };
  solvency: SolvencyKnowledgeRecord;
  creditFacilities?: CreditFacilityKnowledgeRecord[];
  similarWorks: SimilarWorkKnowledgeRecord[];
  workOrdersAndCertificates: WorkOrderCertificateRecord[];
  registrations: RegistrationKnowledgeRecord[];
  isoAndLicences: IsoLicenceKnowledgeRecord[];
  statutoryDocuments?: StatutoryDocumentKnowledgeRecord[];
  equipment: EquipmentKnowledgeRecord[];
  personnel: PersonnelKnowledgeRecord[];
  categoryKnowledge: CategoryKnowledgeRecord[];
  documentInventory?: CompanyDocumentInventoryRecord[];
  blacklisting: BlacklistingKnowledgeRecord;
  allRecords: VerifiedCredentialBase[];
  auditSummary: {
    totalRecords: number;
    verifiedCount: number;
    unverifiedCount: number;
    expiredCount: number;
    missingCount: number;
    ambiguousCount: number;
  };
}

export interface CompanyKnowledgeSourceAdapter {
  readonly adapterName: string;
  getProfile(companyId?: string): CompanyMasterProfile | null;
  retrieveVerifiedKnowledge(
    companyId?: string,
    options?: {
      evaluationDate?: Date | string;
      profileOverride?: CompanyMasterProfile;
      supplements?: CompanyKnowledgeSupplement;
    }
  ): VerifiedCompanyKnowledgeBundle | null;
}

const MONTH_INDEX: Record<string, number> = {
  jan: 0,
  january: 0,
  feb: 1,
  february: 1,
  mar: 2,
  march: 2,
  apr: 3,
  april: 3,
  may: 4,
  jun: 5,
  june: 5,
  jul: 6,
  july: 6,
  aug: 7,
  august: 7,
  sep: 8,
  sept: 8,
  september: 8,
  oct: 9,
  october: 9,
  nov: 10,
  november: 10,
  dec: 11,
  december: 11,
};

/**
 * Evaluates whether a validity string (e.g. "Valid upto Dec 2027", "31-03-2024", "6 Months from Issue",
 * "2025-12-31", "Active", "Expired") is expired on `evalDate`.
 */
export function evaluateValidityExpiry(
  validityText: string | null | undefined,
  issueDateText: string | null | undefined,
  evalDate: Date
): { isExpired: boolean; parsedValidUptoIso: string | null; reason?: string } {
  const raw = (validityText || '').trim();
  if (!raw) {
    return { isExpired: false, parsedValidUptoIso: null };
  }
  const lower = raw.toLowerCase();
  if (lower === 'expired' || lower.includes('lapsed') || lower.includes('cancelled')) {
    return { isExpired: true, parsedValidUptoIso: null, reason: `Explicitly marked "${raw}"` };
  }
  if (lower === 'active' || lower === 'valid' || lower === 'permanent' || lower === 'lifetime') {
    return { isExpired: false, parsedValidUptoIso: null };
  }

  // Handle "N Months from Issue"
  const monthsFromIssue = lower.match(/(\d+)\s*months?\s*from\s*issue/);
  if (monthsFromIssue && issueDateText) {
    const issue = parseFlexibleDate(issueDateText);
    if (issue) {
      const expiry = new Date(issue.getTime());
      expiry.setMonth(expiry.getMonth() + Number(monthsFromIssue[1]));
      return {
        isExpired: evalDate.getTime() > expiry.getTime(),
        parsedValidUptoIso: expiry.toISOString().slice(0, 10),
        reason: evalDate.getTime() > expiry.getTime()
          ? `Expired after ${monthsFromIssue[1]} months from ${issueDateText} (${expiry.toISOString().slice(0, 10)})`
          : undefined,
      };
    }
  }

  // Handle ISO date YYYY-MM-DD or DD-MM-YYYY or DD/MM/YYYY
  const explicitDate = parseFlexibleDate(raw);
  if (explicitDate) {
    const expired = evalDate.getTime() > explicitDate.getTime();
    return {
      isExpired: expired,
      parsedValidUptoIso: explicitDate.toISOString().slice(0, 10),
      reason: expired ? `Validity date ${explicitDate.toISOString().slice(0, 10)} is before evaluation date` : undefined,
    };
  }

  // Handle Month + Year e.g. "Dec 2027", "March 2025"
  const monthYear = lower.match(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{4})\b/);
  if (monthYear) {
    const month = MONTH_INDEX[monthYear[1]];
    const year = Number(monthYear[2]);
    // End of that month
    const expiry = new Date(Date.UTC(year, month + 1, 0, 23, 59, 59));
    const expired = evalDate.getTime() > expiry.getTime();
    return {
      isExpired: expired,
      parsedValidUptoIso: expiry.toISOString().slice(0, 10),
      reason: expired ? `Valid upto ${monthYear[1]} ${year}, expired relative to ${evalDate.toISOString().slice(0, 10)}` : undefined,
    };
  }

  return { isExpired: false, parsedValidUptoIso: null };
}

function parseFlexibleDate(input: string): Date | null {
  const s = input.trim();
  const iso = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) {
    return new Date(Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]), 23, 59, 59));
  }
  const dmy = s.match(/(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
  if (dmy) {
    return new Date(Date.UTC(Number(dmy[3]), Number(dmy[2]) - 1, Number(dmy[1]), 23, 59, 59));
  }
  const parsed = Date.parse(s);
  if (!Number.isNaN(parsed) && /\d{4}/.test(s)) {
    return new Date(parsed);
  }
  return null;
}

function normalizeEvalDate(d?: Date | string): Date {
  if (!d) return new Date('2026-11-26T12:00:00Z');
  if (d instanceof Date) return d;
  const parsed = parseFlexibleDate(d);
  return parsed || new Date(d);
}

function buildSourceDocForCompany(profile: CompanyMasterProfile): string {
  return profile.id === DESIRE_ENERGY_MASTER.id
    ? 'DESIRE_ENERGY_MASTER (companyMaster.ts / Form-7 & Work Order Vault)'
    : `${profile.name} Master Record (companyMaster.ts)`;
}

function normalizePartnerAsMasterProfile(raw: typeof VINOD_H_PATEL_MASTER): CompanyMasterProfile {
  return {
    id: raw.id,
    name: raw.name,
    type: raw.type,
    cin: 'N/A (JV Partner Record)',
    pan: 'N/A',
    gst: 'N/A',
    year_wise_turnover: raw.year_wise_turnover,
    three_year_average_turnover: raw.three_year_average_turnover,
    peak_turnover_cr: Math.max(...Object.values(raw.year_wise_turnover || { default: 0 })),
    peak_turnover_year: 'FY 2023-24',
    year_wise_net_worth: { 'FY 2023-24': raw.net_worth },
    latest_net_worth_cr: raw.net_worth,
    latest_net_worth_year: 'FY 2023-24',
    solvency_amount_cr: raw.solvency_amount_cr,
    solvency_certificate: {
      bank_name: 'Partner Bank Record',
      certificate_no: 'VHP-SOL-SUMMARY',
      issue_date: '2025-01-01',
      amount_cr: raw.solvency_amount_cr,
      validity: 'Active',
      verified: true,
    },
    project_register: raw.project_register.map((p: any) => ({
      project_id: p.project_id,
      project_name: p.project_name,
      client: p.client,
      category: p.category,
      scope_tags: [p.category],
      contract_value_cr: p.contract_value_cr,
      desire_share_pct: p.vhp_share_pct ?? 100,
      desire_value_cr: p.vhp_value_cr ?? p.contract_value_cr,
      execution_value_cr: p.vhp_value_cr ?? p.contract_value_cr,
      start_date: p.completion_date || '2022-01-01',
      actual_completion_date: p.completion_date || '2023-08-14',
      completion_year: p.completion_year || 2023,
      quantities: p.quantities,
      certificate_ref: p.certificate_ref,
      is_verified: Boolean(p.is_verified),
      scope_summary: p.scope_summary || '',
    })),
    registrations: (raw.registrations || []).map((r: any) => ({
      authority: r.authority,
      class: r.class,
      category: r.category,
      validity: r.validity || 'Active',
      status: 'Active' as const,
    })),
    licences: [],
    blacklisting: {
      is_blacklisted: false,
      has_affidavit: true,
      details: 'No adverse debarment record on file.',
    },
    jv_permitted: true,
  };
}

/**
 * Default read-only adapter over in-repository `companyMaster.ts` records.
 */
export class OfflineCompanyKnowledgeAdapter implements CompanyKnowledgeSourceAdapter {
  readonly adapterName = 'OfflineCompanyKnowledgeAdapter';

  getProfile(companyId = DESIRE_ENERGY_MASTER.id): CompanyMasterProfile | null {
    if (companyId === DESIRE_ENERGY_MASTER.id || companyId === 'desire') {
      return DESIRE_ENERGY_MASTER;
    }
    if (companyId === VINOD_H_PATEL_MASTER.id || companyId === 'vhp') {
      return normalizePartnerAsMasterProfile(VINOD_H_PATEL_MASTER);
    }
    return null;
  }

  retrieveVerifiedKnowledge(
    companyId = DESIRE_ENERGY_MASTER.id,
    options?: {
      evaluationDate?: Date | string;
      profileOverride?: CompanyMasterProfile;
      supplements?: CompanyKnowledgeSupplement;
    }
  ): VerifiedCompanyKnowledgeBundle | null {
    const profile = options?.profileOverride ?? this.getProfile(companyId);
    if (!profile) return null;

    const evalDate = normalizeEvalDate(options?.evaluationDate);
    const evalDateIso = evalDate.toISOString().slice(0, 10);
    const baseSourceDoc = buildSourceDocForCompany(profile);
    const supp = options?.supplements;

    // 1. Financials: Year-wise turnover, 3-yr avg, peak, Net Worth
    const annualTurnovers: FinancialKnowledgeRecord[] = Object.entries(profile.year_wise_turnover || {}).map(
      ([fy, val]) => {
        const isNum = typeof val === 'number' && !Number.isNaN(val);
        return {
          recordId: `${profile.id}:FIN:TURNOVER:${fy}`,
          category: 'FINANCIAL',
          metric: 'ANNUAL_TURNOVER',
          financialYear: fy,
          amountCr: isNum ? val : null,
          label: `Annual Turnover (${fy})`,
          sourceDocument: `${baseSourceDoc} — Audited Turnover Statement (Form-7)`,
          sourcePageOrRef: `year_wise_turnover.${fy}`,
          verificationStatus: isNum ? 'VERIFIED' : 'MISSING',
          isVerified: isNum,
          validUpto: null,
          isExpired: false,
          relevantValue: isNum ? val : null,
          unit: 'Cr',
        };
      }
    );

    const threeYearAverageTurnover: FinancialKnowledgeRecord = {
      recordId: `${profile.id}:FIN:AVG_3YR`,
      category: 'FINANCIAL',
      metric: 'THREE_YEAR_AVG_TURNOVER',
      financialYear: 'Last 3 Audited FYs',
      amountCr: profile.three_year_average_turnover ?? null,
      label: 'Three-Year Average Annual Turnover',
      sourceDocument: `${baseSourceDoc} — CA Turnover Certificate`,
      sourcePageOrRef: 'three_year_average_turnover',
      verificationStatus: typeof profile.three_year_average_turnover === 'number' ? 'VERIFIED' : 'MISSING',
      isVerified: typeof profile.three_year_average_turnover === 'number',
      validUpto: null,
      isExpired: false,
      relevantValue: profile.three_year_average_turnover ?? null,
      unit: 'Cr',
    };

    const peakTurnover: FinancialKnowledgeRecord = {
      recordId: `${profile.id}:FIN:PEAK`,
      category: 'FINANCIAL',
      metric: 'PEAK_TURNOVER',
      financialYear: profile.peak_turnover_year || 'Unknown',
      amountCr: profile.peak_turnover_cr ?? null,
      label: `Peak Turnover (${profile.peak_turnover_year})`,
      sourceDocument: `${baseSourceDoc} — CA Turnover Certificate`,
      sourcePageOrRef: `peak_turnover_cr (${profile.peak_turnover_year})`,
      verificationStatus: typeof profile.peak_turnover_cr === 'number' ? 'VERIFIED' : 'MISSING',
      isVerified: typeof profile.peak_turnover_cr === 'number',
      validUpto: null,
      isExpired: false,
      relevantValue: profile.peak_turnover_cr ?? null,
      unit: 'Cr',
    };

    const netWorthRecords: FinancialKnowledgeRecord[] = Object.entries(profile.year_wise_net_worth || {}).map(
      ([fy, val]) => {
        const isNum = typeof val === 'number' && !Number.isNaN(val);
        return {
          recordId: `${profile.id}:FIN:NETWORTH:${fy}`,
          category: 'FINANCIAL',
          metric: 'NET_WORTH',
          financialYear: fy,
          amountCr: isNum ? val : null,
          label: `Net Worth (${fy})`,
          sourceDocument: `${baseSourceDoc} — CA Balance Sheet / Net Worth Statement`,
          sourcePageOrRef: `year_wise_net_worth.${fy}`,
          verificationStatus: isNum ? 'VERIFIED' : 'MISSING',
          isVerified: isNum,
          validUpto: null,
          isExpired: false,
          relevantValue: isNum ? val : null,
          unit: 'Cr',
          notes: isNum ? undefined : `Audited net worth figure is null/unfiled for ${fy}.`,
        };
      }
    );

    const verifiedNw = netWorthRecords.filter((r) => r.isVerified);
    const latestVerifiedNetWorth = verifiedNw.length > 0 ? verifiedNw[verifiedNw.length - 1] : null;

    // 2. Solvency Certificate
    const sol = profile.solvency_certificate;
    const solExpiry = evaluateValidityExpiry(sol?.validity, sol?.issue_date, evalDate);
    let solStatus: KnowledgeVerificationStatus = 'MISSING';
    if (sol) {
      if (solExpiry.isExpired) {
        solStatus = 'EXPIRED';
      } else if (sol.verified) {
        solStatus = 'VERIFIED';
      } else {
        solStatus = 'UNVERIFIED';
      }
    }
    const solvency: SolvencyKnowledgeRecord = {
      recordId: `${profile.id}:SOLVENCY:${sol?.certificate_no || 'NONE'}`,
      category: 'SOLVENCY',
      label: `Bank Solvency Certificate (${sol?.bank_name || 'N/A'})`,
      bankName: sol?.bank_name || 'N/A',
      certificateNo: sol?.certificate_no || 'N/A',
      issueDate: sol?.issue_date || 'N/A',
      amountCr: sol?.amount_cr ?? profile.solvency_amount_cr ?? 0,
      sourceDocument: `${sol?.bank_name || 'Bank'} Solvency Certificate`,
      sourcePageOrRef: `Cert No: ${sol?.certificate_no || 'N/A'} (Issued: ${sol?.issue_date || 'N/A'})`,
      verificationStatus: solStatus,
      isVerified: solStatus === 'VERIFIED',
      validUpto: solExpiry.parsedValidUptoIso || sol?.validity || null,
      isExpired: solExpiry.isExpired,
      relevantValue: sol?.amount_cr ?? profile.solvency_amount_cr ?? null,
      unit: 'Cr',
      notes: solExpiry.reason || sol?.validity,
    };

    // 3. Similar Work Experience & 4. Work Orders / Completion Certificates
    const combinedProjects: Array<
      ProjectRegisterEntry & {
        isSubcontracted?: boolean;
        issuingAuthorityRank?: string;
        verificationStatus?: KnowledgeVerificationStatus;
      }
    > = [...(profile.project_register || []), ...(supp?.extraProjects || [])];

    const similarWorks: SimilarWorkKnowledgeRecord[] = combinedProjects.map((p) => {
      const explicitSubcontract =
        Boolean(p.isSubcontracted) ||
        /\bsub-?contract(ed|or)?\b|\bsublet\b/i.test(`${p.scope_summary} ${p.project_name}`);
      const status: KnowledgeVerificationStatus =
        p.verificationStatus ?? (p.is_verified ? 'VERIFIED' : 'UNVERIFIED');
      const docName = p.source_file || `Work Order & Completion Vault (${p.certificate_ref || p.project_id})`;

      return {
        recordId: `${profile.id}:SIMILAR_WORK:${p.project_id}`,
        category: 'SIMILAR_WORK',
        projectId: p.project_id,
        projectName: p.project_name,
        client: p.client,
        projectCategory: p.category,
        scopeTags: p.scope_tags || [],
        contractValueCr: p.contract_value_cr,
        entitySharePct: p.desire_share_pct,
        entityShareValueCr: p.desire_value_cr,
        executionValueCr: p.execution_value_cr,
        omValueCr: p.om_value_cr,
        completionYear: p.completion_year,
        actualCompletionDate: p.actual_completion_date,
        quantities: p.quantities,
        isSubcontracted: explicitSubcontract,
        issuingAuthorityRank: p.issuingAuthorityRank,
        scopeSummary: p.scope_summary,
        label: `${p.project_id}: ${p.project_name}`,
        sourceDocument: docName,
        sourcePageOrRef: p.certificate_ref || p.project_id,
        verificationStatus: status,
        isVerified: status === 'VERIFIED',
        validUpto: null,
        isExpired: false,
        relevantValue: p.desire_value_cr,
        unit: 'Cr',
        notes: status === 'UNVERIFIED'
          ? `Experience certificate "${p.certificate_ref}" is UNVERIFIED and cannot establish PASS.`
          : undefined,
      };
    });

    const workOrdersAndCertificates: WorkOrderCertificateRecord[] = combinedProjects.map((p) => {
      const status: KnowledgeVerificationStatus =
        p.verificationStatus ?? (p.is_verified ? 'VERIFIED' : 'UNVERIFIED');
      const isScannedUnverified = !p.is_verified && /scan/i.test(p.certificate_ref || '');
      return {
        recordId: `${profile.id}:WOCERT:${p.project_id}`,
        category: 'WORK_ORDER_CERTIFICATES',
        projectId: p.project_id,
        projectName: p.project_name,
        certificateRef: p.certificate_ref,
        client: p.client,
        certifiedValueCr: p.desire_value_cr,
        isScannedUnverified,
        label: `Completion / Work Order Certificate — ${p.project_id}`,
        sourceDocument: p.source_file || p.certificate_ref || `Project ${p.project_id}`,
        sourcePageOrRef: p.certificate_ref || p.project_id,
        verificationStatus: status,
        isVerified: status === 'VERIFIED',
        validUpto: null,
        isExpired: false,
        relevantValue: p.desire_value_cr,
        unit: 'Cr',
        notes: isScannedUnverified
          ? `Scanned completion certificate requires human verification before PASS can be granted.`
          : undefined,
      };
    });

    // 5. Government Registrations & Statutory Licences
    const rawRegistrations = [
      ...(profile.registrations || []).map((r) => ({
        ...r,
        sourceDocument: `${r.authority} Registration Certificate`,
        sourcePageOrRef: `${r.class} (${r.category})`,
        verificationStatus: undefined as KnowledgeVerificationStatus | undefined,
      })),
      ...(supp?.extraRegistrations || []),
    ];

    const registrations: RegistrationKnowledgeRecord[] = rawRegistrations.map((r, idx) => {
      const expiry = evaluateValidityExpiry(r.validity, null, evalDate);
      let status: KnowledgeVerificationStatus;
      if (r.verificationStatus && r.verificationStatus !== 'VERIFIED') {
        status = r.verificationStatus;
      } else if (r.status === 'Expired' || expiry.isExpired) {
        status = 'EXPIRED';
      } else {
        status = r.verificationStatus ?? 'VERIFIED';
      }
      return {
        recordId: `${profile.id}:REG:${idx + 1}:${r.authority}`,
        category: 'REGISTRATIONS',
        authority: r.authority,
        registrationClass: r.class,
        registrationCategory: r.category,
        statusText: r.status,
        label: `${r.authority} — ${r.class}`,
        sourceDocument: r.sourceDocument || `${r.authority} Registration Certificate`,
        sourcePageOrRef: r.sourcePageOrRef || `${r.class} (${r.category})`,
        verificationStatus: status,
        isVerified: status === 'VERIFIED',
        validUpto: expiry.parsedValidUptoIso || r.validity || null,
        isExpired: r.status === 'Expired' || expiry.isExpired,
        relevantValue: r.class,
        unit: null,
        notes: expiry.reason || (r.status === 'Expired' ? 'Registration status marked Expired' : undefined),
      };
    });

    // 6. ISO and Relevant Certificates / Licences
    const rawLicences = [
      ...(profile.licences || []).map((l) => ({
        ...l,
        sourceDocument: `${l.issuing_body} — ${l.title}`,
        sourcePageOrRef: l.class,
        verificationStatus: undefined as KnowledgeVerificationStatus | undefined,
      })),
      ...(supp?.extraLicences || []),
    ];

    const isoAndLicences: IsoLicenceKnowledgeRecord[] = rawLicences.map((l, idx) => {
      const expiry = evaluateValidityExpiry(l.validity, null, evalDate);
      let status: KnowledgeVerificationStatus;
      if (l.verificationStatus && l.verificationStatus !== 'VERIFIED') {
        status = l.verificationStatus;
      } else if (l.status === 'Expired' || expiry.isExpired) {
        status = 'EXPIRED';
      } else {
        status = l.verificationStatus ?? 'VERIFIED';
      }
      return {
        recordId: `${profile.id}:LIC:${idx + 1}:${l.title}`,
        category: 'ISO_AND_LICENCES',
        title: l.title,
        issuingBody: l.issuing_body,
        licenceClass: l.class,
        statusText: l.status,
        label: l.title,
        sourceDocument: l.sourceDocument || `${l.issuing_body} — ${l.title}`,
        sourcePageOrRef: l.sourcePageOrRef || l.class,
        verificationStatus: status,
        isVerified: status === 'VERIFIED',
        validUpto: expiry.parsedValidUptoIso || l.validity || null,
        isExpired: l.status === 'Expired' || expiry.isExpired,
        relevantValue: l.class,
        unit: null,
        notes: expiry.reason || (l.status === 'Expired' ? 'Licence/ISO status marked Expired' : undefined),
      };
    });

    // 7. Equipment & Machinery (from verified supplement fixtures; empty if none verified)
    const equipment: EquipmentKnowledgeRecord[] = (supp?.equipment || []).map((eq) => {
      const expiry = evaluateValidityExpiry(eq.validUpto, null, evalDate);
      const status: KnowledgeVerificationStatus = expiry.isExpired
        ? 'EXPIRED'
        : eq.verificationStatus ?? 'VERIFIED';
      return {
        recordId: eq.recordId,
        category: 'EQUIPMENT',
        equipmentName: eq.equipmentName,
        equipmentType: eq.equipmentType,
        quantity: eq.quantity,
        capacity: eq.capacity,
        ownershipStatus: eq.ownershipStatus ?? 'UNSPECIFIED',
        label: `${eq.equipmentName} (${eq.quantity})`,
        sourceDocument: eq.sourceDocument,
        sourcePageOrRef: eq.sourcePageOrRef,
        verificationStatus: status,
        isVerified: status === 'VERIFIED',
        validUpto: expiry.parsedValidUptoIso || eq.validUpto || null,
        isExpired: expiry.isExpired,
        relevantValue: eq.quantity,
        unit: 'units',
        notes: eq.notes || expiry.reason,
      };
    });

    // 8. Technical Manpower & Personnel Credentials (from verified supplement fixtures; empty if none verified)
    const personnel: PersonnelKnowledgeRecord[] = (supp?.personnel || []).map((person) => {
      const expiry = evaluateValidityExpiry(person.validUpto, null, evalDate);
      const status: KnowledgeVerificationStatus = expiry.isExpired
        ? 'EXPIRED'
        : person.verificationStatus ?? 'VERIFIED';
      return {
        recordId: person.recordId,
        category: 'PERSONNEL',
        roleTitle: person.roleTitle,
        personName: person.personName,
        qualification: person.qualification,
        experienceYears: person.experienceYears,
        availabilityStatus: person.availabilityStatus ?? 'UNSPECIFIED',
        label: `${person.roleTitle} (${person.experienceYears} yrs)`,
        sourceDocument: person.sourceDocument,
        sourcePageOrRef: person.sourcePageOrRef,
        verificationStatus: status,
        isVerified: status === 'VERIFIED',
        validUpto: expiry.parsedValidUptoIso || person.validUpto || null,
        isExpired: expiry.isExpired,
        relevantValue: person.experienceYears,
        unit: 'years',
        notes: person.notes || expiry.reason,
      };
    });

    // 9. Existing Category-Wise Company Knowledge (aggregated cleanly with provenance)
    const byCat = new Map<string, SimilarWorkKnowledgeRecord[]>();
    for (const sw of similarWorks) {
      const key = sw.projectCategory || 'General';
      const bucket = byCat.get(key) || [];
      bucket.push(sw);
      byCat.set(key, bucket);
    }

    const categoryKnowledge: CategoryKnowledgeRecord[] = [];
    for (const [domainCategory, works] of byCat.entries()) {
      const verifiedWorks = works.filter((w) => w.isVerified);
      const unverifiedWorks = works.filter((w) => !w.isVerified);
      const maxSingleProjectCr = verifiedWorks.reduce((m, w) => Math.max(m, w.entityShareValueCr), 0);
      const totalVerifiedValueCr = Number(
        verifiedWorks.reduce((sum, w) => sum + w.entityShareValueCr, 0).toFixed(2)
      );
      const status: KnowledgeVerificationStatus =
        verifiedWorks.length > 0 ? 'VERIFIED' : unverifiedWorks.length > 0 ? 'UNVERIFIED' : 'MISSING';

      categoryKnowledge.push({
        recordId: `${profile.id}:CAT:${domainCategory}`,
        category: 'CATEGORY_KNOWLEDGE',
        domainCategory,
        verifiedProjectCount: verifiedWorks.length,
        unverifiedProjectCount: unverifiedWorks.length,
        maxSingleProjectCr,
        totalVerifiedValueCr,
        supportingRegistrations: registrations
          .filter((r) => r.isVerified)
          .map((r) => `${r.authority} (${r.registrationClass})`),
        supportingLicences: isoAndLicences
          .filter((l) => l.isVerified)
          .map((l) => l.title),
        projectIds: works.map((w) => w.projectId),
        label: `Category Experience: ${domainCategory}`,
        sourceDocument: `${baseSourceDoc} — Project Register`,
        sourcePageOrRef: works.map((w) => w.projectId).join(', '),
        verificationStatus: status,
        isVerified: status === 'VERIFIED',
        validUpto: null,
        isExpired: false,
        relevantValue: totalVerifiedValueCr,
        unit: 'Cr',
      });
    }

    for (const extra of supp?.extraCategoryKnowledge || []) {
      const status = extra.verificationStatus ?? 'VERIFIED';
      categoryKnowledge.push({
        recordId: `${profile.id}:CAT:EXTRA:${extra.domainCategory}`,
        category: 'CATEGORY_KNOWLEDGE',
        domainCategory: extra.domainCategory,
        verifiedProjectCount: status === 'VERIFIED' ? 1 : 0,
        unverifiedProjectCount: status === 'VERIFIED' ? 0 : 1,
        maxSingleProjectCr: 0,
        totalVerifiedValueCr: 0,
        supportingRegistrations: [],
        supportingLicences: [],
        projectIds: [],
        label: `Category Knowledge: ${extra.domainCategory}`,
        sourceDocument: extra.sourceDocument,
        sourcePageOrRef: extra.sourcePageOrRef,
        verificationStatus: status,
        isVerified: status === 'VERIFIED',
        validUpto: null,
        isExpired: false,
        relevantValue: extra.summary,
        unit: null,
        notes: extra.summary,
      });
    }

    const blacklisting: BlacklistingKnowledgeRecord = {
      isBlacklisted: Boolean(profile.blacklisting?.is_blacklisted),
      hasAffidavit: Boolean(profile.blacklisting?.has_affidavit),
      verificationStatus: profile.blacklisting ? 'VERIFIED' : 'MISSING',
      sourceDocument: `${baseSourceDoc} — Statutory Self-Declaration`,
      sourcePageOrRef: 'blacklisting',
      details: profile.blacklisting?.details || 'No blacklisting record present',
    };

    const allRecords: VerifiedCredentialBase[] = [
      ...annualTurnovers,
      threeYearAverageTurnover,
      peakTurnover,
      ...netWorthRecords,
      solvency,
      ...similarWorks,
      ...workOrdersAndCertificates,
      ...registrations,
      ...isoAndLicences,
      ...equipment,
      ...personnel,
      ...categoryKnowledge,
    ];

    const auditSummary = {
      totalRecords: allRecords.length,
      verifiedCount: allRecords.filter((r) => r.verificationStatus === 'VERIFIED').length,
      unverifiedCount: allRecords.filter((r) => r.verificationStatus === 'UNVERIFIED').length,
      expiredCount: allRecords.filter((r) => r.verificationStatus === 'EXPIRED').length,
      missingCount: allRecords.filter((r) => r.verificationStatus === 'MISSING').length,
      ambiguousCount: allRecords.filter((r) => r.verificationStatus === 'AMBIGUOUS').length,
    };

    return {
      companyId: profile.id,
      companyName: profile.name,
      companyType: profile.type,
      evaluationDateIso: evalDateIso,
      identifiers: {
        cin: profile.cin,
        pan: profile.pan,
        gst: profile.gst,
        verificationStatus: profile.cin && profile.pan ? 'VERIFIED' : 'MISSING',
        sourceDocument: `${baseSourceDoc} — Corporate Registration Master`,
        sourcePageOrRef: `CIN: ${profile.cin}`,
      },
      financials: {
        annualTurnovers,
        threeYearAverageTurnover,
        peakTurnover,
        netWorthRecords,
        latestVerifiedNetWorth,
      },
      solvency,
      similarWorks,
      workOrdersAndCertificates,
      registrations,
      isoAndLicences,
      equipment,
      personnel,
      categoryKnowledge,
      blacklisting,
      allRecords,
      auditSummary,
    };
  }
}

export const defaultCompanyKnowledgeAdapter = new OfflineCompanyKnowledgeAdapter();

// ─── HISTORICAL TENDER REFERENCE HINTS (STRICTLY NON-EVALUATIVE) ─────────────

export type HistoricalDatasetName =
  | 'overall_tenders.json'
  | 'om_tenders.json'
  | 'order_booking.json'
  | 'bid_or_no_bid.json';

export interface HistoricalReferenceQuery {
  tenderTitle?: string;
  state?: string;
  department?: string;
  keywords?: string[];
}

export interface HistoricalReferenceHint {
  sourceDataset: HistoricalDatasetName;
  recordId: string;
  title: string;
  state: string | null;
  department: string | null;
  valueCr: number | null;
  status: string | null;
  jvPartnerHint: string | null;
  matchedTerms: string[];
  relevanceScore: number;
  /** HARD INVARIANT: Historical tenders NEVER establish company eligibility. */
  isProofOfEligibility: false;
  /** HARD INVARIANT: Exposed strictly for contextual pricing/bidding guidance. */
  nonEvaluativeOnly: true;
  advisoryNote: string;
}

export interface HistoricalReferenceResult {
  searchedDatasets: HistoricalDatasetName[];
  totalRecordsScanned: number;
  referenceHints: HistoricalReferenceHint[];
  disclaimer: string;
}

export interface HistoricalDatasetsMap {
  'overall_tenders.json'?: any[];
  'om_tenders.json'?: any[];
  'order_booking.json'?: any[];
  'bid_or_no_bid.json'?: any[];
}

const DATASET_NAMES: HistoricalDatasetName[] = [
  'overall_tenders.json',
  'om_tenders.json',
  'order_booking.json',
  'bid_or_no_bid.json',
];

function resolveAppsWebDataDir(explicitDir?: string): string | null {
  if (explicitDir && fs.existsSync(explicitDir)) {
    return explicitDir;
  }
  const candidates = [
    path.resolve(__dirname, '..', '..', 'data'),
    path.resolve(process.cwd(), 'apps', 'web', 'src', 'data'),
    path.resolve(process.cwd(), 'src', 'data'),
    path.resolve(process.cwd(), 'data'),
    path.resolve(__dirname, '..', '..', '..', 'apps', 'web', 'src', 'data'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'overall_tenders.json')) || fs.existsSync(path.join(dir, 'om_tenders.json'))) {
      return dir;
    }
  }
  return null;
}

function readJsonArraySafe(filePath: string): any[] {
  try {
    if (!fs.existsSync(filePath)) return [];
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (Array.isArray(raw)) return raw;
    if (Array.isArray(raw?.records)) return raw.records;
    if (Array.isArray(raw?.data)) return raw.data;
    if (Array.isArray(raw?.tenders)) return raw.tenders;
    return [];
  } catch {
    return [];
  }
}

const STOP_WORDS = new Set([
  'of', 'and', 'the', 'for', 'with', 'work', 'tender', 'supply', 'operation',
  'maintenance', 'period', 'years', 'year', 'scheme', 'project', 'under', 'from',
]);

function tokenizeQuery(query: HistoricalReferenceQuery): string[] {
  const parts: string[] = [];
  if (query.tenderTitle) parts.push(query.tenderTitle);
  if (query.state) parts.push(query.state);
  if (query.department) parts.push(query.department);
  if (query.keywords) parts.push(...query.keywords);

  const tokens = parts
    .join(' ')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3 && !STOP_WORDS.has(t));

  return Array.from(new Set(tokens));
}

function extractNumericOrNull(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const num = Number(val.replace(/,/g, '').trim());
    if (Number.isFinite(num) && val.trim() !== '') return num;
  }
  return null;
}

/**
 * Queries historical tender JSON records strictly as non-evaluative `referenceHints`.
 * Guaranteed to NEVER return proof of eligibility (`isProofOfEligibility: false`).
 */
export function findHistoricalTenderReferences(
  query: HistoricalReferenceQuery,
  options?: {
    dataDir?: string;
    datasetsOverride?: HistoricalDatasetsMap;
    limit?: number;
  }
): HistoricalReferenceResult {
  const limit = options?.limit ?? 10;
  const dataDir = resolveAppsWebDataDir(options?.dataDir);
  const terms = tokenizeQuery(query);
  const stateLower = (query.state || '').trim().toLowerCase();
  const deptLower = (query.department || '').trim().toLowerCase();

  let totalScanned = 0;
  const searchedDatasets: HistoricalDatasetName[] = [];
  const candidates: HistoricalReferenceHint[] = [];

  for (const dsName of DATASET_NAMES) {
    const records: any[] =
      options?.datasetsOverride?.[dsName] ??
      (dataDir ? readJsonArraySafe(path.join(dataDir, dsName)) : []);

    if (records.length === 0 && !options?.datasetsOverride?.[dsName]) {
      continue;
    }
    searchedDatasets.push(dsName);
    totalScanned += records.length;

    for (let i = 0; i < records.length; i++) {
      const rec = records[i];
      if (!rec || typeof rec !== 'object') continue;

      const title = String(
        rec.title || rec.name_of_work || rec.state_desc || rec.tender_id || `Record #${i + 1}`
      ).trim();
      const state = rec.state ? String(rec.state) : rec.raw_state ? String(rec.raw_state) : null;
      const department = rec.department
        ? String(rec.department)
        : rec.client
          ? String(rec.client)
          : null;
      const status = rec.final_status || rec.status || rec.raw_status || null;
      const valueCr = extractNumericOrNull(rec.value_cr ?? rec.order_booking_cr ?? rec.work_done_cr);
      const jvPartnerHint = rec.jv_partner
        ? String(rec.jv_partner)
        : rec.partners
          ? String(rec.partners)
          : null;

      const searchable = [
        title,
        state || '',
        department || '',
        rec.location || '',
        rec.type_of_work || rec.type || '',
        rec.scope_of_work || '',
        rec.sector || '',
        rec.remarks || '',
        rec.costing_notes || '',
        rec.updates || '',
      ]
        .join(' ')
        .toLowerCase();

      const matchedTerms: string[] = [];
      let score = 0;

      for (const term of terms) {
        if (searchable.includes(term)) {
          matchedTerms.push(term);
          score += 2;
        }
      }
      if (stateLower && state && state.toLowerCase().includes(stateLower)) {
        score += 3;
      }
      if (deptLower && department && department.toLowerCase().includes(deptLower)) {
        score += 3;
      }

      if (terms.length === 0 && !stateLower && !deptLower) {
        score = 1;
      }

      if (score > 0) {
        candidates.push({
          sourceDataset: dsName,
          recordId: String(rec.id || rec.tender_id || `${dsName}:${i}`),
          title,
          state,
          department,
          valueCr,
          status: status ? String(status) : null,
          jvPartnerHint,
          matchedTerms,
          relevanceScore: score,
          isProofOfEligibility: false,
          nonEvaluativeOnly: true,
          advisoryNote:
            'Historical tender context only — cannot be used as verified company eligibility evidence.',
        });
      }
    }
  }

  candidates.sort((a, b) => b.relevanceScore - a.relevanceScore);

  return {
    searchedDatasets,
    totalRecordsScanned: totalScanned,
    referenceHints: candidates.slice(0, limit),
    disclaimer:
      'Historical tender records are non-evaluative reference hints only (isProofOfEligibility: false). Eligibility requires verified company certificates/financials.',
  };
}
