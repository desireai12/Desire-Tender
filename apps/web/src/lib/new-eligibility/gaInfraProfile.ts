/**
 * Phase GA-Infra-02 — Verified GA Infra Company Profile & Historical JV Partner Registry
 *
 * Strictly isolated from `DESIRE_ENERGY_MASTER` (`companyMaster.ts`).
 * Every financial, technical, project, solvency, and JV relationship fact is backed
 * by exact source filename and PDF page number from the eight user-verified PDFs.
 *
 * Governance & Isolation Guarantees:
 * - Zero modifications to `DESIRE_ENERGY_MASTER` or existing Desire Energy records.
 * - Zero Desire Energy projects, financials, or identifiers in GA Infra records.
 * - Zero GA Infra financials or projects transferred into any JV partner profile.
 * - Missing or unverified fields strictly remain `MISSING` / `UNVERIFIED` (never fabricated).
 * - Internal document inconsistencies (e.g., Ramganj-Mandi "completed solely" vs "Work in Progress",
 *   Mahauri 60:40 original share vs subsequent sole execution approval) are preserved transparently
 *   as review notes rather than silently reconciled.
 */

import type { CompanyMasterProfile, ProjectRegisterEntry } from './companyMaster';
import type { PublicCompanyDbRow } from './publicCompaniesKnowledgeAdapter';
import {
  evaluateValidityExpiry,
  type FinancialKnowledgeRecord,
  type KnowledgeVerificationStatus,
  type SimilarWorkKnowledgeRecord,
  type SolvencyKnowledgeRecord,
  type VerifiedCompanyKnowledgeBundle,
  type VerifiedCredentialBase,
  type WorkOrderCertificateRecord,
} from './verifiedCompanyKnowledge';

export const GA_INFRA_COMPANY_ID = 'comp-ga-infra-01' as const;
export const DESIRE_ENERGY_COMPANY_ID = 'comp-desire-01' as const;

export interface ProvenanceMetadata {
  sourceFile: string;
  sourcePage: string;
  originalValue: string;
  normalizedValue: string | number | null;
  verificationStatus: KnowledgeVerificationStatus;
  reviewNotes?: string;
}

export interface GaInfraYearlyFinancialStatement {
  financialYear: string;
  accountingStandard: 'INDIAN_GAAP' | 'IND_AS';
  totalAssetsLakhs: number;
  totalLiabilitiesLakhs: number;
  netWorthLakhs: number;
  netWorthCr: number;
  currentAssetsLakhs: number;
  currentLiabilitiesLakhs: number;
  workingCapitalLakhs: number;
  workingCapitalCr: number;
  pbtLakhs: number;
  patLakhs: number;
  annualTurnoverLakhs: number;
  annualTurnoverCr: number;
  constructionTurnoverLakhs: number;
  constructionTurnoverCr: number;
  provenance: ProvenanceMetadata;
}

export interface GaInfraProjectProvenanceRecord extends ProjectRegisterEntry {
  sourcePage: string;
  completionStatus: 'COMPLETED' | 'WORK_IN_PROGRESS_DISCREPANCY';
  hasJvRelationship: boolean;
  jvEntityName: string | null;
  projectConcessionaireId?: string | null;
  jvPartnerCompanyId: string | null;
  documentedGaInfraSharePct: number | null;
  documentedPartnerSharePct: number | null;
  executionAttribution: string;
  soleExecutionClaimed: boolean;
  originalContractValueCr: number;
  revisedContractValueCr?: number | null;
  completedValueCr: number;
  omDurationYears: number | null;
  dlpSummary: string | null;
  reviewNotes?: string;
}

export interface HistoricalJvRelationshipRecord {
  relationshipId: string;
  primaryCompanyId: string;
  primaryCompanyName: string;
  partnerCompanyId: string;
  partnerCompanyName: string;
  jvEntityName: string;
  projectConcessionaireId: string | null;
  projectConcessionaireName: string | null;
  projectId: string;
  projectName: string;
  primarySharePct: number | null;
  partnerSharePct: number | null;
  shareholdingEstablished: boolean;
  executionAttribution: string;
  relationshipType: 'JV_CONSORTIUM' | 'SPV_CONCESSIONAIRE_EQUITY';
  sourceFile: string;
  sourcePage: string;
  verificationStatus: KnowledgeVerificationStatus;
  reviewNotes?: string;
}

export interface DocumentedPartnerProfileRecord {
  id: string;
  name: string;
  shortName: string;
  entityRole: 'JV_PARTNER' | 'PROJECT_CONCESSIONAIRE_SPV';
  associatedPrimaryCompanyId: string;
  registeredAddress: string | null;
  authorizedSignatory: string | null;
  cin: string | null;
  pan: string | null;
  gst: string | null;
  turnoverStatus: 'MISSING';
  netWorthStatus: 'MISSING';
  solvencyStatus: 'MISSING';
  projectRegisterStatus: 'MISSING';
  registrationsStatus: 'MISSING';
  personnelStatus: 'MISSING';
  documentedRelationships: string[];
  equityStructureSummary?: string;
  sourceFile: string;
  sourcePage: string;
  verificationStatus: 'VERIFIED_PARTICIPATION_ONLY';
  missingFields: string[];
  reviewNotes: string;
}

export interface MissingInformationEntry {
  entityId: string;
  entityName: string;
  category:
    | 'IDENTIFIERS'
    | 'FINANCIALS'
    | 'SOLVENCY'
    | 'REGISTRATIONS'
    | 'LICENCES'
    | 'PERSONNEL'
    | 'EQUIPMENT'
    | 'BLACKLISTING'
    | 'JV_SHAREHOLDING'
    | 'PROJECT_REGISTER';
  missingItem: string;
  status: 'MISSING' | 'UNVERIFIED' | 'AMBIGUOUS';
  impact: string;
}

// ─── 1. GA INFRA 7-YEAR AUDITED FINANCIALS (CA Certiifcate_2025-26.pdf, p. 1) ───

export const GA_INFRA_CA_CERTIFICATE_META = {
  sourceFile: 'CA Certiifcate_2025-26.pdf',
  sourcePage: 'Page 1',
  caFirm: 'S K Patodia & Associates LLP, Chartered Accountants',
  frn: '112723W / W100962',
  partnerName: 'Dhiraj Lalpuria',
  membershipNo: '146268',
  udin: '26146268WBJCDN9257',
  place: 'Mumbai',
  certificateDate: '2026-07-01',
  basis: 'Standalone Financial Statements',
  reviewNotes:
    'FY 2019-20 to FY 2022-23 Net Worth calculated per Indian GAAP excluding Revaluation Reserve (hence printed Net Worth differs slightly from raw Total Assets minus Total Liabilities). FY 2023-24 onwards prepared under IND AS (Ind AS 101 adjustments). Certificate date and digital signature timestamp are 01 July 2026; preserved verbatim without alteration.',
} as const;

export const GA_INFRA_FINANCIAL_STATEMENTS: GaInfraYearlyFinancialStatement[] = [
  {
    financialYear: 'FY 2019-20',
    accountingStandard: 'INDIAN_GAAP',
    totalAssetsLakhs: 12537.11,
    totalLiabilitiesLakhs: 5911.95,
    netWorthLakhs: 6416.94,
    netWorthCr: 64.17,
    currentAssetsLakhs: 9354.58,
    currentLiabilitiesLakhs: 4997.35,
    workingCapitalLakhs: 4357.23,
    workingCapitalCr: 43.57,
    pbtLakhs: 1724.99,
    patLakhs: 1245.80,
    annualTurnoverLakhs: 20364.52,
    annualTurnoverCr: 203.65,
    constructionTurnoverLakhs: 20227.44,
    constructionTurnoverCr: 202.27,
    provenance: {
      sourceFile: 'CA Certiifcate_2025-26.pdf',
      sourcePage: 'Page 1',
      originalValue:
        'Annual Turnover: 20,364.52 Lakhs; Construction Turnover: 20,227.44 Lakhs; Net Worth: 6,416.94 Lakhs; Working Capital: 4,357.23 Lakhs',
      normalizedValue: 203.65,
      verificationStatus: 'VERIFIED',
      reviewNotes: 'Net Worth per Indian GAAP excluding Revaluation Reserve (TA 12,537.11 - TL 5,911.95 = 6,625.16 vs certified NW 6,416.94 Lakhs).',
    },
  },
  {
    financialYear: 'FY 2020-21',
    accountingStandard: 'INDIAN_GAAP',
    totalAssetsLakhs: 17658.62,
    totalLiabilitiesLakhs: 7871.86,
    netWorthLakhs: 9578.54,
    netWorthCr: 95.79,
    currentAssetsLakhs: 12214.95,
    currentLiabilitiesLakhs: 7871.86,
    workingCapitalLakhs: 4343.09,
    workingCapitalCr: 43.43,
    pbtLakhs: 2242.41,
    patLakhs: 1663.98,
    annualTurnoverLakhs: 27202.45,
    annualTurnoverCr: 272.02,
    constructionTurnoverLakhs: 27111.60,
    constructionTurnoverCr: 271.12,
    provenance: {
      sourceFile: 'CA Certiifcate_2025-26.pdf',
      sourcePage: 'Page 1',
      originalValue:
        'Annual Turnover: 27,202.45 Lakhs; Construction Turnover: 27,111.60 Lakhs; Net Worth: 9,578.54 Lakhs; Working Capital: 4,343.09 Lakhs',
      normalizedValue: 272.02,
      verificationStatus: 'VERIFIED',
      reviewNotes: 'Net Worth per Indian GAAP excluding Revaluation Reserve.',
    },
  },
  {
    financialYear: 'FY 2021-22',
    accountingStandard: 'INDIAN_GAAP',
    totalAssetsLakhs: 28191.36,
    totalLiabilitiesLakhs: 15720.60,
    netWorthLakhs: 12262.53,
    netWorthCr: 122.63,
    currentAssetsLakhs: 20570.73,
    currentLiabilitiesLakhs: 14023.13,
    workingCapitalLakhs: 6547.61,
    workingCapitalCr: 65.48,
    pbtLakhs: 3550.59,
    patLakhs: 2683.99,
    annualTurnoverLakhs: 39516.95,
    annualTurnoverCr: 395.17,
    constructionTurnoverLakhs: 39316.47,
    constructionTurnoverCr: 393.16,
    provenance: {
      sourceFile: 'CA Certiifcate_2025-26.pdf',
      sourcePage: 'Page 1',
      originalValue:
        'Annual Turnover: 39,516.95 Lakhs; Construction Turnover: 39,316.47 Lakhs; Net Worth: 12,262.53 Lakhs; Working Capital: 6,547.61 Lakhs',
      normalizedValue: 395.17,
      verificationStatus: 'VERIFIED',
      reviewNotes: 'Net Worth per Indian GAAP excluding Revaluation Reserve.',
    },
  },
  {
    financialYear: 'FY 2022-23',
    accountingStandard: 'INDIAN_GAAP',
    totalAssetsLakhs: 55192.43,
    totalLiabilitiesLakhs: 34685.77,
    netWorthLakhs: 20298.44,
    netWorthCr: 202.98,
    currentAssetsLakhs: 44327.64,
    currentLiabilitiesLakhs: 32514.84,
    workingCapitalLakhs: 11812.80,
    workingCapitalCr: 118.13,
    pbtLakhs: 10605.71,
    patLakhs: 7877.77,
    annualTurnoverLakhs: 111417.87,
    annualTurnoverCr: 1114.18,
    constructionTurnoverLakhs: 111075.11,
    constructionTurnoverCr: 1110.75,
    provenance: {
      sourceFile: 'CA Certiifcate_2025-26.pdf',
      sourcePage: 'Page 1',
      originalValue:
        'Annual Turnover: 1,11,417.87 Lakhs; Construction Turnover: 1,11,075.11 Lakhs; Net Worth: 20,298.44 Lakhs; Working Capital: 11,812.80 Lakhs',
      normalizedValue: 1114.18,
      verificationStatus: 'VERIFIED',
      reviewNotes: 'Net Worth per Indian GAAP excluding Revaluation Reserve.',
    },
  },
  {
    financialYear: 'FY 2023-24',
    accountingStandard: 'IND_AS',
    totalAssetsLakhs: 94748.70,
    totalLiabilitiesLakhs: 60210.82,
    netWorthLakhs: 34508.83,
    netWorthCr: 345.09,
    currentAssetsLakhs: 75296.84,
    currentLiabilitiesLakhs: 48630.06,
    workingCapitalLakhs: 26666.78,
    workingCapitalCr: 266.67,
    pbtLakhs: 18834.40,
    patLakhs: 14031.23,
    annualTurnoverLakhs: 179924.74,
    annualTurnoverCr: 1799.25,
    constructionTurnoverLakhs: 179347.13,
    constructionTurnoverCr: 1793.47,
    provenance: {
      sourceFile: 'CA Certiifcate_2025-26.pdf',
      sourcePage: 'Page 1',
      originalValue:
        'Annual Turnover: 1,79,924.74 Lakhs; Construction Turnover: 1,79,347.13 Lakhs; Net Worth: 34,508.83 Lakhs; Working Capital: 26,666.78 Lakhs',
      normalizedValue: 1799.25,
      verificationStatus: 'VERIFIED',
      reviewNotes: 'Prepared under IND AS (Ind AS 101 transition). Peak annual turnover year.',
    },
  },
  {
    financialYear: 'FY 2024-25',
    accountingStandard: 'IND_AS',
    totalAssetsLakhs: 128987.89,
    totalLiabilitiesLakhs: 81476.76,
    netWorthLakhs: 47511.19,
    netWorthCr: 475.11,
    currentAssetsLakhs: 98956.00,
    currentLiabilitiesLakhs: 79599.00,
    workingCapitalLakhs: 19357.00,
    workingCapitalCr: 193.57,
    pbtLakhs: 17703.77,
    patLakhs: 13057.08,
    annualTurnoverLakhs: 164833.93,
    annualTurnoverCr: 1648.34,
    constructionTurnoverLakhs: 162625.31,
    constructionTurnoverCr: 1626.25,
    provenance: {
      sourceFile: 'CA Certiifcate_2025-26.pdf',
      sourcePage: 'Page 1',
      originalValue:
        'Annual Turnover: 1,64,833.93 Lakhs; Construction Turnover: 1,62,625.31 Lakhs; Net Worth: 47,511.19 Lakhs; Working Capital: 19,357.00 Lakhs',
      normalizedValue: 1648.34,
      verificationStatus: 'VERIFIED',
      reviewNotes: 'Prepared under IND AS.',
    },
  },
  {
    financialYear: 'FY 2025-26',
    accountingStandard: 'IND_AS',
    totalAssetsLakhs: 139121.55,
    totalLiabilitiesLakhs: 85387.12,
    netWorthLakhs: 53734.42,
    netWorthCr: 537.34,
    currentAssetsLakhs: 115065.00,
    currentLiabilitiesLakhs: 84080.00,
    workingCapitalLakhs: 30985.00,
    workingCapitalCr: 309.85,
    pbtLakhs: 8537.81,
    patLakhs: 6207.84,
    annualTurnoverLakhs: 109074.85,
    annualTurnoverCr: 1090.75,
    constructionTurnoverLakhs: 105238.27,
    constructionTurnoverCr: 1052.38,
    provenance: {
      sourceFile: 'CA Certiifcate_2025-26.pdf',
      sourcePage: 'Page 1',
      originalValue:
        'Annual Turnover: 1,09,074.85 Lakhs; Construction Turnover: 1,05,238.27 Lakhs; Net Worth: 53,734.42 Lakhs; Working Capital: 30,985.00 Lakhs',
      normalizedValue: 1090.75,
      verificationStatus: 'VERIFIED',
      reviewNotes: 'Prepared under IND AS. Latest audited FY in CA certificate dated 01 July 2026.',
    },
  },
];

// ─── 2. GA INFRA VERIFIED PROJECT REGISTER (6 SUPPLIED CERTIFICATES) ─────────

export const GA_INFRA_PROJECT_REGISTER: GaInfraProjectProvenanceRecord[] = [
  {
    project_id: 'GA-PRJ-01',
    project_name:
      'Rural Water Supply Schemes in Varanasi Zone (235 Tubewells, 227 OHTs, 2,940.95 km HDPE & 11.17 km DI Pipeline, 89,576 HSC, SCADA & 4,318.5 kW Solar) under JJM',
    client: 'Office of Chief Engineer (Varanasi Zone), U.P. Jal Nigam (Rural) / SWSM Lucknow',
    category: 'Rural Water Supply / JJM EPC & 10-Year O&M',
    scope_tags: [
      'water supply',
      'jjm',
      'pipeline',
      'hdpe',
      'di',
      'oht',
      'esr',
      'tubewell',
      'pumping',
      'scada',
      'solar',
      'om',
    ],
    contract_value_cr: 463.33,
    desire_share_pct: 90,
    desire_value_cr: 417.0,
    execution_value_cr: 463.33,
    start_date: '07/01/2022',
    actual_completion_date: '03/2024',
    completion_year: 2024,
    quantities: {
      hdpe_pipe_m: 2940946,
      di_k9_pipe_m: 4420,
      di_k7_pipe_m: 6745,
      tubewells: 235,
      oht_count: 227,
      oht_capacity_kl_range: '50-500 KL',
      household_connections: 89576,
      pump_houses: 231,
      em_flow_meters: 235,
      scada_system: 'PLC/SCADA (Aqualogix)',
      solar_capacity_kw: 4318.5,
    },
    certificate_ref:
      'Cert No. 12/M-10/01 dt 13.01.2026; LOA 3581/W-25 (Varanasi)/2021-22 & 3581-A/W-25 dt 07.01.2022',
    is_verified: true,
    source_file: 'Varanasi Exprience With WO.pdf',
    sourcePage: 'Pages 1-10 (Certificate pp. 1-4; JV MOU dt 10.12.2021 pp. 5-10)',
    jv_partner: 'M/s BABA CONSTRUCTION PRIVATE LIMITED (10%)',
    scope_summary:
      'Survey, design, execution, commissioning & 10-year O&M of rural water supply schemes in Varanasi Zone (water supplied since March 2024).',
    completionStatus: 'COMPLETED',
    hasJvRelationship: true,
    jvEntityName: 'M/s GA Infra - BABA JV',
    jvPartnerCompanyId: 'comp-baba-construction-01',
    documentedGaInfraSharePct: 90,
    documentedPartnerSharePct: 10,
    executionAttribution:
      'Certificate p. 1 explicitly states the work was completed & commissioned solely by GA Infra Pvt. Ltd. on behalf of M/s GA Infra - BABA JV.',
    soleExecutionClaimed: true,
    originalContractValueCr: 463.33,
    completedValueCr: 463.33,
    omDurationYears: 10,
    dlpSummary: '10-year O&M period post-commissioning',
    reviewNotes:
      'JV contractual share is 90% GA Infra (Rs 417.00 Cr) : 10% BABA (Rs 46.33 Cr) per MOU dated 10 Dec 2021 (pp. 5-10), while certificate p. 1 states 100% sole execution by GA Infra (Rs 463.33 Cr). Both figures are preserved; tender-specific share attribution rules govern evaluation.',
  },
  {
    project_id: 'GA-PRJ-02',
    project_name:
      'Jaipur Bisalpur Bulk Water Supply Augmentation (15.025 km MS 500-1200mm & 2.8865 km DI 700mm Pipeline, 13.44 ML RCC CWR, 1,440 kW Submerged Pumps, 33/3.3kV Substation, PLC/SCADA)',
    client: 'Executive Engineer, PHED Project Division-1 (South), Jaipur',
    category: 'Bulk Water Supply Pipeline, CWR, Pumping Machinery & Substation',
    scope_tags: [
      'water supply',
      'pipeline',
      'ms pipe',
      'di',
      'cwr',
      'sump',
      'pumping',
      'substation',
      'scada',
      'solar',
      'om',
    ],
    contract_value_cr: 66.04,
    desire_share_pct: 90,
    desire_value_cr: 56.7,
    execution_value_cr: 63.0,
    om_value_cr: 3.87,
    start_date: '06/10/2022',
    actual_completion_date: '10/06/2024',
    completion_year: 2024,
    quantities: {
      ms_pipe_500_1200mm_m: 15025,
      di_700mm_pipe_m: 2886.5,
      rcc_cwr_ml: 13.44,
      rcc_cwr_kl: 13440,
      submerged_pumps_count: 9,
      submerged_pumps_unit_kw: 160,
      submerged_pumps_total_kw: 1440,
      hsc_pumps_count: 2,
      hsc_pumps_unit_kw: 75,
      hsc_pumps_total_kw: 150,
      substation: '33/3.3 KV & 33/0.415 KV + 2x 1600 KVA Transformers',
      scada_system: 'PLC/SCADA',
      solar_capacity_kw: 100,
    },
    certificate_ref:
      'RajKaj Ref No. 10535211 signed 19.09.2024; WO ACE/PHED/Ar.Project/22-23/10587-10593 dt 06.10.2022',
    is_verified: true,
    source_file: 'Jaipur Bisalpur Certiifcate.pdf',
    sourcePage: 'Pages 1-5',
    jv_partner: 'SSG Jaipur (10%)',
    scope_summary:
      'MS/DI bulk pipeline, 13.44 ML RCC CWR, 1,440 kW submerged & 150 kW HSC pumping machinery, 33 kV substation, PLC/SCADA, 100 kW solar, 1 yr DLP + 10 yr O&M.',
    completionStatus: 'COMPLETED',
    hasJvRelationship: true,
    jvEntityName: 'M/s GA INFRA - SSG Jaipur JV',
    jvPartnerCompanyId: 'comp-ssg-jaipur-01',
    documentedGaInfraSharePct: 90,
    documentedPartnerSharePct: 10,
    executionAttribution:
      'Executed under M/s GA INFRA - SSG Jaipur JV (90% GA Infra : 10% SSG Jaipur). Completed cost Rs 62,99,94,605.00 (Rs 63.00 Cr); GA Infra 90% share = Rs 56.70 Cr.',
    soleExecutionClaimed: false,
    originalContractValueCr: 66.04,
    completedValueCr: 63.0,
    omDurationYears: 10,
    dlpSummary: '1 year DLP + 10 years O&M',
  },
  {
    project_id: 'GA-PRJ-03',
    project_name:
      'Ramganj-Mandi Regional Water Supply Scheme (226.85 km Rising Main, 568.87 km HDPE, 12 MLD WTP, 2x 758 kW VT Pumps, 26 RCC ESRs, 42,600 FHTCs, PLC-SCADA)',
    client: 'Executive Engineer, PHED Division Ramganjmandi (DDO 11498)',
    category: 'Regional Water Supply, WTP, Pumping & Distribution',
    scope_tags: [
      'water supply',
      'pipeline',
      'di',
      'ms pipe',
      'rcc',
      'hdpe',
      'wtp',
      'pumping',
      'esr',
      'oht',
      'scada',
      'solar',
      'om',
    ],
    contract_value_cr: 159.43,
    desire_share_pct: 100,
    desire_value_cr: 138.73,
    execution_value_cr: 138.73,
    om_value_cr: 4.97,
    start_date: '23/02/2022',
    actual_completion_date: 'Work in Progress (Extended to 04/02/2025)',
    completion_year: 2025,
    quantities: {
      rising_main_di_ms_rcc_m: 226847,
      di_k9_350_450mm_m: 19891,
      hdpe_pipe_m: 568867,
      vt_pumps_count: 2,
      vt_pumps_unit_kw: 758,
      vt_pumps_unit_hp: 1015,
      vt_pumps_total_kw: 1516,
      rcc_esr_count: 26,
      wtp_capacity_mld: 12,
      fhtc_count: 42600,
      em_flow_meters: 89,
      scada_system: 'PLC-SCADA',
      solar_capacity_kw: 4.4,
    },
    certificate_ref:
      'Cert No. 2440 dt 10/01/2025; LOA ACE/PH/KR/Ar-II/2021-22/14004-19 dt 23.02.2022',
    is_verified: true,
    source_file: 'GA Ramganj-Mandi certificate.pdf',
    sourcePage: 'Pages 1-6',
    jv_partner: 'DARA (Shareholding not stated in certificate)',
    scope_summary:
      'Regional water supply with 12 MLD WTP, 1,516 kW VT pumping machinery, 26 ESRs, 226.85 km rising main, 568.87 km HDPE, 42,600 FHTCs, and 10-year O&M.',
    completionStatus: 'WORK_IN_PROGRESS_DISCREPANCY',
    hasJvRelationship: true,
    jvEntityName: 'M/s GA Infra - DARA JV',
    jvPartnerCompanyId: 'comp-dara-01',
    documentedGaInfraSharePct: null,
    documentedPartnerSharePct: null,
    executionAttribution:
      'Header states "The total work has been completed solely by M/s GA Infra Pvt. Ltd. Jaipur", while the certificate table row "Actual Date of completion" states "Work in Progress" (provisional extended date 04/02/2025).',
    soleExecutionClaimed: true,
    originalContractValueCr: 143.79,
    revisedContractValueCr: 159.43,
    completedValueCr: 138.73,
    omDurationYears: 10,
    dlpSummary: '10-year O&M specified in contract',
    reviewNotes:
      'INTERNAL DOCUMENT INCONSISTENCY PRESERVED (NEEDS_HUMAN_REVIEW): Certificate p. 1 header states work was completed solely by GA Infra Pvt. Ltd., whereas the table lists Actual Date of Completion as "Work in Progress" (extended to 04/02/2025). Additionally, JV shareholding between GA Infra and DARA is NOT established in this certificate.',
  },
  {
    project_id: 'GA-PRJ-04',
    project_name:
      'Mahauri Group of Villages Rural Water Supply Scheme, Mirzapur (8.8 MLD Intake Well + 188.6m Approach Bridge, 8 MLD WTP, 102 OHTs / 18,875 KL, 1,809 km GI/DI/HDPE Pipeline, 98 Tubewells, 82,848 HSCs, SCADA)',
    client: 'Executive Engineer, Divisional Office, U.P. Jal Nigam (Rural), Mirzapur',
    category: 'Multi-Village Water Supply, Intake Well, WTP, OHTs & Pipeline',
    scope_tags: [
      'water supply',
      'intake well',
      'wtp',
      'oht',
      'esr',
      'pipeline',
      'gi',
      'di',
      'hdpe',
      'tubewell',
      'scada',
      'om',
    ],
    contract_value_cr: 299.54,
    desire_share_pct: 100,
    desire_value_cr: 299.54,
    execution_value_cr: 299.54,
    om_value_cr: 37.66,
    start_date: '27/11/2020',
    actual_completion_date: '15/05/2023',
    completion_year: 2023,
    quantities: {
      intake_well_mld: 8.8,
      approach_bridge_m: 188.6,
      wtp_capacity_mld: 8,
      oht_count: 102,
      oht_total_capacity_kl: 18875,
      gi_pipe_m: 149859,
      di_k7_pipe_m: 66293,
      di_k9_pipe_m: 29790,
      hdpe_pipe_m: 1563328,
      tubewells: 98,
      household_connections: 82848,
      scada_system: 'SCADA',
    },
    certificate_ref:
      'Cert No. 568/M-18/02 dt 14/01/2026; LOA 1800/W-17/PMC/(Bid)/2020-21 dt 27.11.2020; Agreement 39/ED/2020-21 dt 11/12/2020; Addendum 5521/W-17/Mahauri-Addendum/2023-24 dt 22/03/2024',
    is_verified: true,
    source_file: 'GA Mahauri Latest Certificate.pdf',
    sourcePage: 'Pages 1-3',
    jv_partner: 'BRCCPL (Original 40% share; later approved for 100% sole execution by GA Infra)',
    scope_summary:
      '8.8 MLD Intake Well with 188.6m bridge, 8 MLD WTP, 102 OHTs (18,875 KL), 1,809 km GI/DI/HDPE pipeline, 98 tubewells, 82,848 HSCs, SCADA, 10-year O&M.',
    completionStatus: 'COMPLETED',
    hasJvRelationship: true,
    jvEntityName: 'M/s GA Infra - BRCCPL (JV)',
    jvPartnerCompanyId: 'comp-brccpl-01',
    documentedGaInfraSharePct: 60,
    documentedPartnerSharePct: 40,
    executionAttribution:
      'Original JV arrangement was 60:40 (GA Infra 60% : BRCCPL 40%); subsequently approved by EE Mirzapur (25/03/2023) and ED SWSM UP (28/03/2023) with Addendum dt 22/03/2024 for 100% sole execution and completion by M/s GA Infra Pvt. Ltd.',
    soleExecutionClaimed: true,
    originalContractValueCr: 255.71,
    revisedContractValueCr: 299.54,
    completedValueCr: 299.54,
    omDurationYears: 10,
    dlpSummary: '10-year O&M post commissioning (15/05/2023)',
    reviewNotes:
      'Original JV share 60:40 (GA Infra 60% = Rs 179.72 Cr on Rs 299.54 Cr) vs documented client-approved sole execution by GA Infra (100% = Rs 299.54 Cr, Addendum 5521/W-17/Mahauri-Addendum/2023-24 dt 22/03/2024). Both preserved transparently.',
  },
  {
    project_id: 'GA-PRJ-05',
    project_name:
      'Muzaffarnagar 64.5 MLD SBR+BNR Sewage Treatment Plants (22 + 10 + 32.5 MLD), 4 SPS, Sewer & DI Rising Main under Namami Gange HAM PPP with 15-Year O&M',
    client: 'Superintending Engineer (Circle Office), U.P. Jal Nigam (Rural), Saharanpur',
    category: 'Sewage Treatment Plant (STP), SPS & 15-Year HAM PPP O&M',
    scope_tags: [
      'stp',
      'sewerage',
      'sbr',
      'bnr',
      'sps',
      'pumping',
      'di',
      'rcc',
      'scada',
      'rtolms',
      'ham',
      'ppp',
      'om',
    ],
    contract_value_cr: 246.4,
    desire_share_pct: 51,
    desire_value_cr: 110.68,
    execution_value_cr: 217.02,
    om_value_cr: 70.4,
    start_date: '2021-22',
    actual_completion_date: '31/03/2024 (22 & 10 MLD) and 30/06/2024 (32.5 MLD)',
    completion_year: 2024,
    quantities: {
      stp_total_capacity_mld: 64.5,
      stp_breakdown_mld: '22 MLD Sahawali + 10 MLD Budhana + 32.5 MLD Kidwai Nagar',
      stp_technology: 'SBR + BNR',
      sps_count: 4,
      sps_capacities_mld: [27, 12, 20, 8.36],
      rcc_np3_sewer_m: 1465,
      di_k9_rising_main_m: 1964,
      scada_system: 'SCADA RTOLMS',
    },
    certificate_ref:
      'Cert No. 138/307/02 dt 11.02.2026; Contract CB no-2/GM-Saharanpur/2021-22',
    is_verified: true,
    source_file: 'GA STP Muzaffarnagar certificate.pdf',
    sourcePage: 'Pages 1-2',
    jv_partner: 'Lahoty Buildcon Limited (49%) via SPV Muzaffarnagar STP Pvt. Ltd.',
    scope_summary:
      '64.5 MLD SBR+BNR STPs, 4 SPS, sewer & DI rising main under HAM PPP; construction completion Rs 217.02 Cr (GA Infra 51% share = Rs 110.68 Cr); 15-year O&M started 01/04/2024 & 01/07/2024.',
    completionStatus: 'COMPLETED',
    hasJvRelationship: true,
    jvEntityName: 'Muzaffarnagar STP Pvt. Ltd. (GA Infra 51% : Lahoty Buildcon Limited 49%)',
    projectConcessionaireId: 'comp-muzaffarnagar-stp-spv-01',
    jvPartnerCompanyId: 'comp-lahoty-buildcon-01',
    documentedGaInfraSharePct: 51,
    documentedPartnerSharePct: 49,
    executionAttribution:
      'Executed through project concessionaire SPV M/s Muzaffarnagar STP Pvt. Ltd. with documented equity/JV shareholding 51% GA Infra Pvt. Ltd. : 49% Lahoty Buildcon Limited.',
    soleExecutionClaimed: false,
    originalContractValueCr: 246.4,
    completedValueCr: 217.02,
    omDurationYears: 15,
    dlpSummary: '15-year O&M started 01/04/2024 (22 & 10 MLD) and 01/07/2024 (32.5 MLD)',
    reviewNotes:
      'Concessionaire SPV Muzaffarnagar STP Pvt. Ltd. is registered separately from participating companies GA Infra Pvt. Ltd. (51%) and Lahoty Buildcon Limited (49%).',
  },
  {
    project_id: 'GA-PRJ-06',
    project_name:
      'Deeg-Nagar Water Supply Project, Bharatpur (340.66 km DI K-7 100-400mm, 1,320.85 km UPVC, 62+ ESRs, 8 CWRs, 9 Pump Houses, 10x 11kV Switchyards, PLC/SCADA)',
    client: 'Executive Engineer (Project) Div. II, PHED Bharatpur, Rajasthan',
    category: 'Regional Water Supply Pipeline, ESRs, CWRs, Pumping & 10-Year O&M',
    scope_tags: [
      'water supply',
      'pipeline',
      'di',
      'upvc',
      'esr',
      'cwr',
      'pumping',
      'switchyard',
      'scada',
      'om',
    ],
    contract_value_cr: 296.09,
    desire_share_pct: 100,
    desire_value_cr: 260.99,
    execution_value_cr: 260.99,
    om_value_cr: 17.7,
    start_date: '26/03/2018',
    actual_completion_date: '31/12/2021',
    completion_year: 2021,
    quantities: {
      di_k7_100_400mm_m: 340663,
      upvc_pipe_m: 1320847,
      earthwork_cum: 1652100,
      rcc_cum: 137130,
      switchyards_11kv: 10,
      esr_count: 62,
      cwr_count: 8,
      pump_houses: 9,
      ultrasonic_flow_meters: 328,
      em_flow_meters: 32,
      scada_system: '62 ESR PLC/SCADA',
    },
    certificate_ref:
      'Cert No. 1465 dt 22/08/2024; Sublet/Substitution Approval CE (Project) PHED Rajasthan dt 26.03.2018 & ACE(P) Bharatpur dt 27.03.2018',
    is_verified: true,
    source_file: 'Signed Deeg Nagar Certiifcate.pdf',
    sourcePage: 'Pages 1-4',
    jv_partner: undefined,
    scope_summary:
      'Substituted contractor execution after PHED approval (26-27 Mar 2018) of Rs 260.99 Cr (out of Rs 296.09 Cr total; Rs 35.10 Cr executed prior to sublet by M/s IVRCL Limited). Completed 31.12.2021; DLP 2022; 10-year O&M from 01.01.2023.',
    completionStatus: 'COMPLETED',
    hasJvRelationship: false,
    jvEntityName: null,
    jvPartnerCompanyId: null,
    documentedGaInfraSharePct: 100,
    documentedPartnerSharePct: null,
    executionAttribution:
      'Original work awarded to M/s IVRCL Limited (18/09/2013); formally sublet/substituted to M/s GA Infra Private Limited with CE (Project) PHED Rajasthan (26.03.2018) & ACE(P) Bharatpur (27.03.2018) approval. NO JV relationship exists.',
    soleExecutionClaimed: true,
    originalContractValueCr: 263.0,
    revisedContractValueCr: 296.09,
    completedValueCr: 260.99,
    omDurationYears: 10,
    dlpSummary: 'DLP 01.01.2022 to 31.12.2022; 10-year O&M started 01.01.2023',
    reviewNotes:
      'Contractor substitution/sublet experience (Rs 260.99 Cr executed by GA Infra after substitution; Rs 35.10 Cr executed by M/s IVRCL Limited prior to sublet). No JV relationship invented. Some tenders apply subcontractor/substitution experience rules — preserve isSubcontracted/substitution provenance.',
  },
];

// ─── 3. GA INFRA INDEPENDENT COMPANY MASTER PROFILE ──────────────────────────

export const GA_INFRA_MASTER: CompanyMasterProfile = {
  id: GA_INFRA_COMPANY_ID,
  name: 'GA INFRA PRIVATE LIMITED',
  type: 'Primary Bidder',
  cin: 'U45400RJ2012PTC045417',
  pan: '', // MISSING in supplied 8 PDFs — never fabricated
  gst: '', // MISSING in supplied 8 PDFs — never fabricated

  year_wise_turnover: {
    'FY 2019-20': 203.65,
    'FY 2020-21': 272.02,
    'FY 2021-22': 395.17,
    'FY 2022-23': 1114.18,
    'FY 2023-24': 1799.25,
    'FY 2024-25': 1648.34,
    'FY 2025-26': 1090.75,
  },
  // Latest 3-year average (FY 2023-24 to FY 2025-26): (1799.2474 + 1648.3393 + 1090.7485) / 3 = 1512.78 Cr
  three_year_average_turnover: 1512.78,
  peak_turnover_cr: 1799.25,
  peak_turnover_year: 'FY 2023-24',

  year_wise_net_worth: {
    'FY 2019-20': 64.17,
    'FY 2020-21': 95.79,
    'FY 2021-22': 122.63,
    'FY 2022-23': 202.98,
    'FY 2023-24': 345.09,
    'FY 2024-25': 475.11,
    'FY 2025-26': 537.34,
  },
  latest_net_worth_cr: 537.34,
  latest_net_worth_year: 'FY 2025-26',

  solvency_amount_cr: 475.11,
  solvency_certificate: {
    bank_name: 'HDFC BANK LTD (Times Square, 10 Central Spine, Vidyadhar Nagar, Jaipur, Rajasthan - 302012)',
    certificate_no: 'NOT PRINTED (Annexure-VII Format; RM: Rohit Sharma, R23534)',
    issue_date: '03/06/2025',
    amount_cr: 475.11,
    validity: 'Not explicitly printed on certificate',
    verified: true,
  },

  project_register: GA_INFRA_PROJECT_REGISTER,
  registrations: [], // MISSING in supplied 8 PDFs — never assumed
  licences: [], // MISSING in supplied 8 PDFs — never assumed
  blacklisting: {
    is_blacklisted: false,
    has_affidavit: false,
    details:
      'MISSING — No non-blacklisting / non-debarment affidavit supplied in the 8 GA Infra source PDFs.',
  },
  jv_permitted: true,
};

export const GA_INFRA_IDENTITY_PROVENANCE = {
  legalName: {
    value: 'GA INFRA PRIVATE LIMITED',
    sourceFile: 'CA Certiifcate_2025-26.pdf',
    sourcePage: 'Page 1',
    verificationStatus: 'VERIFIED' as KnowledgeVerificationStatus,
  },
  cin: {
    value: 'U45400RJ2012PTC045417',
    sourceFile: 'CA Certiifcate_2025-26.pdf',
    sourcePage: 'Page 1',
    verificationStatus: 'VERIFIED' as KnowledgeVerificationStatus,
  },
  registeredAddress: {
    value: 'Plot No. 61, Keshav Nagar, Hawa Sadak, Jaipur, Rajasthan - 302006',
    previousAddress: '402, 4th Floor, Man Upasana, Sardar Patel Marg, C-Scheme, Jaipur',
    sourceFile: 'CA Certiifcate_2025-26.pdf; Signed Deeg Nagar Certiifcate.pdf; GA Mahauri Latest Certificate.pdf',
    sourcePage: 'Page 1',
    verificationStatus: 'VERIFIED' as KnowledgeVerificationStatus,
  },
  directorOrSignatory: {
    value: 'Mr. Gajendra Agarwal',
    sourceFile: 'Varanasi Exprience With WO.pdf',
    sourcePage: 'Pages 5, 9, 10',
    verificationStatus: 'VERIFIED' as KnowledgeVerificationStatus,
  },
  pan: {
    value: null,
    sourceFile: 'Not present in supplied 8 PDFs',
    sourcePage: 'N/A',
    verificationStatus: 'MISSING' as KnowledgeVerificationStatus,
  },
  gst: {
    value: null,
    sourceFile: 'Not present in supplied 8 PDFs',
    sourcePage: 'N/A',
    verificationStatus: 'MISSING' as KnowledgeVerificationStatus,
  },
} as const;

// ─── 4. DOCUMENTED JV PARTNER PROFILES & PROJECT CONCESSIONAIRE REGISTRY ─────

export const GA_INFRA_JV_PARTNER_REGISTRY: DocumentedPartnerProfileRecord[] = [
  {
    id: 'comp-baba-construction-01',
    name: 'BABA CONSTRUCTION PRIVATE LIMITED',
    shortName: 'BABA',
    entityRole: 'JV_PARTNER',
    associatedPrimaryCompanyId: GA_INFRA_COMPANY_ID,
    registeredAddress: 'G-83/201, Vijay Chowk, Laxmi Nagar, New Delhi - 110092',
    authorizedSignatory: 'Mr. Anuj Jain (Director)',
    cin: null,
    pan: null,
    gst: null,
    turnoverStatus: 'MISSING',
    netWorthStatus: 'MISSING',
    solvencyStatus: 'MISSING',
    projectRegisterStatus: 'MISSING',
    registrationsStatus: 'MISSING',
    personnelStatus: 'MISSING',
    documentedRelationships: ['GA-JV-REL-01'],
    sourceFile: 'Varanasi Exprience With WO.pdf',
    sourcePage: 'Pages 1, 5-10',
    verificationStatus: 'VERIFIED_PARTICIPATION_ONLY',
    missingFields: [
      'CIN',
      'PAN',
      'GST',
      'Annual Turnover',
      'Net Worth',
      'Solvency Certificate',
      'Standalone Project Register',
      'Contractor Registrations',
      'Licences / ISO',
      'Key Personnel',
    ],
    reviewNotes:
      'Documented 10% JV partner in M/s GA Infra - BABA JV (MOU dated 10 Dec 2021, Varanasi JJM). Certificate p. 1 notes work was completed solely by GA Infra. Standalone financial/technical credentials of BABA are NOT supplied and remain MISSING.',
  },
  {
    id: 'comp-ssg-jaipur-01',
    name: 'SSG Jaipur',
    shortName: 'SSG Jaipur',
    entityRole: 'JV_PARTNER',
    associatedPrimaryCompanyId: GA_INFRA_COMPANY_ID,
    registeredAddress: null,
    authorizedSignatory: null,
    cin: null,
    pan: null,
    gst: null,
    turnoverStatus: 'MISSING',
    netWorthStatus: 'MISSING',
    solvencyStatus: 'MISSING',
    projectRegisterStatus: 'MISSING',
    registrationsStatus: 'MISSING',
    personnelStatus: 'MISSING',
    documentedRelationships: ['GA-JV-REL-02'],
    sourceFile: 'Jaipur Bisalpur Certiifcate.pdf',
    sourcePage: 'Page 1',
    verificationStatus: 'VERIFIED_PARTICIPATION_ONLY',
    missingFields: [
      'Full Legal Entity Name',
      'Registered Address',
      'CIN',
      'PAN',
      'GST',
      'Annual Turnover',
      'Net Worth',
      'Solvency Certificate',
      'Standalone Project Register',
      'Contractor Registrations',
      'Licences / ISO',
      'Key Personnel',
    ],
    reviewNotes:
      'Documented 10% JV partner in M/s GA INFRA - SSG Jaipur JV (Jaipur Bisalpur). Full legal name and standalone financial/technical credentials are NOT supplied and remain MISSING.',
  },
  {
    id: 'comp-dara-01',
    name: 'DARA',
    shortName: 'DARA',
    entityRole: 'JV_PARTNER',
    associatedPrimaryCompanyId: GA_INFRA_COMPANY_ID,
    registeredAddress: null,
    authorizedSignatory: null,
    cin: null,
    pan: null,
    gst: null,
    turnoverStatus: 'MISSING',
    netWorthStatus: 'MISSING',
    solvencyStatus: 'MISSING',
    projectRegisterStatus: 'MISSING',
    registrationsStatus: 'MISSING',
    personnelStatus: 'MISSING',
    documentedRelationships: ['GA-JV-REL-03'],
    sourceFile: 'GA Ramganj-Mandi certificate.pdf',
    sourcePage: 'Page 1',
    verificationStatus: 'VERIFIED_PARTICIPATION_ONLY',
    missingFields: [
      'Full Legal Entity Name',
      'JV Shareholding Percentage',
      'Registered Address',
      'CIN',
      'PAN',
      'GST',
      'Annual Turnover',
      'Net Worth',
      'Solvency Certificate',
      'Standalone Project Register',
      'Contractor Registrations',
      'Licences / ISO',
      'Key Personnel',
    ],
    reviewNotes:
      'Documented JV partner in M/s GA Infra - DARA JV (Ramganj-Mandi). Shareholding percentage is NOT stated in the supplied certificate, and standalone credentials remain MISSING.',
  },
  {
    id: 'comp-brccpl-01',
    name: 'BRCCPL',
    shortName: 'BRCCPL',
    entityRole: 'JV_PARTNER',
    associatedPrimaryCompanyId: GA_INFRA_COMPANY_ID,
    registeredAddress: null,
    authorizedSignatory: null,
    cin: null,
    pan: null,
    gst: null,
    turnoverStatus: 'MISSING',
    netWorthStatus: 'MISSING',
    solvencyStatus: 'MISSING',
    projectRegisterStatus: 'MISSING',
    registrationsStatus: 'MISSING',
    personnelStatus: 'MISSING',
    documentedRelationships: ['GA-JV-REL-04'],
    sourceFile: 'GA Mahauri Latest Certificate.pdf',
    sourcePage: 'Page 1',
    verificationStatus: 'VERIFIED_PARTICIPATION_ONLY',
    missingFields: [
      'Full Legal Entity Name',
      'Registered Address',
      'CIN',
      'PAN',
      'GST',
      'Annual Turnover',
      'Net Worth',
      'Solvency Certificate',
      'Standalone Project Register',
      'Contractor Registrations',
      'Licences / ISO',
      'Key Personnel',
    ],
    reviewNotes:
      'Documented original 40% JV partner in M/s GA Infra - BRCCPL (JV) (Mahauri, Mirzapur). Subsequently approved by EE Mirzapur & ED SWSM UP for 100% sole execution by GA Infra. Standalone credentials of BRCCPL remain MISSING.',
  },
  {
    id: 'comp-lahoty-buildcon-01',
    name: 'Lahoty Buildcon Limited',
    shortName: 'Lahoty Buildcon',
    entityRole: 'JV_PARTNER',
    associatedPrimaryCompanyId: GA_INFRA_COMPANY_ID,
    registeredAddress: null,
    authorizedSignatory: null,
    cin: null,
    pan: null,
    gst: null,
    turnoverStatus: 'MISSING',
    netWorthStatus: 'MISSING',
    solvencyStatus: 'MISSING',
    projectRegisterStatus: 'MISSING',
    registrationsStatus: 'MISSING',
    personnelStatus: 'MISSING',
    documentedRelationships: ['GA-JV-REL-05'],
    sourceFile: 'GA STP Muzaffarnagar certificate.pdf',
    sourcePage: 'Page 1',
    verificationStatus: 'VERIFIED_PARTICIPATION_ONLY',
    missingFields: [
      'Registered Address',
      'CIN',
      'PAN',
      'GST',
      'Annual Turnover',
      'Net Worth',
      'Solvency Certificate',
      'Standalone Project Register',
      'Contractor Registrations',
      'Licences / ISO',
      'Key Personnel',
    ],
    reviewNotes:
      'Documented 49% JV/equity partner alongside GA Infra Pvt. Ltd. (51%) in project concessionaire Muzaffarnagar STP Pvt. Ltd. Standalone financial/technical credentials of Lahoty Buildcon Limited are NOT supplied and remain MISSING.',
  },
];

export const GA_INFRA_PROJECT_CONCESSIONAIRE_REGISTRY: DocumentedPartnerProfileRecord[] = [
  {
    id: 'comp-muzaffarnagar-stp-spv-01',
    name: 'Muzaffarnagar STP Pvt. Ltd.',
    shortName: 'Muzaffarnagar STP SPV',
    entityRole: 'PROJECT_CONCESSIONAIRE_SPV',
    associatedPrimaryCompanyId: GA_INFRA_COMPANY_ID,
    registeredAddress: 'SUKHAM, 157-158, Scheme 10 B, Gopalpura bypass, Jaipur - 302018',
    authorizedSignatory: null,
    cin: null,
    pan: null,
    gst: null,
    turnoverStatus: 'MISSING',
    netWorthStatus: 'MISSING',
    solvencyStatus: 'MISSING',
    projectRegisterStatus: 'MISSING',
    registrationsStatus: 'MISSING',
    personnelStatus: 'MISSING',
    documentedRelationships: ['GA-JV-REL-05'],
    equityStructureSummary: 'GA Infra Pvt. Ltd. (51%) + Lahoty Buildcon Limited (49%)',
    sourceFile: 'GA STP Muzaffarnagar certificate.pdf',
    sourcePage: 'Pages 1-2',
    verificationStatus: 'VERIFIED_PARTICIPATION_ONLY',
    missingFields: [
      'CIN',
      'PAN',
      'GST',
      'SPV Audited Turnover',
      'SPV Net Worth',
      'SPV Solvency',
    ],
    reviewNotes:
      'Project Concessionaire / Special Purpose Vehicle (SPV) for Muzaffarnagar 64.5 MLD HAM PPP STP project. Registered separately from its participating companies (GA Infra Pvt. Ltd. 51% and Lahoty Buildcon Limited 49%) and never treated as identical to either parent.',
  },
];

// ─── 5. HISTORICAL JV RELATIONSHIP REGISTER ──────────────────────────────────

export const GA_INFRA_HISTORICAL_JV_RELATIONSHIPS: HistoricalJvRelationshipRecord[] = [
  {
    relationshipId: 'GA-JV-REL-01',
    primaryCompanyId: GA_INFRA_COMPANY_ID,
    primaryCompanyName: 'GA INFRA PRIVATE LIMITED',
    partnerCompanyId: 'comp-baba-construction-01',
    partnerCompanyName: 'BABA CONSTRUCTION PRIVATE LIMITED',
    jvEntityName: 'M/s GA Infra - BABA JV',
    projectConcessionaireId: null,
    projectConcessionaireName: null,
    projectId: 'GA-PRJ-01',
    projectName: 'Varanasi Zone Rural Water Supply Schemes (JJM)',
    primarySharePct: 90,
    partnerSharePct: 10,
    shareholdingEstablished: true,
    executionAttribution:
      'Certificate p. 1 states work completed & commissioned solely by GA Infra Pvt. Ltd. on behalf of M/s GA Infra - BABA JV; JV MOU (pp. 5-10) fixes contractual share at 90:10.',
    relationshipType: 'JV_CONSORTIUM',
    sourceFile: 'Varanasi Exprience With WO.pdf',
    sourcePage: 'Pages 1, 5-10',
    verificationStatus: 'VERIFIED',
    reviewNotes: 'Contractual JV share (90% / 10%) preserved distinctly from 100% sole execution statement.',
  },
  {
    relationshipId: 'GA-JV-REL-02',
    primaryCompanyId: GA_INFRA_COMPANY_ID,
    primaryCompanyName: 'GA INFRA PRIVATE LIMITED',
    partnerCompanyId: 'comp-ssg-jaipur-01',
    partnerCompanyName: 'SSG Jaipur',
    jvEntityName: 'M/s GA INFRA - SSG Jaipur JV',
    projectConcessionaireId: null,
    projectConcessionaireName: null,
    projectId: 'GA-PRJ-02',
    projectName: 'Jaipur Bisalpur Bulk Water Supply Augmentation',
    primarySharePct: 90,
    partnerSharePct: 10,
    shareholdingEstablished: true,
    executionAttribution:
      'Executed jointly under M/s GA INFRA - SSG Jaipur JV with documented 90% GA Infra : 10% SSG Jaipur share.',
    relationshipType: 'JV_CONSORTIUM',
    sourceFile: 'Jaipur Bisalpur Certiifcate.pdf',
    sourcePage: 'Page 1',
    verificationStatus: 'VERIFIED',
  },
  {
    relationshipId: 'GA-JV-REL-03',
    primaryCompanyId: GA_INFRA_COMPANY_ID,
    primaryCompanyName: 'GA INFRA PRIVATE LIMITED',
    partnerCompanyId: 'comp-dara-01',
    partnerCompanyName: 'DARA',
    jvEntityName: 'M/s GA Infra - DARA JV',
    projectConcessionaireId: null,
    projectConcessionaireName: null,
    projectId: 'GA-PRJ-03',
    projectName: 'Ramganj-Mandi Regional Water Supply Scheme',
    primarySharePct: null,
    partnerSharePct: null,
    shareholdingEstablished: false,
    executionAttribution:
      'Header states total work completed solely by GA Infra Pvt. Ltd. Jaipur, while table row Actual Date of Completion states Work in Progress (extended to 04/02/2025).',
    relationshipType: 'JV_CONSORTIUM',
    sourceFile: 'GA Ramganj-Mandi certificate.pdf',
    sourcePage: 'Pages 1-6',
    verificationStatus: 'AMBIGUOUS',
    reviewNotes:
      'Shareholding between GA Infra and DARA is NOT established in the certificate. Internal conflict between sole-completion header and Work in Progress status is preserved without silent reconciliation.',
  },
  {
    relationshipId: 'GA-JV-REL-04',
    primaryCompanyId: GA_INFRA_COMPANY_ID,
    primaryCompanyName: 'GA INFRA PRIVATE LIMITED',
    partnerCompanyId: 'comp-brccpl-01',
    partnerCompanyName: 'BRCCPL',
    jvEntityName: 'M/s GA Infra - BRCCPL (JV)',
    projectConcessionaireId: null,
    projectConcessionaireName: null,
    projectId: 'GA-PRJ-04',
    projectName: 'Mahauri Group of Villages Rural Water Supply Scheme, Mirzapur',
    primarySharePct: 60,
    partnerSharePct: 40,
    shareholdingEstablished: true,
    executionAttribution:
      'Original JV arrangement 60:40 (GA Infra 60% : BRCCPL 40%); subsequently approved by EE Mirzapur (25/03/2023) and ED SWSM UP (28/03/2023) with Addendum dt 22/03/2024 for 100% sole execution by M/s GA Infra Pvt. Ltd.',
    relationshipType: 'JV_CONSORTIUM',
    sourceFile: 'GA Mahauri Latest Certificate.pdf',
    sourcePage: 'Pages 1-3',
    verificationStatus: 'VERIFIED',
    reviewNotes:
      'Original 60:40 JV shareholding and subsequent client-approved work deviation / sole execution by GA Infra are both preserved.',
  },
  {
    relationshipId: 'GA-JV-REL-05',
    primaryCompanyId: GA_INFRA_COMPANY_ID,
    primaryCompanyName: 'GA INFRA PRIVATE LIMITED',
    partnerCompanyId: 'comp-lahoty-buildcon-01',
    partnerCompanyName: 'Lahoty Buildcon Limited',
    jvEntityName: 'Muzaffarnagar STP Pvt. Ltd. (SPV)',
    projectConcessionaireId: 'comp-muzaffarnagar-stp-spv-01',
    projectConcessionaireName: 'Muzaffarnagar STP Pvt. Ltd.',
    projectId: 'GA-PRJ-05',
    projectName: 'Muzaffarnagar 64.5 MLD SBR+BNR STP (Namami Gange HAM PPP)',
    primarySharePct: 51,
    partnerSharePct: 49,
    shareholdingEstablished: true,
    executionAttribution:
      'Executed via project concessionaire SPV Muzaffarnagar STP Pvt. Ltd. (51% GA Infra Pvt. Ltd. : 49% Lahoty Buildcon Limited) with 15-year O&M starting 01/04/2024 & 01/07/2024.',
    relationshipType: 'SPV_CONCESSIONAIRE_EQUITY',
    sourceFile: 'GA STP Muzaffarnagar certificate.pdf',
    sourcePage: 'Pages 1-2',
    verificationStatus: 'VERIFIED',
    reviewNotes:
      'Project concessionaire Muzaffarnagar STP Pvt. Ltd. is registered separately from participating companies GA Infra and Lahoty Buildcon Limited.',
  },
];

// ─── 6. MISSING INFORMATION REPORT (COMPLETE TRANSPARENCY) ───────────────────

export const GA_INFRA_MISSING_INFORMATION_REGISTER: MissingInformationEntry[] = [
  {
    entityId: GA_INFRA_COMPANY_ID,
    entityName: 'GA INFRA PRIVATE LIMITED',
    category: 'IDENTIFIERS',
    missingItem: 'PAN and GSTIN registration numbers',
    status: 'MISSING',
    impact: 'Statutory PAN/GST checks remain CANNOT_CHECK until official PAN/GST certificates are uploaded.',
  },
  {
    entityId: GA_INFRA_COMPANY_ID,
    entityName: 'GA INFRA PRIVATE LIMITED',
    category: 'SOLVENCY',
    missingItem: 'HDFC Bank Solvency Certificate reference number and explicit validity end date',
    status: 'UNVERIFIED',
    impact: 'Amount (Rs 475.11 Cr) and issue date (03/06/2025) are verified; tenders requiring a 6-month or 12-month validity window relative to bid date must verify currency against 03/06/2025.',
  },
  {
    entityId: GA_INFRA_COMPANY_ID,
    entityName: 'GA INFRA PRIVATE LIMITED',
    category: 'REGISTRATIONS',
    missingItem: 'Contractor class registrations (e.g., PHED / PWD / GWSSB / AA-Class / Class-A)',
    status: 'MISSING',
    impact: 'Contractor registration criteria remain CANNOT_CHECK until registration certificates are supplied.',
  },
  {
    entityId: GA_INFRA_COMPANY_ID,
    entityName: 'GA INFRA PRIVATE LIMITED',
    category: 'LICENCES',
    missingItem: 'Electrical contractor licence, ISO certificates, EPF/ESIC registrations',
    status: 'MISSING',
    impact: 'ISO, electrical licence, and statutory labour criteria remain CANNOT_CHECK.',
  },
  {
    entityId: GA_INFRA_COMPANY_ID,
    entityName: 'GA INFRA PRIVATE LIMITED',
    category: 'PERSONNEL',
    missingItem: 'Key technical personnel CVs, qualifications, and experience records',
    status: 'MISSING',
    impact: 'Personnel/manpower criteria remain CANNOT_CHECK.',
  },
  {
    entityId: GA_INFRA_COMPANY_ID,
    entityName: 'GA INFRA PRIVATE LIMITED',
    category: 'EQUIPMENT',
    missingItem: 'Owned/leased plant, machinery, and equipment register',
    status: 'MISSING',
    impact: 'Equipment/machinery criteria remain CANNOT_CHECK.',
  },
  {
    entityId: GA_INFRA_COMPANY_ID,
    entityName: 'GA INFRA PRIVATE LIMITED',
    category: 'BLACKLISTING',
    missingItem: 'Non-blacklisting / non-debarment / non-bankruptcy affidavit',
    status: 'MISSING',
    impact: 'Declaration/affidavit criteria remain CANNOT_CHECK until signed undertaking is provided.',
  },
  {
    entityId: GA_INFRA_COMPANY_ID,
    entityName: 'GA INFRA PRIVATE LIMITED',
    category: 'JV_SHAREHOLDING',
    missingItem: 'Ramganj-Mandi (GA Infra - DARA JV) shareholding percentage & final completion certificate',
    status: 'AMBIGUOUS',
    impact: 'Certificate p. 1 claims sole completion while table states Work in Progress; JV share % is not printed. Requires human review before counting as a completed JV project.',
  },
  {
    entityId: 'comp-baba-construction-01',
    entityName: 'BABA CONSTRUCTION PRIVATE LIMITED',
    category: 'FINANCIALS',
    missingItem: 'CIN, PAN, GST, audited turnover, net worth, solvency, standalone project register, registrations, personnel',
    status: 'MISSING',
    impact: 'Standalone and combined financial/technical pooling for BABA remains CANNOT_CHECK until BABA’s own verified documents are supplied.',
  },
  {
    entityId: 'comp-ssg-jaipur-01',
    entityName: 'SSG Jaipur',
    category: 'FINANCIALS',
    missingItem: 'Full legal name, address, CIN, PAN, GST, audited turnover, net worth, solvency, standalone project register, registrations, personnel',
    status: 'MISSING',
    impact: 'Standalone and combined pooling for SSG Jaipur remains CANNOT_CHECK until verified company documents are supplied.',
  },
  {
    entityId: 'comp-dara-01',
    entityName: 'DARA',
    category: 'FINANCIALS',
    missingItem: 'Full legal name, JV share %, address, CIN, PAN, GST, audited turnover, net worth, solvency, standalone project register, registrations, personnel',
    status: 'MISSING',
    impact: 'Standalone and combined pooling for DARA remains CANNOT_CHECK until verified company documents are supplied.',
  },
  {
    entityId: 'comp-brccpl-01',
    entityName: 'BRCCPL',
    category: 'FINANCIALS',
    missingItem: 'Full legal name, address, CIN, PAN, GST, audited turnover, net worth, solvency, standalone project register, registrations, personnel',
    status: 'MISSING',
    impact: 'Standalone and combined pooling for BRCCPL remains CANNOT_CHECK until verified company documents are supplied.',
  },
  {
    entityId: 'comp-lahoty-buildcon-01',
    entityName: 'Lahoty Buildcon Limited',
    category: 'FINANCIALS',
    missingItem: 'Address, CIN, PAN, GST, audited turnover, net worth, solvency, standalone project register, registrations, personnel',
    status: 'MISSING',
    impact: 'Standalone and combined pooling for Lahoty Buildcon Limited remains CANNOT_CHECK until verified company documents are supplied.',
  },
  {
    entityId: 'comp-muzaffarnagar-stp-spv-01',
    entityName: 'Muzaffarnagar STP Pvt. Ltd.',
    category: 'FINANCIALS',
    missingItem: 'CIN, PAN, GST, standalone SPV audited financial statements',
    status: 'MISSING',
    impact: 'SPV is recorded as a distinct project concessionaire entity only; its credentials are not conflated with GA Infra or Lahoty Buildcon Limited.',
  },
];

// ─── 7. KNOWLEDGE BUNDLE BUILDERS (STRICT ISOLATION & PROVENANCE) ────────────

export function buildGaInfraVerifiedKnowledgeBundle(options?: {
  evaluationDate?: Date | string;
}): VerifiedCompanyKnowledgeBundle {
  const evalDate =
    options?.evaluationDate instanceof Date
      ? options.evaluationDate
      : typeof options?.evaluationDate === 'string' && !Number.isNaN(Date.parse(options.evaluationDate))
        ? new Date(options.evaluationDate)
        : new Date();
  const evalDateIso = evalDate.toISOString().slice(0, 10);

  const annualTurnovers: FinancialKnowledgeRecord[] = GA_INFRA_FINANCIAL_STATEMENTS.map((row) => ({
    recordId: `${GA_INFRA_COMPANY_ID}:FIN:TURNOVER:${row.financialYear}`,
    category: 'FINANCIAL',
    metric: 'ANNUAL_TURNOVER',
    financialYear: row.financialYear,
    amountCr: row.annualTurnoverCr,
    label: `GA INFRA PRIVATE LIMITED — Annual Turnover (${row.financialYear})`,
    sourceDocument: row.provenance.sourceFile,
    sourcePageOrRef: `${row.provenance.sourcePage} (UDIN ${GA_INFRA_CA_CERTIFICATE_META.udin}; Construction Turnover Rs ${row.constructionTurnoverCr.toFixed(2)} Cr)`,
    verificationStatus: 'VERIFIED',
    isVerified: true,
    validUpto: null,
    isExpired: false,
    relevantValue: row.annualTurnoverCr,
    unit: 'Cr',
    notes: row.provenance.reviewNotes,
  }));

  const threeYearAverageTurnover: FinancialKnowledgeRecord = {
    recordId: `${GA_INFRA_COMPANY_ID}:FIN:AVG_3YR`,
    category: 'FINANCIAL',
    metric: 'THREE_YEAR_AVG_TURNOVER',
    financialYear: 'FY 2023-24 to FY 2025-26',
    amountCr: GA_INFRA_MASTER.three_year_average_turnover,
    label: 'GA INFRA PRIVATE LIMITED — 3-Year Average Annual Turnover (FY 2023-24 to FY 2025-26)',
    sourceDocument: GA_INFRA_CA_CERTIFICATE_META.sourceFile,
    sourcePageOrRef: `${GA_INFRA_CA_CERTIFICATE_META.sourcePage} (UDIN ${GA_INFRA_CA_CERTIFICATE_META.udin})`,
    verificationStatus: 'VERIFIED',
    isVerified: true,
    validUpto: null,
    isExpired: false,
    relevantValue: GA_INFRA_MASTER.three_year_average_turnover,
    unit: 'Cr',
    notes: 'Derived from certified standalone turnovers FY 2023-24 (1,799.25 Cr), FY 2024-25 (1,648.34 Cr), FY 2025-26 (1,090.75 Cr).',
  };

  const peakTurnover: FinancialKnowledgeRecord = {
    recordId: `${GA_INFRA_COMPANY_ID}:FIN:PEAK`,
    category: 'FINANCIAL',
    metric: 'PEAK_TURNOVER',
    financialYear: GA_INFRA_MASTER.peak_turnover_year,
    amountCr: GA_INFRA_MASTER.peak_turnover_cr,
    label: `GA INFRA PRIVATE LIMITED — Peak Annual Turnover (${GA_INFRA_MASTER.peak_turnover_year})`,
    sourceDocument: GA_INFRA_CA_CERTIFICATE_META.sourceFile,
    sourcePageOrRef: `${GA_INFRA_CA_CERTIFICATE_META.sourcePage} (UDIN ${GA_INFRA_CA_CERTIFICATE_META.udin})`,
    verificationStatus: 'VERIFIED',
    isVerified: true,
    validUpto: null,
    isExpired: false,
    relevantValue: GA_INFRA_MASTER.peak_turnover_cr,
    unit: 'Cr',
  };

  const netWorthRecords: FinancialKnowledgeRecord[] = GA_INFRA_FINANCIAL_STATEMENTS.map((row) => ({
    recordId: `${GA_INFRA_COMPANY_ID}:FIN:NETWORTH:${row.financialYear}`,
    category: 'FINANCIAL',
    metric: 'NET_WORTH',
    financialYear: row.financialYear,
    amountCr: row.netWorthCr,
    label: `GA INFRA PRIVATE LIMITED — Net Worth (${row.financialYear})`,
    sourceDocument: row.provenance.sourceFile,
    sourcePageOrRef: `${row.provenance.sourcePage} (${row.accountingStandard}; Working Capital Rs ${row.workingCapitalCr.toFixed(2)} Cr)`,
    verificationStatus: 'VERIFIED',
    isVerified: true,
    validUpto: null,
    isExpired: false,
    relevantValue: row.netWorthCr,
    unit: 'Cr',
    notes: row.provenance.reviewNotes,
  }));

  const latestVerifiedNetWorth =
    netWorthRecords.find((n) => n.financialYear === GA_INFRA_MASTER.latest_net_worth_year) ?? null;

  const solExpiry = evaluateValidityExpiry(
    GA_INFRA_MASTER.solvency_certificate.validity,
    GA_INFRA_MASTER.solvency_certificate.issue_date,
    evalDate
  );

  const solvency: SolvencyKnowledgeRecord = {
    recordId: `${GA_INFRA_COMPANY_ID}:SOLVENCY`,
    category: 'SOLVENCY',
    bankName: GA_INFRA_MASTER.solvency_certificate.bank_name,
    certificateNo: GA_INFRA_MASTER.solvency_certificate.certificate_no,
    issueDate: GA_INFRA_MASTER.solvency_certificate.issue_date,
    amountCr: GA_INFRA_MASTER.solvency_certificate.amount_cr,
    label: 'GA INFRA PRIVATE LIMITED — HDFC Bank Solvency Certificate',
    sourceDocument: 'solvency certificate.pdf',
    sourcePageOrRef: 'Page 1 (Issued June 3, 2025; RM Rohit Sharma, R23534)',
    verificationStatus: solExpiry.isExpired ? 'EXPIRED' : 'VERIFIED',
    isVerified: !solExpiry.isExpired,
    validUpto: solExpiry.parsedValidUptoIso || GA_INFRA_MASTER.solvency_certificate.validity,
    isExpired: solExpiry.isExpired,
    relevantValue: GA_INFRA_MASTER.solvency_certificate.amount_cr,
    unit: 'Cr',
    notes: 'Certificate does not print a certificate number or explicit expiry date; issued June 3, 2025.',
  };

  const similarWorks: SimilarWorkKnowledgeRecord[] = GA_INFRA_PROJECT_REGISTER.map((p) => {
    const isAmbiguous = p.completionStatus === 'WORK_IN_PROGRESS_DISCREPANCY';
    const status: KnowledgeVerificationStatus = isAmbiguous ? 'AMBIGUOUS' : 'VERIFIED';
    return {
      recordId: `${GA_INFRA_COMPANY_ID}:SIMILAR_WORK:${p.project_id}`,
      category: 'SIMILAR_WORK',
      projectId: p.project_id,
      projectName: p.project_name,
      client: p.client,
      projectCategory: p.category,
      scopeTags: [...p.scope_tags],
      contractValueCr: p.contract_value_cr,
      entitySharePct: p.documentedGaInfraSharePct ?? p.desire_share_pct,
      entityShareValueCr: p.desire_value_cr,
      executionValueCr: p.execution_value_cr,
      omValueCr: p.om_value_cr,
      completionYear: p.completion_year,
      actualCompletionDate: p.actual_completion_date,
      quantities: p.quantities ? { ...p.quantities } : undefined,
      isSubcontracted: p.project_id === 'GA-PRJ-06',
      scopeSummary: p.scope_summary,
      label: `${p.project_id}: ${p.project_name}`,
      sourceDocument: p.source_file || 'GA Infra Certificate',
      sourcePageOrRef: `${p.sourcePage} — ${p.certificate_ref}`,
      verificationStatus: status,
      isVerified: status === 'VERIFIED',
      validUpto: null,
      isExpired: false,
      relevantValue: p.desire_value_cr,
      unit: 'Cr',
      notes: p.reviewNotes || p.executionAttribution,
    };
  });

  const workOrdersAndCertificates: WorkOrderCertificateRecord[] = similarWorks.map((w) => ({
    recordId: `${GA_INFRA_COMPANY_ID}:WOCERT:${w.projectId}`,
    category: 'WORK_ORDER_CERTIFICATES',
    projectId: w.projectId,
    projectName: w.projectName,
    certificateRef: w.sourcePageOrRef,
    client: w.client,
    certifiedValueCr: w.entityShareValueCr,
    isScannedUnverified: !w.isVerified,
    label: `Certificate — ${w.projectId}`,
    sourceDocument: w.sourceDocument,
    sourcePageOrRef: w.sourcePageOrRef,
    verificationStatus: w.verificationStatus,
    isVerified: w.isVerified,
    validUpto: null,
    isExpired: false,
    relevantValue: w.entityShareValueCr,
    unit: 'Cr',
    notes: w.notes,
  }));

  const allRecords: VerifiedCredentialBase[] = [
    ...annualTurnovers,
    threeYearAverageTurnover,
    peakTurnover,
    ...netWorthRecords,
    solvency,
    ...similarWorks,
    ...workOrdersAndCertificates,
  ];

  return {
    companyId: GA_INFRA_COMPANY_ID,
    companyName: GA_INFRA_MASTER.name,
    companyType: GA_INFRA_MASTER.type,
    evaluationDateIso: evalDateIso,
    identifiers: {
      cin: GA_INFRA_MASTER.cin,
      pan: GA_INFRA_MASTER.pan,
      gst: GA_INFRA_MASTER.gst,
      verificationStatus: 'VERIFIED',
      sourceDocument: GA_INFRA_IDENTITY_PROVENANCE.cin.sourceFile,
      sourcePageOrRef: `${GA_INFRA_IDENTITY_PROVENANCE.cin.sourcePage} (CIN verified; PAN & GST MISSING)`,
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
    registrations: [],
    isoAndLicences: [],
    equipment: [],
    personnel: [],
    categoryKnowledge: [],
    blacklisting: {
      isBlacklisted: false,
      hasAffidavit: false,
      verificationStatus: 'MISSING',
      sourceDocument: 'Not supplied in 8 GA Infra PDFs',
      sourcePageOrRef: 'N/A',
      details: GA_INFRA_MASTER.blacklisting.details,
    },
    allRecords,
    auditSummary: {
      totalRecords: allRecords.length,
      verifiedCount: allRecords.filter((r) => r.verificationStatus === 'VERIFIED').length,
      unverifiedCount: allRecords.filter((r) => r.verificationStatus === 'UNVERIFIED').length,
      expiredCount: allRecords.filter((r) => r.verificationStatus === 'EXPIRED').length,
      missingCount: allRecords.filter((r) => r.verificationStatus === 'MISSING').length,
      ambiguousCount: allRecords.filter((r) => r.verificationStatus === 'AMBIGUOUS').length,
    },
  };
}

/**
 * Builds a strictly isolated `VerifiedCompanyKnowledgeBundle` for any documented
 * GA Infra JV partner or SPV. All unsupplied financials, projects, solvency,
 * registrations, and licences remain strictly `MISSING` (`isVerified: false`),
 * ensuring zero credential leakage from GA Infra or from JV total project values.
 */
export function buildJvPartnerVerifiedKnowledgeBundle(
  partnerId: string,
  options?: { evaluationDate?: Date | string }
): VerifiedCompanyKnowledgeBundle | null {
  const cleanId = String(partnerId || '').trim();
  const partner =
    GA_INFRA_JV_PARTNER_REGISTRY.find((p) => p.id === cleanId) ||
    GA_INFRA_PROJECT_CONCESSIONAIRE_REGISTRY.find((p) => p.id === cleanId);
  if (!partner) return null;

  const evalDate =
    options?.evaluationDate instanceof Date
      ? options.evaluationDate
      : typeof options?.evaluationDate === 'string' && !Number.isNaN(Date.parse(options.evaluationDate))
        ? new Date(options.evaluationDate)
        : new Date();
  const evalDateIso = evalDate.toISOString().slice(0, 10);

  const missingAvgTurnover: FinancialKnowledgeRecord = {
    recordId: `${partner.id}:FIN:AVG_3YR`,
    category: 'FINANCIAL',
    metric: 'THREE_YEAR_AVG_TURNOVER',
    financialYear: 'Not Supplied',
    amountCr: null,
    label: `${partner.name} — Average Annual Turnover`,
    sourceDocument: partner.sourceFile,
    sourcePageOrRef: partner.sourcePage,
    verificationStatus: 'MISSING',
    isVerified: false,
    validUpto: null,
    isExpired: false,
    relevantValue: null,
    unit: 'Cr',
    notes: 'Turnover not present in supplied GA Infra historical JV certificates.',
  };

  const missingPeakTurnover: FinancialKnowledgeRecord = {
    recordId: `${partner.id}:FIN:PEAK`,
    category: 'FINANCIAL',
    metric: 'PEAK_TURNOVER',
    financialYear: 'Not Supplied',
    amountCr: null,
    label: `${partner.name} — Peak Annual Turnover`,
    sourceDocument: partner.sourceFile,
    sourcePageOrRef: partner.sourcePage,
    verificationStatus: 'MISSING',
    isVerified: false,
    validUpto: null,
    isExpired: false,
    relevantValue: null,
    unit: 'Cr',
    notes: 'Peak turnover not present in supplied certificates.',
  };

  const missingNetWorth: FinancialKnowledgeRecord = {
    recordId: `${partner.id}:FIN:NETWORTH:LATEST`,
    category: 'FINANCIAL',
    metric: 'NET_WORTH',
    financialYear: 'Not Supplied',
    amountCr: null,
    label: `${partner.name} — Net Worth`,
    sourceDocument: partner.sourceFile,
    sourcePageOrRef: partner.sourcePage,
    verificationStatus: 'MISSING',
    isVerified: false,
    validUpto: null,
    isExpired: false,
    relevantValue: null,
    unit: 'Cr',
    notes: 'Net worth not present in supplied certificates.',
  };

  const missingSolvency: SolvencyKnowledgeRecord = {
    recordId: `${partner.id}:SOLVENCY`,
    category: 'SOLVENCY',
    bankName: 'Not Supplied',
    certificateNo: 'N/A',
    issueDate: 'N/A',
    amountCr: 0,
    label: `${partner.name} — Bank Solvency Certificate`,
    sourceDocument: partner.sourceFile,
    sourcePageOrRef: partner.sourcePage,
    verificationStatus: 'MISSING',
    isVerified: false,
    validUpto: null,
    isExpired: false,
    relevantValue: null,
    unit: 'Cr',
    notes: 'Solvency certificate not present in supplied certificates.',
  };

  const allRecords: VerifiedCredentialBase[] = [
    missingAvgTurnover,
    missingPeakTurnover,
    missingNetWorth,
    missingSolvency,
  ];

  return {
    companyId: partner.id,
    companyName: partner.name,
    companyType: partner.entityRole === 'PROJECT_CONCESSIONAIRE_SPV' ? 'Project Concessionaire / SPV' : 'JV Partner',
    evaluationDateIso: evalDateIso,
    identifiers: {
      cin: partner.cin || '',
      pan: partner.pan || '',
      gst: partner.gst || '',
      verificationStatus: 'MISSING',
      sourceDocument: partner.sourceFile,
      sourcePageOrRef: partner.sourcePage,
    },
    financials: {
      annualTurnovers: [],
      threeYearAverageTurnover: missingAvgTurnover,
      peakTurnover: missingPeakTurnover,
      netWorthRecords: [missingNetWorth],
      latestVerifiedNetWorth: null,
    },
    solvency: missingSolvency,
    similarWorks: [],
    workOrdersAndCertificates: [],
    registrations: [],
    isoAndLicences: [],
    equipment: [],
    personnel: [],
    categoryKnowledge: [],
    blacklisting: {
      isBlacklisted: false,
      hasAffidavit: false,
      verificationStatus: 'MISSING',
      sourceDocument: partner.sourceFile,
      sourcePageOrRef: partner.sourcePage,
      details: 'Blacklisting status not supplied for this historical JV partner.',
    },
    allRecords,
    auditSummary: {
      totalRecords: allRecords.length,
      verifiedCount: 0,
      unverifiedCount: 0,
      expiredCount: 0,
      missingCount: allRecords.length,
      ambiguousCount: 0,
    },
  };
}

// ─── 8. PRIMARY-BIDDER-AWARE PARTNER SELECTION HELPER ────────────────────────

export interface PrimaryBidderPartnerOption {
  partnerId: string;
  partnerName: string;
  shortName?: string;
  associatedProjectName?: string;
  jvEntityName?: string;
  documentedPartnerSharePct?: number | null;
  documentedPrimarySharePct?: number | null;
  shareholdingEstablished?: boolean;
  sourceFile?: string;
  sourcePage?: string;
  credentialsStatus: 'PARTICIPATION_ONLY_MISSING_FINANCIALS' | 'PLATFORM_REGISTERED';
}

/**
 * Pure primary-bidder-aware JV partner selector (for future UI integration).
 *
 * Rules:
 * - Never allows a primary bidder to select itself as its own JV partner.
 * - For `comp-ga-infra-01`: returns ONLY GA Infra's documented associated JV partners
 *   (with project name and documented share where available), excluding unrelated
 *   companies and excluding project concessionaire SPVs from partner selection.
 * - For `comp-desire-01`: preserves Desire Energy's existing partner list behavior,
 *   excluding Desire itself, Competitors, GA Infra, GA Infra-only partners, and SPVs.
 */
export function getPrimaryBidderPartnerOptions(
  primaryCompanyId: string,
  platformCompanies: Array<{ id: string; name: string; type?: string | null }> = []
): PrimaryBidderPartnerOption[] {
  const cleanPrimaryId = String(primaryCompanyId || DESIRE_ENERGY_COMPANY_ID).trim();

  if (cleanPrimaryId === GA_INFRA_COMPANY_ID) {
    return GA_INFRA_HISTORICAL_JV_RELATIONSHIPS.filter(
      (rel) =>
        rel.primaryCompanyId === GA_INFRA_COMPANY_ID &&
        rel.partnerCompanyId !== GA_INFRA_COMPANY_ID
    ).map((rel) => {
      const partnerMeta = GA_INFRA_JV_PARTNER_REGISTRY.find((p) => p.id === rel.partnerCompanyId);
      return {
        partnerId: rel.partnerCompanyId,
        partnerName: partnerMeta?.name || rel.partnerCompanyName,
        shortName: partnerMeta?.shortName,
        associatedProjectName: rel.projectName,
        jvEntityName: rel.jvEntityName,
        documentedPartnerSharePct: rel.partnerSharePct,
        documentedPrimarySharePct: rel.primarySharePct,
        shareholdingEstablished: rel.shareholdingEstablished,
        sourceFile: rel.sourceFile,
        sourcePage: rel.sourcePage,
        credentialsStatus: 'PARTICIPATION_ONLY_MISSING_FINANCIALS',
      };
    });
  }

  // Desire Energy (default) — preserve existing partner list behavior, excluding self, GA Infra,
  // GA Infra's isolated historical partners, SPVs, and Competitors.
  const gaInfraIsolatedIds = new Set<string>([
    GA_INFRA_COMPANY_ID,
    ...GA_INFRA_JV_PARTNER_REGISTRY.map((p) => p.id),
    ...GA_INFRA_PROJECT_CONCESSIONAIRE_REGISTRY.map((p) => p.id),
  ]);

  return platformCompanies
    .filter((c) => {
      const cid = String(c.id || '').trim();
      const ctype = String(c.type || '').toLowerCase();
      if (!cid || cid === cleanPrimaryId) return false;
      if (gaInfraIsolatedIds.has(cid)) return false;
      if (ctype === 'competitor' || ctype === 'desire energy' || ctype.includes('spv')) return false;
      return true;
    })
    .map((c) => ({
      partnerId: c.id,
      partnerName: c.name,
      credentialsStatus: 'PLATFORM_REGISTERED',
    }));
}

// ─── 9. PROPOSED DATABASE RECORDS (NOT WRITTEN TO LIVE SUPABASE YET) ─────────

export const GA_INFRA_PROPOSED_PUBLIC_COMPANIES_ROWS: PublicCompanyDbRow[] = [
  {
    id: GA_INFRA_COMPANY_ID,
    name: GA_INFRA_MASTER.name,
    type: 'Primary Bidder',
    cin: GA_INFRA_MASTER.cin,
    cin_registration: GA_INFRA_MASTER.cin,
    pan: null,
    gst: null,
    annual_turnover: Object.fromEntries(
      GA_INFRA_FINANCIAL_STATEMENTS.map((f) => [
        f.financialYear,
        {
          value_cr: f.annualTurnoverCr,
          value_lakhs: f.annualTurnoverLakhs,
          construction_turnover_cr: f.constructionTurnoverCr,
          construction_turnover_lakhs: f.constructionTurnoverLakhs,
          source: `${f.provenance.sourceFile}, ${f.provenance.sourcePage}`,
          verified: true,
        },
      ])
    ),
    year_wise_turnover: { ...GA_INFRA_MASTER.year_wise_turnover },
    average_turnover: GA_INFRA_MASTER.three_year_average_turnover,
    peak_turnover_cr: GA_INFRA_MASTER.peak_turnover_cr,
    net_worth: GA_INFRA_MASTER.latest_net_worth_cr,
    year_wise_net_worth: { ...GA_INFRA_MASTER.year_wise_net_worth },
    solvency: GA_INFRA_MASTER.solvency_amount_cr,
    solvency_certificate: {
      ...GA_INFRA_MASTER.solvency_certificate,
      source_file: 'solvency certificate.pdf',
      source_page: 1,
    },
    registrations: [],
    licences: [],
    project_register: GA_INFRA_PROJECT_REGISTER,
    past_projects: GA_INFRA_PROJECT_REGISTER,
    blacklisting: {
      is_blacklisted: false,
      has_affidavit: false,
      details: GA_INFRA_MASTER.blacklisting.details,
    },
    source_file: 'CA Certiifcate_2025-26.pdf; solvency certificate.pdf; 6 Project Certificates',
    source_page: 'See field_provenance',
    is_verified: true,
    field_provenance: {
      identifiers: { source: 'CA Certiifcate_2025-26.pdf', page: 1, verified: true },
      average_turnover: { source: 'CA Certiifcate_2025-26.pdf', page: 1, verified: true },
      peak_turnover_cr: { source: 'CA Certiifcate_2025-26.pdf', page: 1, verified: true },
      net_worth: { source: 'CA Certiifcate_2025-26.pdf', page: 1, verified: true },
      solvency: { source: 'solvency certificate.pdf', page: 1, verified: true },
    },
  },
  ...GA_INFRA_JV_PARTNER_REGISTRY.map(
    (p): PublicCompanyDbRow => ({
      id: p.id,
      name: p.name,
      type: 'JV Partner',
      cin: p.cin,
      cin_registration: p.cin,
      pan: p.pan,
      gst: p.gst,
      annual_turnover: {},
      year_wise_turnover: {},
      average_turnover: null,
      peak_turnover_cr: null,
      net_worth: null,
      year_wise_net_worth: {},
      solvency: null,
      solvency_certificate: null,
      registrations: [],
      licences: [],
      project_register: [],
      past_projects: [],
      blacklisting: null,
      source_file: p.sourceFile,
      source_page: p.sourcePage,
      is_verified: false,
      field_provenance: {
        historical_jv_participation: {
          source: p.sourceFile,
          page: p.sourcePage,
          verified: true,
        },
      },
    })
  ),
  ...GA_INFRA_PROJECT_CONCESSIONAIRE_REGISTRY.map(
    (spv): PublicCompanyDbRow => ({
      id: spv.id,
      name: spv.name,
      type: 'Project Concessionaire / SPV',
      cin: spv.cin,
      cin_registration: spv.cin,
      pan: spv.pan,
      gst: spv.gst,
      annual_turnover: {},
      year_wise_turnover: {},
      average_turnover: null,
      peak_turnover_cr: null,
      net_worth: null,
      year_wise_net_worth: {},
      solvency: null,
      solvency_certificate: null,
      registrations: [],
      licences: [],
      project_register: [],
      past_projects: [],
      blacklisting: null,
      source_file: spv.sourceFile,
      source_page: spv.sourcePage,
      is_verified: false,
      field_provenance: {
        concessionaire_spv_record: {
          source: spv.sourceFile,
          page: spv.sourcePage,
          verified: true,
        },
      },
    })
  ),
];

/**
 * Minimal additive DDL proposal for historical JV relationship storage.
 * Proposed ONLY — NOT executed against Supabase without explicit approval.
 */
export const PROPOSED_MINIMAL_ADDITIVE_DDL = `
-- Minimal Additive Migration Proposal (Phase GA-Infra-02)
-- Preserves all existing public.companies rows untouched.

CREATE TABLE IF NOT EXISTS public.company_jv_relationships (
    id VARCHAR(100) PRIMARY KEY,
    primary_company_id VARCHAR(100) NOT NULL REFERENCES public.companies(id),
    partner_company_id VARCHAR(100) NOT NULL REFERENCES public.companies(id),
    jv_entity_name VARCHAR(255) NOT NULL,
    project_concessionaire_id VARCHAR(100) REFERENCES public.companies(id),
    project_id VARCHAR(100) NOT NULL,
    project_name TEXT NOT NULL,
    primary_share_pct NUMERIC,
    partner_share_pct NUMERIC,
    shareholding_established BOOLEAN NOT NULL DEFAULT FALSE,
    execution_attribution TEXT NOT NULL,
    relationship_type VARCHAR(50) NOT NULL DEFAULT 'JV_CONSORTIUM',
    source_file VARCHAR(255) NOT NULL,
    source_page VARCHAR(100) NOT NULL,
    verification_status VARCHAR(50) NOT NULL DEFAULT 'VERIFIED',
    review_notes TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    CONSTRAINT chk_no_self_jv CHECK (primary_company_id <> partner_company_id)
);
`.trim();
