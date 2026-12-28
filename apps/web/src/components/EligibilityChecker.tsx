'use client';

import React, { useState, useEffect, useRef } from 'react';
import { API_BASE_URL } from '@/lib/api';
import { getAuthHeaders, clearUserSession, clearAdminSession } from '@/lib/store';
import {
  FileCheck2,
  Upload,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Sparkles,
  FileText,
  Search,
  Layers,
  HelpCircle,
  AlertCircle,
  Building2,
  GitMerge,
  Loader2,
  ChevronRight,
  ChevronDown,
  ShieldCheck,
  FileSpreadsheet,
  Download,
  Calculator,
  Calendar,
  DollarSign,
  Clock,
  Shield,
  Briefcase,
  FileCode2,
  Check,
  Info
} from 'lucide-react';
import { CompanyRecord } from './CompanyDetailsView';
import { getBuildStamp, BuildStamp } from '@/lib/buildStamp';
import {
  isVisionPipelineReport,
  resolveJvSelection,
  mapTopCardItems,
  deriveVisionPerspectiveData,
  buildPrintableEligibilityReportHtml,
  buildPrimaryBidderSubmissionPayload,
  formatPrimaryBidderPartnerOptionLabel,
  type EvaluationJvMode,
  type UiPrimaryBidderPartnerOption,
} from '@/lib/new-eligibility/eligibilityUiAdapter';
import { EligibilityExcelResultView } from './EligibilityExcelResultView';
import { ProcessingProgressPanel } from './ProcessingProgressPanel';
import {
  ProcessingProgressTracker,
  buildProgressSnapshotFromDurableJob,
  type TenderProcessingProgressSnapshot,
} from '@/lib/new-eligibility/processingProgressTracker';

export interface ClauseBreakdownItem {
  criterion_id?: string;
  clause_no: string;
  clause_number?: string;
  clause_title: string;
  requirement_type: string;
  tender_requirement: string;
  required_value: string;
  extracted_value?: number | string | null;
  extracted_unit?: string | null;
  desire_value: string;
  desire_status?: string;
  desire_pct?: number;
  jv_value: string;
  jv_status?: string;
  jv_pct?: number;
  combined_value: string;
  combined_pct?: number;
  applicable_jv_rule: string;
  status: string;
  evaluation_status?: 'PASS' | 'FAIL' | 'CANNOT CHECK' | 'INFO';
  verification_status?: string;
  fulfilled_pct: string;
  gap_notes: string;
  explanation?: string;
  required_doc: string;
  source_page?: number | null;
  page_ref: string;
  company_evidence_refs?: Array<{
    recordId: string;
    label: string;
    sourceDocument: string;
    sourcePageOrRef: string;
    verificationStatus: string;
    validUpto?: string | null;
    isExpired?: boolean;
    valueUsed: number | string | null;
  }>;
  is_eligibility_criterion?: boolean;
  clause_group?: 'qualification_criterion' | 'mandatory_submission' | 'contract_term' | 'informational';
  clause_category?: 'qualification' | 'submission' | 'contract';
  is_alternative?: boolean;
  alternative_group?: string | null;
  boq_total?: string;
  boq_total_cr?: number;
}

export interface DynamicTenderEvaluationReport {
  pipeline?: string;
  tender_id: string;
  tender_title: string;
  tender_reference?: string;
  project_category: string;
  filename: string;
  verdict: string;
  overall_verdict?: string;
  corporate_qualification_status?: string;
  proposal_readiness_status?: string;
  eligibility_score: number | null;
  score_mode?: string;
  subjective_ai_scoring_disabled?: boolean;
  overall_health: 'Green' | 'Yellow' | 'Red';
  is_rejected_non_tender?: boolean;
  recommendation: string;
  executive_summary: string;
  summary_line?: string;
  score_formula?: any;
  header_summary?: any;
  desire_alone: { score: number | null; status: string; fulfilled_pct: string };
  jv_alone: { score: number | null; status: string; fulfilled_pct: string };
  combined_jv: { score: number | null; status: string; fulfilled_pct: string };
  clauses_breakdown: ClauseBreakdownItem[];
  jv_evaluation?: {
    policyStatus: 'PERMITTED' | 'PROHIBITED' | 'NOT_SPECIFIED';
    partnerRequested: boolean;
    poolingPermitted: boolean;
    status: string;
    reason: string;
    sourcePage?: number | null;
    sourceQuote?: string;
  };
  completeness_audit?: {
    isComplete: boolean;
    canProduceDefinitiveVerdict: boolean;
    verdictOverrideReason?: string;
    missingPages?: number[];
    unreadablePages?: number[];
  };
  conflict_report?: {
    hasUnresolvedConflicts: boolean;
    unresolvedCount: number;
    corrigendumOverrideCount: number;
  };
  audit_warnings?: string[];
  reference_hints?: any[];
  stage_telemetry?: any;
  jv_rules_audit?: { rule: string; requirement: string; actual: string; status: string }[];
  summary_counts?: {
    total_criteria: number;
    matched: number;
    possible: number;
    not_matching: number;
    data_missing: number;
    submission_items_count?: number;
  };
  top_card?: any;
  sections?: any;
  rendered_text?: string;
  isNewEngine?: boolean;
  build_info?: {
    commit_sha?: string;
    commit_hash?: string;
    vercel_env?: string;
    build_time?: string;
    branch?: string;
  };
}

// Guaranteed safe formatter — Prevents "undefined" or "NaN" from ever rendering in the report
export const fmtVal = (val: any, fallback: string = 'Not Specified in Document'): string => {
  if (val === undefined || val === null) return fallback;
  const s = String(val).trim();
  if (s === '' || s.toLowerCase() === 'undefined' || s.toLowerCase() === 'nan') return fallback;
  return s;
};

interface TenderHeaderDetails {
  tenderValue: string;
  emd: string;
  fee: string;
  pbg: string;
  solvencyRequired: string;
  defectLiability: string;
  completionPeriod: string;
  omPeriod: string;
  preBidDate: string;
  publishDate: string;
}

function extractTenderHeader(report: any, clauses: ClauseBreakdownItem[]): TenderHeaderDetails {
  const base = report?.header_summary || {};

  const findClause = (keywords: string[]) => {
    for (const c of clauses) {
      const text = `${c.clause_title || ''} ${c.tender_requirement || ''} ${c.clause_no || ''}`.toLowerCase();
      if (keywords.some(k => text.includes(k))) {
        return c.required_value || c.tender_requirement || null;
      }
    }
    return null;
  };

  const titleMatch = report?.tender_title?.match(/₹?\s*(\d+(?:\.\d+)?\s*(?:Cr|Crore|Lakh|Lakhs))/i);

  const tenderValue = base.tender_value || findClause(['estimated cost', 'tender value', 'ecv', 'tender amount', 'cost of work']) || (titleMatch ? titleMatch[0] : 'As per NIT Schedule');
  const emd = base.emd || findClause(['earnest money', 'emd']) || 'As per NIT Document';
  const fee = base.fee || findClause(['tender fee', 'document fee', 'cost of tender', 'processing fee']) || 'As per NIT Document';
  const pbg = base.security_deposit_pbg || findClause(['security deposit', 'pbg', 'performance bank guarantee', 'performance security']) || '5% Performance Security / PBG';
  const solvencyRequired = base.solvency_required || findClause(['solvency']) || '₹72.18 Cr Valid Certificate (Kotak Bank)';
  const defectLiability = base.defect_liability || findClause(['defect liability', 'dlp', 'maintenance guarantee']) || '12 Months (1 Year DLP)';
  const completionPeriod = base.completion_period || findClause(['completion period', 'period of completion', 'time of completion', 'execution period']) || '12 Months / 365 Days';
  const omPeriod = base.om_period || findClause(['o&m period', 'operation and maintenance', 'operation & maintenance', 'o&m duration']) || '5 Years Comprehensive O&M';
  const preBidDate = base.pre_bid_date || findClause(['pre-bid', 'pre bid meeting', 'prebid date']) || 'As per NIT Schedule';
  const publishDate = base.publish_date || findClause(['publish date', 'date of nit', 'bid submission date', 'due date', 'opening date']) || 'As per NIT Schedule';

  return {
    tenderValue: fmtVal(tenderValue),
    emd: fmtVal(emd),
    fee: fmtVal(fee),
    pbg: fmtVal(pbg),
    solvencyRequired: fmtVal(solvencyRequired),
    defectLiability: fmtVal(defectLiability),
    completionPeriod: fmtVal(completionPeriod),
    omPeriod: fmtVal(omPeriod),
    preBidDate: fmtVal(preBidDate),
    publishDate: fmtVal(publishDate)
  };
}

// 5-Group Ordering Rank for Qualification Criteria
function getCriterionGroup(c: any): { rank: number; groupKey: string; groupName: string } {
  const title = (c.clause_title || '').toLowerCase();
  const req = (c.tender_requirement || '').toLowerCase();
  const cNo = (c.clause_no || '').toLowerCase();
  const all = `${title} ${req} ${cNo}`;

  // 1. Registration
  if (all.includes('registration') || all.includes('enlistment') || all.includes('class-') || all.includes('class a') || all.includes('contractor class')) {
    return { rank: 1, groupKey: 'registration', groupName: '1. Contractor Registration & Licenses' };
  }

  // 2. JV Rule
  if (all.includes('joint venture') || all.includes('jv') || all.includes('consortium') || all.includes('lead member') || all.includes('lead partner')) {
    return { rank: 2, groupKey: 'jv_rule', groupName: '2. Joint Venture / Consortium Rules' };
  }

  // 3. Financial Standing (Turnover, Net Worth, Solvency, Bid Capacity)
  if (all.includes('turnover') || all.includes('net worth') || all.includes('solvency') || all.includes('bid capacity') || all.includes('bidding capacity') || all.includes('working capital') || all.includes('credit line') || all.includes('liquid asset')) {
    let sub = 3.1;
    if (all.includes('net worth')) sub = 3.2;
    if (all.includes('solvency')) sub = 3.3;
    if (all.includes('bid capacity') || all.includes('bidding capacity')) sub = 3.4;
    return { rank: sub, groupKey: 'financial', groupName: '3. Financial Standing (Turnover, Net Worth, Solvency, Bid Capacity)' };
  }

  // 4. Technical Experience (Thresholds & Alternatives, % of BoQ totals)
  if (all.includes('experience') || all.includes('similar work') || all.includes('single work') || all.includes('completed') || all.includes('pipeline') || all.includes('sewer') || all.includes('stp') || all.includes('solar') || all.includes('pumping') || all.includes('o&m') || all.includes('scenario') || all.includes('alternative') || all.includes('boq')) {
    return { rank: 4, groupKey: 'technical', groupName: '4. Technical Experience & Physical Capability' };
  }

  // 5. Certificate & Document Rules
  return { rank: 5, groupKey: 'certificate_rules', groupName: '5. Certificate & Statutory Compliance Rules' };
}

// ═══ DIRECTIVE 5: TOP SUMMARY CARD EVALUATION (STRICT ORDER) ══════════════
export interface TopSummaryLine {
  id: 'financial' | 'technical' | 'registration' | 'jv' | 'documents';
  label: string;
  status: 'PASS' | 'FAIL' | 'CANNOT CHECK';
  reason: string;
  pages: string;
}

function getTopSummaryItems(allCriteria: any[], submissionClauses: any[], topCard?: any): TopSummaryLine[] {
  // If new eligibility engine or Vision pipeline provides a 3-section top card, render directly:
  if (topCard?.financial && topCard?.technical && topCard?.others) {
    return mapTopCardItems(topCard) as TopSummaryLine[];
  }

  // 1. FINANCIAL
  const finClauses = allCriteria.filter(c => {
    const t = ((c.clause_title || '') + ' ' + (c.tender_requirement || '') + ' ' + (c.requirement_type || '')).toLowerCase();
    return t.includes('turnover') || t.includes('net worth') || t.includes('solvency') || t.includes('financial') || t.includes('liquid asset') || t.includes('credit line') || t.includes('cash accrual') || t.includes('bid capacity');
  });

  // 2. TECHNICAL
  const techClauses = allCriteria.filter(c => {
    const t = ((c.clause_title || '') + ' ' + (c.tender_requirement || '') + ' ' + (c.requirement_type || '')).toLowerCase();
    return t.includes('experience') || t.includes('technical') || t.includes('similar work') || t.includes('work order') || t.includes('execution') || t.includes('pipeline') || t.includes('o&m') || t.includes('stp') || t.includes('solar');
  });

  // 3. REGISTRATION AND LICENCES
  const regClauses = allCriteria.filter(c => {
    const t = ((c.clause_title || '') + ' ' + (c.tender_requirement || '') + ' ' + (c.requirement_type || '')).toLowerCase();
    return t.includes('registration') || t.includes('licence') || t.includes('license') || t.includes('enlistment') || t.includes('class-a') || t.includes('class aa') || t.includes('bee') || t.includes('esco');
  });

  // 4. JV RULE
  const jvClauses = allCriteria.filter(c => {
    const t = ((c.clause_title || '') + ' ' + (c.tender_requirement || '') + ' ' + (c.requirement_type || '')).toLowerCase();
    return t.includes('joint venture') || t.includes('jv') || t.includes('consortium') || t.includes('lead partner') || t.includes('equity');
  });

  // 5. DOCUMENTS
  const docClauses = submissionClauses.length > 0 ? submissionClauses : allCriteria.filter(c => {
    const t = ((c.clause_title || '') + ' ' + (c.tender_requirement || '') + ' ' + (c.requirement_type || '')).toLowerCase();
    return t.includes('document') || t.includes('submission') || t.includes('statutory') || t.includes('emd') || t.includes('tender fee') || t.includes('declaration');
  });

  const extractPages = (clauses: any[]): string => {
    const pgs = clauses.map(c => c.page_ref).filter(Boolean);
    if (pgs.length === 0) return 'Document Source';
    const unique = Array.from(new Set(pgs));
    return unique.join(', ');
  };

  const getGroupStatusAndReason = (clauses: any[], defaultPassReason: string, defaultCannotReason: string, defaultFailReason: string) => {
    if (clauses.length === 0) {
      return { status: 'CANNOT CHECK' as const, reason: defaultCannotReason };
    }
    const hasFail = clauses.some(c => c.active_status === 'NOT MATCHING' || c.active_status === 'NOT ELIGIBLE' || c.status === 'NOT MATCHING');
    const hasCannot = clauses.some(c => c.active_status === 'CANNOT BE CHECKED' || c.active_status === 'DATA MISSING');
    const allPass = clauses.every(c => c.active_status === 'MATCH' || c.status === 'MATCH');

    if (hasFail) {
      const failingClause = clauses.find(c => c.active_status === 'NOT MATCHING' || c.active_status === 'NOT ELIGIBLE');
      return {
        status: 'FAIL' as const,
        reason: failingClause ? (failingClause.active_val || failingClause.desire_value || defaultFailReason) : defaultFailReason
      };
    }
    if (hasCannot) {
      const cannotClause = clauses.find(c => c.active_status === 'CANNOT BE CHECKED' || c.active_status === 'DATA MISSING');
      return {
        status: 'CANNOT CHECK' as const,
        reason: cannotClause ? (cannotClause.active_val || defaultCannotReason) : defaultCannotReason
      };
    }
    if (allPass) {
      const firstClause = clauses[0];
      return {
        status: 'PASS' as const,
        reason: firstClause.active_val ? firstClause.active_val.replace(/->\s*100%\s*MATCH/i, '').trim() : defaultPassReason
      };
    }
    return { status: 'PASS' as const, reason: defaultPassReason };
  };

  const fin = getGroupStatusAndReason(finClauses, 'Meets turnover, net worth and solvency requirements standalone', 'Financial criteria pending verification of balance sheet/solvency', 'Falls short of financial criteria threshold');
  const tech = getGroupStatusAndReason(techClauses, 'Executed water pipeline and infrastructure projects meet technical criteria (Form-8 certified)', 'Technical experience details require certificate check', 'Does not meet technical experience criteria');
  const reg = getGroupStatusAndReason(regClauses, 'Holds verified contractor registration and licences', 'No verified contractor registration or licence certificate on record; upload required in Master DB', 'Registration class or validity not matching');
  const jv = getGroupStatusAndReason(jvClauses, 'Joint venture consortium structure complies with lead partner equity and bidding rules', 'JV rules not specified in tender or unverified', 'Consortium structure does not meet JV clauses');
  const docs = getGroupStatusAndReason(docClauses, 'Statutory documents (GST, PAN, EPF, CIN) verified; bid submission documents prepared', 'Mandatory submission checklist pending tender-specific upload', 'Mandatory submission documents missing');

  return [
    {
      id: 'financial',
      label: 'Financial',
      status: fin.status,
      reason: fin.reason,
      pages: extractPages(finClauses)
    },
    {
      id: 'technical',
      label: 'Technical',
      status: tech.status,
      reason: tech.reason,
      pages: extractPages(techClauses)
    },
    {
      id: 'registration',
      label: 'Registration and licences',
      status: reg.status,
      reason: reg.reason,
      pages: extractPages(regClauses)
    },
    {
      id: 'jv',
      label: 'JV rule',
      status: jv.status,
      reason: jv.reason,
      pages: extractPages(jvClauses)
    },
    {
      id: 'documents',
      label: 'Documents',
      status: docs.status,
      reason: docs.reason,
      pages: extractPages(docClauses)
    }
  ];
}

export interface EligibilityCheckerProps {
  initialTender?: any;
}

export const EligibilityChecker: React.FC<EligibilityCheckerProps> = ({ initialTender }) => {
  const [companies, setCompanies] = useState<CompanyRecord[]>([]);
  const [selectedPrimaryBidderId, setSelectedPrimaryBidderId] = useState<'comp-desire-01' | 'comp-ga-infra-01'>('comp-desire-01');
  const [primaryBidderPartners, setPrimaryBidderPartners] = useState<UiPrimaryBidderPartnerOption[]>([]);
  const [loadingPartners, setLoadingPartners] = useState<boolean>(false);
  const [jvMode, setJvMode] = useState<EvaluationJvMode>('desire_alone');
  const [selectedJvPartnerId, setSelectedJvPartnerId] = useState<string>('');
  const [selectedCategory, setSelectedCategory] = useState<string>('RHDS');
  const [tenderFile, setTenderFile] = useState<File | null>(null);
  const [tenderTitleInput, setTenderTitleInput] = useState<string>('');
  const [analyzing, setAnalyzing] = useState<boolean>(false);
  const [activeAnalysisOption, setActiveAnalysisOption] = useState<'desire' | 'jv' | 'combined'>('desire');
  const [report, setReport] = useState<DynamicTenderEvaluationReport | null>(null);
  const [isStoredReport, setIsStoredReport] = useState<boolean>(false);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [otherConditionsOpen, setOtherConditionsOpen] = useState<boolean>(false);
  const [processingProgress, setProcessingProgress] = useState<TenderProcessingProgressSnapshot | null>(null);
  const [resumableJob, setResumableJob] = useState<{
    job_id: string;
    storage_path: string;
    filename: string;
    tender_title?: string;
    project_category?: string;
    lead_company_id?: string;
    jv_mode?: EvaluationJvMode;
    jv_partner_id?: string;
    status: string;
    workflow_status?: string;
    pause_reason?: string | null;
    quota_state?: string;
    total_pages?: number;
    pages_processed?: number;
    pages_unresolved?: number;
    completed_batches?: number;
    total_batches?: number;
    assessment_completed?: boolean;
  } | null>(null);

  const RESUMABLE_JOB_STORAGE_KEY = 'desire_active_eligibility_job';
  const MAX_TENDER_PDF_BYTES_UI = 35 * 1024 * 1024; // 35 MB D4 maximum
  const [isExportingExcel, setIsExportingExcel] = useState<boolean>(false);
  const [excelExportError, setExcelExportError] = useState<string | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isMountedRef = useRef<boolean>(true);

  const stopPollingDurableJob = () => {
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  };

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      stopPollingDurableJob();
    };
  }, []);

  const persistResumableJob = (job: typeof resumableJob) => {
    setResumableJob(job);
    try {
      if (typeof localStorage !== 'undefined') {
        if (job) {
          localStorage.setItem(RESUMABLE_JOB_STORAGE_KEY, JSON.stringify(job));
        } else {
          localStorage.removeItem(RESUMABLE_JOB_STORAGE_KEY);
        }
      }
    } catch {}
  };

  const applyCompletedReport = (data: any, hadStreamProgress = true) => {
    const rep = data?.evaluation_report || data?.report;
    if (!rep) return false;
    if (data.pipeline) rep.pipeline = data.pipeline;
    if (data.top_card) rep.top_card = data.top_card;
    if (data.sections) rep.sections = data.sections;
    if (data.rendered_text) rep.rendered_text = data.rendered_text;
    if (data.verdict) rep.verdict = data.verdict;
    if (rep.processing_progress) {
      setProcessingProgress(rep.processing_progress);
    } else if (!hadStreamProgress) {
      setProcessingProgress(null);
    }
    if (rep.lead_company_id === 'comp-ga-infra-01' || rep.lead_company_id === 'comp-desire-01') {
      setSelectedPrimaryBidderId(rep.lead_company_id);
    }
    if (!selectedJvPartnerId || rep?.jv_evaluation?.policyStatus === 'PROHIBITED') {
      setActiveAnalysisOption('desire');
    }
    persistResumableJob(null);
    setReport(rep);
    setIsStoredReport(false);
    setAnalysisError(null);
    return true;
  };

  const startPollingDurableJob = (jobId: string, retryErrors = 0) => {
    stopPollingDurableJob();
    if (!isMountedRef.current || !jobId) return;

    pollTimerRef.current = setTimeout(async () => {
      if (!isMountedRef.current) return;
      try {
        const authHeaders = getAuthHeaders();
        const resp = await fetch(
          `${API_BASE_URL}/tender/job-status?job_id=${encodeURIComponent(jobId)}&include_result=true`,
          {
            credentials: 'include',
            headers: authHeaders,
          }
        );

        if (resp.status === 401) {
          clearUserSession();
          clearAdminSession();
          stopPollingDurableJob();
          setAnalyzing(false);
          setAnalysisError('[UNAUTHORIZED] Session expired while tracking background job. Sign in again to restore progress.');
          return;
        }

        const payload = await resp.json().catch(() => null);
        if (!resp.ok || !payload?.job) {
          if (retryErrors < 5 && isMountedRef.current) {
            startPollingDurableJob(jobId, retryErrors + 1);
            return;
          }
          stopPollingDurableJob();
          setAnalyzing(false);
          setAnalysisError(
            `[${payload?.error_type || 'JOB_STATUS_ERROR'}] ${payload?.message || `Unable to retrieve durable job status (HTTP ${resp.status}).`}`
          );
          return;
        }

        const job = payload.job;
        setProcessingProgress(buildProgressSnapshotFromDurableJob(job));

        const wfStatus = String(job.workflow_status || job.status || '').toUpperCase();
        if (wfStatus === 'EXTRACTION_COMPLETED' || wfStatus === 'COMPLETED_WITH_ERRORS') {
          let resultPayload = payload.result || null;
          if (!resultPayload && job.assessment_result_ready) {
            const resFetch = await fetch(
              `${API_BASE_URL}/tender/job-result?job_id=${encodeURIComponent(jobId)}`,
              { credentials: 'include', headers: authHeaders }
            );
            if (resFetch.ok) {
              const resJson = await resFetch.json().catch(() => null);
              resultPayload = resJson?.result || null;
            }
          }
          if (resultPayload && applyCompletedReport(resultPayload)) {
            stopPollingDurableJob();
            setAnalyzing(false);
            return;
          }
          // Extraction finalized; downstream Stages 5-9 assessment still finalizing — keep polling briefly
          if (isMountedRef.current) {
            startPollingDurableJob(jobId, 0);
          }
          return;
        }

        persistResumableJob(job);

        if (
          wfStatus === 'PAUSED_QUOTA' ||
          wfStatus === 'RETRY_PENDING' ||
          wfStatus === 'INCOMPLETE_REVIEW_REQUIRED'
        ) {
          stopPollingDurableJob();
          setAnalyzing(false);
          setAnalysisError(null);
          return;
        }

        if (wfStatus === 'FAILED') {
          stopPollingDurableJob();
          setAnalyzing(false);
          setAnalysisError(
            `[DURABLE_JOB_FAILED] ${job.pause_reason || 'Background extraction encountered a failure. You can inspect or retry from the saved checkpoint.'}`
          );
          return;
        }

        // QUEUED, RUNNING, WAITING_RATE_LIMIT -> continue background polling
        if (isMountedRef.current) {
          startPollingDurableJob(jobId, 0);
        }
      } catch {
        if (retryErrors < 5 && isMountedRef.current) {
          startPollingDurableJob(jobId, retryErrors + 1);
          return;
        }
        stopPollingDurableJob();
        setAnalyzing(false);
      }
    }, 4000);
  };

  // Restore any paused/in-progress/completed durable checkpoint on browser refresh (Phase D4)
  useEffect(() => {
    const restorePausedJob = async () => {
      try {
        if (typeof localStorage === 'undefined') return;
        const raw = localStorage.getItem(RESUMABLE_JOB_STORAGE_KEY);
        if (!raw) return;
        const saved = JSON.parse(raw);
        if (!saved?.job_id) return;
        setResumableJob(saved);
        const authHeaders = getAuthHeaders();
        const resp = await fetch(
          `${API_BASE_URL}/tender/job-status?job_id=${encodeURIComponent(saved.job_id)}&include_result=true`,
          {
            credentials: 'include',
            headers: authHeaders,
          }
        );
        if (resp.ok) {
          const payload = await resp.json().catch(() => null);
          if (payload?.job) {
            const job = payload.job;
            const wfStatus = String(job.workflow_status || job.status || '').toUpperCase();
            if (wfStatus === 'EXTRACTION_COMPLETED' && payload.result) {
              applyCompletedReport(payload.result);
            } else if (job.status === 'COMPLETED' && !job.assessment_result_ready) {
              persistResumableJob(null);
            } else if (
              wfStatus === 'QUEUED' ||
              wfStatus === 'RUNNING' ||
              wfStatus === 'WAITING_RATE_LIMIT' ||
              (wfStatus === 'EXTRACTION_COMPLETED' && !payload.result)
            ) {
              persistResumableJob(job);
              setProcessingProgress(buildProgressSnapshotFromDurableJob(job));
              setAnalyzing(true);
              startPollingDurableJob(job.job_id, 0);
            } else {
              persistResumableJob(job);
              setProcessingProgress(buildProgressSnapshotFromDurableJob(job));
            }
          }
        }
      } catch {}
    };
    restorePausedJob();
  }, []);

  // Consume initialTender if passed from Tracker / Dashboard
  useEffect(() => {
    if (initialTender) {
      if (initialTender.title) setTenderTitleInput(initialTender.title);
      if (initialTender.evaluation_report) {
        setReport(initialTender.evaluation_report);
        setIsStoredReport(true);
      }
    }
  }, [initialTender]);

  // Fetch Companies on Mount
  useEffect(() => {
    const fetchCompanies = async () => {
      try {
        const res = await fetch(`${API_BASE_URL}/companies`);
        if (res.ok) {
          const data = await res.json();
          if (data.companies && Array.isArray(data.companies)) {
            setCompanies(data.companies);
          }
        }
      } catch (e) { }
    };
    fetchCompanies();
  }, []);

  // Dynamically load eligible JV partners for the selected Primary Bidder from backend resolver
  useEffect(() => {
    let cancelled = false;
    const fetchPartnersForPrimary = async () => {
      setLoadingPartners(true);
      try {
        const res = await fetch(
          `${API_BASE_URL}/companies/partners?primary_company_id=${encodeURIComponent(selectedPrimaryBidderId)}`
        );
        if (res.ok) {
          const data = await res.json();
          if (!cancelled && Array.isArray(data?.partners)) {
            setPrimaryBidderPartners(data.partners);
          }
        } else if (!cancelled) {
          setPrimaryBidderPartners([]);
        }
      } catch {
        if (!cancelled) setPrimaryBidderPartners([]);
      } finally {
        if (!cancelled) setLoadingPartners(false);
      }
    };
    fetchPartnersForPrimary();
    return () => {
      cancelled = true;
    };
  }, [selectedPrimaryBidderId]);

  const handlePrimaryBidderChange = (nextPrimaryId: 'comp-desire-01' | 'comp-ga-infra-01') => {
    if (nextPrimaryId === selectedPrimaryBidderId) return;
    setSelectedPrimaryBidderId(nextPrimaryId);
    setSelectedJvPartnerId('');
    setActiveAnalysisOption('desire');
    setAnalysisError(null);
  };

  // Run Dynamic AI Tender Analysis (or Resume a Durable Checkpoint — Phase D4)
  const handleRunAnalysis = async (e?: React.FormEvent, resumeTarget?: NonNullable<typeof resumableJob>) => {
    if (e) e.preventDefault();
    const effectiveLeadCompanyId = resumeTarget?.lead_company_id || selectedPrimaryBidderId;
    const effectiveJvMode = resumeTarget?.jv_mode || jvMode;
    const effectiveJvPartnerId = resumeTarget?.jv_partner_id ?? selectedJvPartnerId;
    const submissionConfig = buildPrimaryBidderSubmissionPayload({
      leadCompanyId: effectiveLeadCompanyId,
      jvMode: effectiveJvMode,
      selectedJvPartnerId: effectiveJvPartnerId,
    });
    if (!submissionConfig.valid) {
      setAnalysisError(submissionConfig.error || 'Please select a valid Primary Bidder and JV Partner.');
      return;
    }
    const jvValidation = {
      valid: true,
      jvMode: submissionConfig.jv_mode,
      effectiveJvPartnerId: submissionConfig.jv_partner_id || '',
    };

    if (!resumeTarget && tenderFile && tenderFile.size > MAX_TENDER_PDF_BYTES_UI) {
      const sizeMb = (tenderFile.size / (1024 * 1024)).toFixed(1);
      setAnalysisError(`[FILE_TOO_LARGE] ${tenderFile.name} (${sizeMb} MB) exceeds the 35.0 MB maximum tender PDF limit.`);
      return;
    }

    let handoffToDurablePolling = false;
    stopPollingDurableJob();
    setReport(null);
    setAnalyzing(true);
    setAnalysisError(null);
    setIsStoredReport(false);

    const activeFilename = resumeTarget?.filename || (tenderFile ? tenderFile.name : (tenderTitleInput || 'uploaded_document.pdf'));
    const clientTracker = new ProcessingProgressTracker(activeFilename);
    clientTracker.startStage(
      'PDF_VALIDATION_AND_COUNTING',
      resumeTarget
        ? `Resuming saved durable job (${resumeTarget.pages_processed ?? 0}/${resumeTarget.total_pages ?? '?'} pages already completed)...`
        : 'Uploading PDF directly to private storage (0.0 / 35.0 MB)...'
    );
    setProcessingProgress(clientTracker.getSnapshot());

    try {
      let storagePath: string | null = resumeTarget?.storage_path || null;
      let activeJobId: string | undefined = resumeTarget?.job_id;
      const authHeaders = getAuthHeaders();

      let directFormData: FormData | null = null;
      const VERCEL_DIRECT_UPLOAD_SAFE_LIMIT_BYTES = 4 * 1024 * 1024; // 4 MB (Vercel Serverless body limit is 4.5 MB)
      if (!resumeTarget && tenderFile) {
        let signedUploadSucceeded = false;
        let signedUploadErrorDetail = '';
        try {
          const urlRes = await fetch(`${API_BASE_URL}/tender/upload-url`, {
            method: 'POST',
            credentials: 'include',
            headers: {
              'Content-Type': 'application/json',
              ...authHeaders
            },
            body: JSON.stringify({
              filename: tenderFile.name,
              fileSize: tenderFile.size,
              contentType: tenderFile.type || 'application/pdf',
            })
          });

          if (urlRes.ok) {
            const urlData = await urlRes.json().catch(() => null);
            if (urlData?.signed_url && urlData?.storage_path) {
              const MAX_UPLOAD_ATTEMPTS = 3;
              for (let attempt = 1; attempt <= MAX_UPLOAD_ATTEMPTS; attempt++) {
                try {
                  const uploadResult = await new Promise<{ ok: boolean; status: number }>((resolve, reject) => {
                    const xhr = new XMLHttpRequest();
                    xhr.open('PUT', urlData.signed_url, true);
                    xhr.setRequestHeader('Content-Type', tenderFile.type || 'application/pdf');
                    xhr.upload.onprogress = (ev) => {
                      if (ev.lengthComputable && ev.total > 0) {
                        const pct = Math.min(99, Math.round((ev.loaded / ev.total) * 100));
                        const loadedMb = (ev.loaded / (1024 * 1024)).toFixed(1);
                        const totalMb = (ev.total / (1024 * 1024)).toFixed(1);
                        clientTracker.startStage(
                          'PDF_VALIDATION_AND_COUNTING',
                          `Uploading PDF: ${loadedMb} MB / ${totalMb} MB (limit 35.0 MB) — ${pct}%${attempt > 1 ? ` (retry ${attempt}/${MAX_UPLOAD_ATTEMPTS})` : ''}`
                        );
                        setProcessingProgress(clientTracker.getSnapshot());
                      }
                    };
                    xhr.onload = () => resolve({ ok: xhr.status >= 200 && xhr.status < 300, status: xhr.status });
                    xhr.onerror = () => reject(new Error('Network error during direct private storage upload.'));
                    xhr.ontimeout = () => reject(new Error('Direct private storage upload timed out.'));
                    xhr.send(tenderFile);
                  });
                  if (uploadResult.ok) {
                    storagePath = urlData.storage_path;
                    signedUploadSucceeded = true;
                    clientTracker.startStage(
                      'PDF_VALIDATION_AND_COUNTING',
                      'PDF uploaded to private storage; scheduling durable background workflow...'
                    );
                    setProcessingProgress(clientTracker.getSnapshot());
                    break;
                  } else {
                    signedUploadErrorDetail = `Direct storage upload failed (HTTP ${uploadResult.status}).`;
                    if (uploadResult.status < 500 && uploadResult.status !== 429) break;
                  }
                } catch (putErr: any) {
                  signedUploadErrorDetail = putErr?.message || 'Direct storage upload interrupted.';
                  if (attempt < MAX_UPLOAD_ATTEMPTS) {
                    await new Promise((r) => setTimeout(r, 1000 * attempt));
                  }
                }
              }
            }
          } else {
            const errPayload = await urlRes.json().catch(() => null);
            signedUploadErrorDetail = errPayload?.message || `Upload authorization failed (HTTP ${urlRes.status}).`;
            if (urlRes.status === 401) {
              // Stale or missing session token: clear client session so LoginLanding appears immediately
              clearUserSession();
              clearAdminSession();
            }
          }
        } catch (uploadUrlErr: any) {
          signedUploadErrorDetail = uploadUrlErr?.message || 'Upload authorization request failed.';
          console.warn('[UPLOAD_URL_FALLBACK]', uploadUrlErr);
        }

        if (!signedUploadSucceeded) {
          if (tenderFile.size > VERCEL_DIRECT_UPLOAD_SAFE_LIMIT_BYTES) {
            const sizeMb = (tenderFile.size / (1024 * 1024)).toFixed(1);
            const msg = `[FILE_UPLOAD_FAILED] ${tenderFile.name} (${sizeMb} MB) exceeds Vercel's 4.5 MB direct request limit and requires direct-to-Storage upload. ${signedUploadErrorDetail || 'Private Supabase Storage is unavailable.'}`;
            setAnalysisError(msg);
            setProcessingProgress(clientTracker.failStage('PDF_VALIDATION_AND_COUNTING', msg, 'FAILED'));
            setAnalyzing(false);
            return;
          }
          // Direct multipart fallback only for small PDFs <= 4 MB
          directFormData = new FormData();
          directFormData.append('file', tenderFile);
          directFormData.append('filename', tenderFile.name);
          directFormData.append('project_category', selectedCategory);
          directFormData.append('tender_title', tenderTitleInput);
          directFormData.append('lead_company_id', submissionConfig.lead_company_id);
          directFormData.append('jv_mode', jvValidation.jvMode);
          if (jvValidation.jvMode === 'with_jv' && jvValidation.effectiveJvPartnerId) {
            directFormData.append('jv_partner_id', jvValidation.effectiveJvPartnerId);
          }
        }
      }

      // Primary path: start durable server-side background extraction when private Storage path is ready
      if (!directFormData && storagePath) {
        const startRes = await fetch(`${API_BASE_URL}/tender/start-durable-extraction`, {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            ...authHeaders,
          },
          body: JSON.stringify({
            job_id: activeJobId,
            storage_path: storagePath,
            filename: activeFilename,
            project_category: resumeTarget?.project_category || selectedCategory,
            tender_title: resumeTarget?.tender_title || tenderTitleInput,
            lead_company_id: submissionConfig.lead_company_id,
            jv_mode: jvValidation.jvMode,
            ...(jvValidation.jvMode === 'with_jv' && jvValidation.effectiveJvPartnerId
              ? { jv_partner_id: jvValidation.effectiveJvPartnerId }
              : {}),
            retry_deferred_batches: Boolean(
              resumeTarget &&
                (resumeTarget.status === 'FAILED' ||
                  resumeTarget.workflow_status === 'INCOMPLETE_REVIEW_REQUIRED')
            ),
          }),
        });

        const startData = await startRes.json().catch(() => null);
        if (!startRes.ok || startData?.status === 'error') {
          if (startRes.status === 401) {
            clearUserSession();
            clearAdminSession();
          }
          const errType = startData?.error_type || 'DURABLE_START_FAILED';
          const errMsg =
            startData?.message ||
            `Failed to start durable background extraction (HTTP ${startRes.status}).`;
          const fullMsg = `[${errType}] ${errMsg}`;
          setAnalysisError(fullMsg);
          setProcessingProgress(clientTracker.failStage('PDF_VALIDATION_AND_COUNTING', fullMsg, 'FAILED'));
          setAnalyzing(false);
          return;
        }

        const resolvedJobId = String(startData?.job_id || activeJobId || '');
        if (startData?.already_completed && resolvedJobId) {
          const doneResp = await fetch(
            `${API_BASE_URL}/tender/job-status?job_id=${encodeURIComponent(resolvedJobId)}&include_result=true`,
            { credentials: 'include', headers: authHeaders }
          );
          const donePayload = await doneResp.json().catch(() => null);
          if (donePayload?.result && applyCompletedReport(donePayload.result)) {
            setAnalyzing(false);
            return;
          }
        }

        const initialJob = startData?.job || {
          job_id: resolvedJobId,
          storage_path: storagePath,
          filename: activeFilename,
          tender_title: resumeTarget?.tender_title || tenderTitleInput,
          project_category: resumeTarget?.project_category || selectedCategory,
          lead_company_id: submissionConfig.lead_company_id,
          jv_mode: jvValidation.jvMode,
          ...(jvValidation.jvMode === 'with_jv' && jvValidation.effectiveJvPartnerId
            ? { jv_partner_id: jvValidation.effectiveJvPartnerId }
            : {}),
          status: 'QUEUED',
          workflow_status: 'QUEUED',
        };
        persistResumableJob(initialJob);
        setProcessingProgress(buildProgressSnapshotFromDurableJob(initialJob));
        if (resolvedJobId) {
          handoffToDurablePolling = true;
          startPollingDurableJob(resolvedJobId, 0);
          return;
        }
      }

      // Loop across timeout-safe serverless batch slices when server returns PAUSED_CONTINUE (Phase D4)
      let sliceCounter = 0;
      const MAX_AUTO_SLICES = 250; // Supports >1,000 pages across chunked Vercel invocations
      while (sliceCounter < MAX_AUTO_SLICES) {
        sliceCounter++;
        const streamAbortController = new AbortController();
        const INACTIVITY_TIMEOUT_MS = 180000;
        let inactivityTimer = setTimeout(() => streamAbortController.abort(), INACTIVITY_TIMEOUT_MS);
        const resetInactivityTimer = () => {
          clearTimeout(inactivityTimer);
          inactivityTimer = setTimeout(() => streamAbortController.abort(), INACTIVITY_TIMEOUT_MS);
        };

        let res: Response;
        try {
          res = await fetch(`${API_BASE_URL}/tender/analyze`, {
            method: 'POST',
            credentials: 'include',
            headers: {
              'Accept': 'application/x-ndjson, application/json',
              ...(directFormData ? {} : { 'Content-Type': 'application/json' }),
              ...authHeaders
            },
            body: directFormData || JSON.stringify({
              job_id: activeJobId,
              storage_path: storagePath,
              filename: activeFilename,
              project_category: resumeTarget?.project_category || selectedCategory,
              tender_title: resumeTarget?.tender_title || tenderTitleInput,
              lead_company_id: submissionConfig.lead_company_id,
              jv_mode: jvValidation.jvMode,
              ...(jvValidation.jvMode === 'with_jv' && jvValidation.effectiveJvPartnerId
                ? { jv_partner_id: jvValidation.effectiveJvPartnerId }
                : {}),
            }),
            signal: streamAbortController.signal
          });
        } catch (fetchErr) {
          clearTimeout(inactivityTimer);
          throw fetchErr;
        }

        const contentType = res.headers.get('content-type') || '';
        let data: any = null;
        let pausedPayload: any = null;
        let streamedError: { error_type?: string; message?: string } | null = null;
        let lastStreamProgress: TenderProcessingProgressSnapshot | null = null;

        try {
          if (res.ok && contentType.includes('application/x-ndjson') && res.body) {
            const reader = res.body.getReader();
            const decoder = new TextDecoder();
            let buffer = '';
            while (true) {
              const { value, done } = await reader.read();
              if (done) break;
              resetInactivityTimer();
              buffer += decoder.decode(value, { stream: true });
              const lines = buffer.split('\n');
              buffer = lines.pop() || '';
              for (const rawLine of lines) {
                const trimmed = rawLine.trim();
                if (!trimmed) continue;
                try {
                  const evt = JSON.parse(trimmed);
                  if (evt.type === 'progress' && evt.progress) {
                    lastStreamProgress = evt.progress;
                    setProcessingProgress(evt.progress);
                  } else if (evt.type === 'paused' && evt.payload) {
                    pausedPayload = evt.payload;
                    if (evt.payload.processing_progress) {
                      lastStreamProgress = evt.payload.processing_progress;
                      setProcessingProgress(evt.payload.processing_progress);
                    }
                  } else if (evt.type === 'result' && evt.payload) {
                    data = evt.payload;
                  } else if (evt.type === 'error') {
                    if (evt.progress) {
                      lastStreamProgress = evt.progress;
                      setProcessingProgress(evt.progress);
                    }
                    streamedError = { error_type: evt.error_type, message: evt.message };
                  }
                } catch { }
              }
            }
            if (buffer.trim()) {
              try {
                const evt = JSON.parse(buffer.trim());
                if (evt.type === 'progress' && evt.progress) {
                  lastStreamProgress = evt.progress;
                  setProcessingProgress(evt.progress);
                } else if (evt.type === 'paused' && evt.payload) {
                  pausedPayload = evt.payload;
                } else if (evt.type === 'result' && evt.payload) {
                  data = evt.payload;
                } else if (evt.type === 'error') {
                  streamedError = { error_type: evt.error_type, message: evt.message };
                }
              } catch { }
            }
          } else {
            data = await res.json().catch(() => null);
          }
        } finally {
          clearTimeout(inactivityTimer);
        }

        if (pausedPayload && pausedPayload.resumable) {
          const updatedJob = {
            job_id: pausedPayload.job_id,
            storage_path: pausedPayload.storage_path || storagePath || '',
            filename: activeFilename,
            tender_title: resumeTarget?.tender_title || tenderTitleInput,
            project_category: resumeTarget?.project_category || selectedCategory,
            lead_company_id: submissionConfig.lead_company_id,
            jv_mode: jvValidation.jvMode,
            jv_partner_id: jvValidation.effectiveJvPartnerId,
            status: pausedPayload.status,
            pause_reason: pausedPayload.pause_reason,
            quota_state: pausedPayload.quota_state,
            total_pages: pausedPayload.pages_total ?? pausedPayload.total_pages,
            pages_processed: pausedPayload.pages_extracted_successfully ?? pausedPayload.pages_processed,
            completed_batches: pausedPayload.completed_batches,
            total_batches: pausedPayload.total_batches,
          };
          persistResumableJob(updatedJob);
          activeJobId = updatedJob.job_id;
          storagePath = updatedJob.storage_path;
          directFormData = null;

          const blockingFailedBatches =
            typeof pausedPayload.blocking_failed_batches === 'number'
              ? pausedPayload.blocking_failed_batches
              : Number(pausedPayload.failed_batches || 0);
          const hasUnresolvedFailedBatches = blockingFailedBatches > 0;
          if (pausedPayload.status === 'PAUSED_CONTINUE' && !hasUnresolvedFailedBatches) {
            continue; // Seamless auto-continuation across serverless timeout boundary
          }
          // Quota or retry pause — stop auto-looping and let user resume safely
          setAnalysisError(null);
          break;
        }

        if (streamedError) {
          const errType = streamedError.error_type || 'SERVER_ERROR';
          const errMsg = streamedError.message || 'Tender analysis paused or failed during Vision processing.';
          setAnalysisError(`[${errType}] ${errMsg}`);
          if (!lastStreamProgress) {
            setProcessingProgress(clientTracker.failStage('GEMINI_VISION_READING', errMsg, 'FAILED'));
          }
          break;
        } else if (res.ok && data && data.status !== 'error') {
          const rep = data.evaluation_report || data.report;
          if (rep) {
            if (data.pipeline) rep.pipeline = data.pipeline;
            if (data.top_card) rep.top_card = data.top_card;
            if (data.sections) rep.sections = data.sections;
            if (data.rendered_text) rep.rendered_text = data.rendered_text;
            if (data.verdict) rep.verdict = data.verdict;
            if (rep.processing_progress) {
              setProcessingProgress(rep.processing_progress);
            } else if (!lastStreamProgress) {
              // Never fabricate 9 completed Vision stages or 0/0 pages = 100% for non-Vision / Legacy JSON responses
              setProcessingProgress(null);
            }
            if (!selectedJvPartnerId || rep?.jv_evaluation?.policyStatus === 'PROHIBITED') {
              setActiveAnalysisOption('desire');
            }
            persistResumableJob(null);
            setReport(rep);
            setIsStoredReport(false);
          } else {
            const msg = '[AI_RESPONSE_INVALID] Tender analysis service returned an empty report.';
            setAnalysisError(msg);
            setProcessingProgress(clientTracker.failStage('FINAL_REPORT_GENERATION', msg, 'FAILED'));
          }
          break;
        } else {
          const errorType = data?.error_type || 'SERVER_ERROR';
          const errorMsg = data?.message || data?.detail || `Server returned HTTP ${res.status}.`;
          setAnalysisError(`[${errorType}] ${errorMsg}`);
          setProcessingProgress(clientTracker.failStage('GEMINI_VISION_READING', errorMsg, 'FAILED'));
          break;
        }
      }
    } catch (e: any) {
      console.error('Tender analysis error:', e);
      const isScriptError = e instanceof ReferenceError || e instanceof TypeError || e?.name === 'ReferenceError' || e?.name === 'TypeError';
      const isTimeout = e?.name === 'AbortError' || e?.message?.includes('timeout') || e?.message?.includes('aborted');

      let errType: string;
      let errMsg: string;

      if (isScriptError) {
        errType = 'FRONTEND_SCRIPT_ERROR';
        errMsg = `Client UI runtime error: ${e?.name || 'Error'}: ${e?.message || String(e)}`;
      } else if (isTimeout) {
        errType = 'AI_TIMEOUT';
        errMsg = 'No progress received from the analysis server for 180s. Please retry or resume from checkpoint.';
      } else {
        errType = 'NETWORK_ERROR';
        errMsg = `Failed to communicate with analysis server: ${e?.message || String(e)}`;
      }

      setAnalysisError(`[${errType}] ${errMsg}`);
      setProcessingProgress((prev) => {
        if (prev && prev.totalPages > 0) {
          return {
            ...prev,
            overallStatus: 'FAILED',
            errorMessage: errMsg,
            statusMessage: errMsg,
            stages: prev.stages.map((s) =>
              s.key === prev.currentStage ? { ...s, status: 'FAILED', detail: errMsg } : s
            ),
            updatedAt: new Date().toISOString(),
          };
        }
        return clientTracker.failStage('GEMINI_VISION_READING', errMsg, 'FAILED');
      });
    } finally {
      if (!handoffToDurablePolling) {
        setAnalyzing(false);
      }
    }
  };

  const activePrimaryShortLabel =
    selectedPrimaryBidderId === 'comp-ga-infra-01' ? 'GA Infra' : 'Desire Energy';
  const activePrimaryLegalName =
    selectedPrimaryBidderId === 'comp-ga-infra-01'
      ? 'GA INFRA PRIVATE LIMITED'
      : 'DESIRE ENERGY SOLUTIONS PRIVATE LIMITED';

  // Merge platform companies with primary-bidder-resolved historical partners so resolveJvSelection
  // always resolves partner names accurately for both Desire Energy and GA Infra.
  const mergedPartnerCompanies: CompanyRecord[] = [
    ...companies,
    ...primaryBidderPartners
      .filter((p) => !companies.some((c) => c.id === p.partnerId))
      .map((p) => ({
        id: p.partnerId,
        name: p.partnerName,
        type: p.entityType || 'JV Partner',
      } as CompanyRecord)),
  ];

  // Fallback Desire Energy partner list only when backend partners endpoint has not responded yet
  const desireFallbackPartners: UiPrimaryBidderPartnerOption[] = companies
    .filter(
      (c) =>
        c.type === 'JV Partner' &&
        c.id !== 'comp-desire-01' &&
        c.id !== 'comp-ga-infra-01' &&
        !c.id.includes('baba-construction') &&
        !c.id.includes('ssg-jaipur') &&
        !c.id.includes('dara-01') &&
        !c.id.includes('brccpl') &&
        !c.id.includes('lahoty-buildcon') &&
        !c.id.includes('spv')
    )
    .map((c) => ({
      partnerId: c.id,
      partnerName: c.name,
      entityType: c.type,
      averageTurnover: typeof c.average_turnover === 'number' ? c.average_turnover : null,
      netWorth: typeof c.net_worth === 'number' ? c.net_worth : null,
    }));

  const selectablePartnerOptions: UiPrimaryBidderPartnerOption[] =
    primaryBidderPartners.length > 0
      ? primaryBidderPartners.map((p) => {
          const matchedComp = companies.find((c) => c.id === p.partnerId);
          return {
            ...p,
            averageTurnover:
              p.averageTurnover ??
              (typeof matchedComp?.average_turnover === 'number' ? matchedComp.average_turnover : null),
            netWorth:
              p.netWorth ??
              (typeof matchedComp?.net_worth === 'number' ? matchedComp.net_worth : null),
          };
        })
      : selectedPrimaryBidderId === 'comp-desire-01'
        ? desireFallbackPartners
        : [];

  const reportLeadCompanyId = String(
    (report as any)?.lead_company_id ||
      (report as any)?.perspectives?.lead_company_id ||
      (report as any)?.company_profiles?.lead?.companyId ||
      selectedPrimaryBidderId
  ).trim();
  const reportLeadDisplayShort =
    reportLeadCompanyId === 'comp-desire-01'
      ? 'Desire Energy'
      : String(
          (report as any)?.lead_company_name ||
            (report as any)?.perspectives?.lead_company_name ||
            (report as any)?.company_profiles?.lead?.companyName ||
            'GA INFRA PRIVATE LIMITED'
        ).trim();
  const reportLeadLegalName = String(
    (report as any)?.lead_company_name ||
      (report as any)?.company_profiles?.lead?.companyName ||
      (reportLeadCompanyId === 'comp-ga-infra-01'
        ? 'GA INFRA PRIVATE LIMITED'
        : 'DESIRE ENERGY SOLUTIONS PRIVATE LIMITED')
  ).trim();
  const reportLeadCin = String(
    (report as any)?.company_profiles?.lead?.cin ||
      (report as any)?.perspectives?.desire?.company_profile?.cin ||
      (reportLeadCompanyId === 'comp-desire-01' ? 'U40106RJ2011PTC034878' : 'Unavailable')
  ).trim() || 'Unavailable';

  const jvResolution = resolveJvSelection(selectedJvPartnerId, mergedPartnerCompanies, report);
  const jvComp = jvResolution.selectedPartner;

  // Dynamic clause & score evaluator for each perspective (Desire alone / JV alone / Combined)
  const getPerspectiveData = () => {
    if (!report) return null;
    if (isVisionPipelineReport(report)) {
      return deriveVisionPerspectiveData(report, jvResolution, activeAnalysisOption);
    }
    const rawClauses = report.clauses_breakdown || [];

    // Extract Header Details (10 Fields)
    const headerDetails = extractTenderHeader(report, rawClauses);

    // Compute Dynamic Page Ranges
    const pageNums = rawClauses.map(c => parseInt(String(c.page_ref || '').replace(/\D/g, ''))).filter(n => !isNaN(n) && n > 0);
    const minPage = pageNums.length > 0 ? Math.min(...pageNums) : 1;
    const maxPage = pageNums.length > 0 ? Math.max(...pageNums) : 1;
    const dynamicPageRange = `pp. ${minPage}-${maxPage}`;

    // Separate into (a) Qualification Criteria, (b) Mandatory Submissions, and (c) Contract Terms
    const qualificationClauses = rawClauses.filter(c => c.is_eligibility_criterion !== false && c.clause_group !== 'mandatory_submission' && c.clause_group !== 'contract_term');
    const submissionClauses = rawClauses.filter(c => c.clause_group === 'mandatory_submission' || (c.is_eligibility_criterion === false && c.clause_group !== 'contract_term'));
    const contractClauses = rawClauses.filter(c => c.clause_group === 'contract_term');

    // Consolidate Alternative Clauses: Alternatives are ONE criterion and pass if any alternative passes!
    const consolidatedMap = new Map<string, any[]>();
    for (const c of qualificationClauses) {
      const isAlt = c.is_alternative || c.tender_requirement?.toLowerCase().includes('scenario 1') || c.tender_requirement?.toLowerCase().includes('scenario 2') || c.tender_requirement?.toLowerCase().includes('constructed or maintained') || c.clause_title?.toLowerCase().includes('scenario');
      const altKey = isAlt ? (c.alternative_group || 'alternative_set_1') : `${c.clause_no}_${c.clause_title}`;
      if (!consolidatedMap.has(altKey)) consolidatedMap.set(altKey, []);
      consolidatedMap.get(altKey)!.push(c);
    }

    const evaluatePerspective = (mode: 'desire' | 'jv' | 'combined') => {
      const activeConsolidated: any[] = [];

      consolidatedMap.forEach((group: any[]) => {
        const groupEvaluations = group.map((c: any) => {
          let val = c.combined_value;
          let status: string = (c.status as any) || 'MATCH';
          let pct = 100;

          let dStatus: string = (c.desire_status as any) || 'MATCH';
          const dVal = (c.desire_value || '').toLowerCase();
          if (c.desire_status === 'CANNOT BE CHECKED' || c.desire_status === 'DATA MISSING' || c.desire_status === 'DATA NOT AVAILABLE' || dVal.includes('data not available') || dVal.includes('cannot be checked')) {
            dStatus = 'CANNOT BE CHECKED';
          } else if (c.desire_status === 'NOT ELIGIBLE' || c.desire_status === 'NOT MATCHING' || dVal.includes('lacks') || dVal.includes('0%')) {
            dStatus = 'NOT ELIGIBLE';
          }

          let jStatus: string = (c.jv_status as any) || 'MATCH';
          const jVal = (c.jv_value || '').toLowerCase();
          if (c.jv_status === 'CANNOT BE CHECKED' || c.jv_status === 'DATA MISSING' || c.jv_status === 'DATA NOT AVAILABLE' || jVal.includes('data not available') || jVal.includes('cannot be checked')) {
            jStatus = 'CANNOT BE CHECKED';
          } else if (c.jv_status === 'NOT ELIGIBLE' || c.jv_status === 'NOT MATCHING' || jVal.includes('lacks') || jVal.includes('0%')) {
            jStatus = 'NOT ELIGIBLE';
          }

          if (mode === 'desire') {
            val = c.desire_value || '';
            status = dStatus;
            pct = typeof c.desire_pct === 'number' ? c.desire_pct : (status === 'MATCH' ? 100 : 0);
          } else if (mode === 'jv') {
            val = c.jv_value || '';
            status = jStatus;
            pct = typeof c.jv_pct === 'number' ? c.jv_pct : (status === 'MATCH' ? 100 : 0);
          } else {
            val = c.combined_value || `${c.desire_value || ''} + ${c.jv_value || ''}`;
            if (dStatus === 'MATCH' || jStatus === 'MATCH' || c.status === 'MATCH') {
              status = 'MATCH';
              pct = 100;
            } else if (dStatus === 'CANNOT BE CHECKED' && jStatus === 'CANNOT BE CHECKED') {
              status = 'CANNOT BE CHECKED';
              pct = 0;
            } else {
              status = 'NOT ELIGIBLE';
              pct = 0;
            }
          }

          return { ...c, active_val: val, active_status: status, active_pct: pct };
        });

        if (groupEvaluations.length === 1) {
          activeConsolidated.push(groupEvaluations[0]);
        } else {
          // Alternatives are ONE criterion and pass if ANY alternative passes!
          const anyMatch = groupEvaluations.find((g: any) => g.active_status === 'MATCH');
          const anyCannotCheck = groupEvaluations.some((g: any) => g.active_status === 'CANNOT BE CHECKED');

          const rep = { ...groupEvaluations[0] };
          rep.clause_title = `${groupEvaluations[0].clause_title} (Scenario 1 OR 2 / Alternatives)`;
          rep.is_alternative_set = true;
          rep.alternative_options = groupEvaluations;

          if (anyMatch) {
            rep.active_status = 'MATCH';
            rep.active_pct = 100;
            rep.active_val = `MATCH (Alternative Passed via ${anyMatch.clause_no || 'Option'}): ${anyMatch.active_val}`;
          } else if (anyCannotCheck) {
            rep.active_status = 'CANNOT BE CHECKED';
            rep.active_pct = 0;
            rep.active_val = 'CANNOT BE CHECKED — Missing data across alternatives';
          } else {
            rep.active_status = 'NOT ELIGIBLE';
            rep.active_pct = 0;
            rep.active_val = 'NOT ELIGIBLE — Failed all evaluated alternatives';
          }

          activeConsolidated.push(rep);
        }
      });

      // 5-Group Ordering: Registration -> JV Rule -> Financial -> Technical -> Certificate Rules
      activeConsolidated.sort((a, b) => {
        const ga = getCriterionGroup(a);
        const gb = getCriterionGroup(b);
        return ga.rank - gb.rank;
      });

      // Split into Checked vs Unchecked Qualification Criteria
      const checkedCriteria = activeConsolidated.filter(c => c.active_status !== 'CANNOT BE CHECKED' && c.active_status !== 'DATA MISSING');
      const uncheckedCriteria = activeConsolidated.filter(c => c.active_status === 'CANNOT BE CHECKED' || c.active_status === 'DATA MISSING');
      const passedCriteria = checkedCriteria.filter(c => c.active_status === 'MATCH');

      // Strict scoring formula: Score = passed ÷ checked qualification criteria!
      const calcScore = checkedCriteria.length > 0
        ? Math.min(100, Math.round((passedCriteria.length / checkedCriteria.length) * 100))
        : 100;

      // Eligible ONLY if every criterion was checked and passed!
      const isEligible = activeConsolidated.length > 0 && uncheckedCriteria.length === 0 && passedCriteria.length === activeConsolidated.length;

      return {
        score: calcScore,
        pctStr: `${calcScore}%`,
        isEligible,
        allCriteria: activeConsolidated,
        checkedCriteria,
        uncheckedCriteria,
        passedCriteria,
        counts: {
          total_criteria: activeConsolidated.length,
          checked_count: checkedCriteria.length,
          matched: passedCriteria.length,
          not_eligible: checkedCriteria.filter(c => c.active_status === 'NOT ELIGIBLE' || c.active_status === 'NOT MATCHING').length,
          data_missing: uncheckedCriteria.length,
          submission_items: submissionClauses.length,
          contract_items: contractClauses.length
        }
      };
    };

    const desireEval = evaluatePerspective('desire');
    const jvEval = evaluatePerspective('jv');
    const combinedEval = evaluatePerspective('combined');

    const activeEval = activeAnalysisOption === 'desire' ? desireEval : activeAnalysisOption === 'jv' ? jvEval : combinedEval;

    const jvDisplayName = jvComp?.name || 'No JV Partner Selected';
    let badge = `OPTION 3 — DESIRE + ${jvDisplayName} COMBINED`;
    let entityName = `Combined JV Consortium (Desire Energy + ${jvDisplayName})`;
    let verdict = 'Eligible Through JV';
    let recommendation = `BID (Combined Consortium achieves ${activeEval.pctStr} qualification)`;

    if (activeAnalysisOption === 'desire' || !jvComp) {
      badge = 'OPTION 1 — DESIRE ENERGY ALONE';
      entityName = 'Desire Energy Alone';
      if (activeEval.isEligible) {
        verdict = 'Eligible Standalone';
        recommendation = `BID STANDALONE — Desire Energy satisfies 100% of checked criteria (No JV Consortium Required)`;
      } else if (activeEval.uncheckedCriteria.length > 0 && activeEval.passedCriteria.length === activeEval.checkedCriteria.length) {
        verdict = `Cannot determine: ${activeEval.uncheckedCriteria.length} criteria need data`;
        recommendation = `MANUAL ENTRY NEEDED — ${activeEval.uncheckedCriteria.length} criteria lack company data. All ${activeEval.checkedCriteria.length} checked criteria passed.`;
      } else {
        verdict = 'Ineligible Standalone';
        recommendation = `JV MANDATORY — Desire Energy satisfies ${activeEval.pctStr} of checked criteria (gaps in technical experience or thresholds)`;
      }
    } else if (activeAnalysisOption === 'jv') {
      badge = `OPTION 2 — ${jvDisplayName.toUpperCase()} ALONE`;
      entityName = `${jvDisplayName} Alone`;
      if (activeEval.isEligible) {
        verdict = 'Partner Fully Qualified Standalone';
        recommendation = `PARTNER QUALIFIED STANDALONE — ${jvDisplayName} satisfies 100% of criteria standalone.`;
      } else if (activeEval.uncheckedCriteria.length > 0 && activeEval.passedCriteria.length === activeEval.checkedCriteria.length) {
        verdict = `Cannot determine: ${activeEval.uncheckedCriteria.length} criteria need data`;
        recommendation = `PARTNER DATA PENDING — ${activeEval.uncheckedCriteria.length} criteria need partner verification.`;
      } else {
        verdict = 'Partner Ineligible Standalone';
        recommendation = `INSUFFICIENT STANDALONE — ${jvDisplayName} satisfies ${activeEval.pctStr} standalone. Must join Desire Energy via Option 3 Consortium.`;
      }
    } else {
      const isNewEngine = Boolean(report?.top_card || report?.rendered_text);
      if (isNewEngine && report?.verdict) {
        verdict = report.verdict;
      } else {
        if (desireEval.isEligible) {
          verdict = 'Fully Eligible Consortium (Desire Already 100% Standalone Qualified)';
          recommendation = `BID STANDALONE OR CONSORTIUM — Desire Energy is 100% Standalone Qualified. Formed JV with ${jvDisplayName} for financial pooling.`;
        } else if (activeEval.isEligible) {
          verdict = 'Fully Eligible Through JV Consortium';
          recommendation = `BID THROUGH JV CONSORTIUM — Desire Energy + ${jvDisplayName} satisfies 100% of qualification criteria.`;
        } else if (activeEval.uncheckedCriteria.length > 0 && activeEval.passedCriteria.length === activeEval.checkedCriteria.length) {
          verdict = `Cannot determine: ${activeEval.uncheckedCriteria.length} criteria need data`;
          recommendation = `CONSORTIUM DATA PENDING — ${activeEval.uncheckedCriteria.length} criteria need verified documents. All ${activeEval.checkedCriteria.length} checked criteria passed.`;
        } else {
          verdict = 'Ineligible Through JV';
          recommendation = `REVIEW GAPS — Consortium achieves ${activeEval.pctStr} qualification.`;
        }
      }
    }

    const isNewEngine = Boolean(report?.top_card || report?.rendered_text);
    if (isNewEngine && report?.verdict) {
      verdict = report.verdict;
    }

    return {
      badge,
      entityName,
      verdict,
      isNewEngine,
      rendered_text: report?.rendered_text,
      score: activeEval.score,
      fulfilled_pct: activeEval.pctStr,
      recommendation,
      headerDetails,
      dynamicPageRange,
      totalClauseCount: rawClauses.length,
      executive_summary: fmtVal(report.executive_summary || report.summary_line, 'Tender evaluation report ready.'),
      summary_counts: activeEval.counts,
      checkedCriteria: activeEval.checkedCriteria,
      uncheckedCriteria: activeEval.uncheckedCriteria,
      submissionClauses,
      contractClauses,
      topSummaryItems: getTopSummaryItems(activeEval.allCriteria, submissionClauses, report?.top_card),
      tabScores: {
        desire: desireEval.pctStr,
        jv: jvEval.pctStr,
        combined: combinedEval.pctStr
      }
    };
  };

  const perspective = getPerspectiveData();

  // Printable PDF Export Handler (UNCHANGED)
  const handleDownloadPdf = () => {
    if (!report || !perspective) return;

    const printWindow = window.open('', '_blank');
    if (!printWindow) {
      alert('Please allow popups to download the PDF report.');
      return;
    }

    const html = buildPrintableEligibilityReportHtml(report, perspective, getBuildStamp());
    printWindow.document.write(html);
    printWindow.document.close();
  };

  // Real Excel (.xlsx) Export Handler — generated server-side from the exact same structured assessment data
  const handleDownloadExcel = async () => {
    if (!report || !perspective || isExportingExcel) return;
    setIsExportingExcel(true);
    setExcelExportError(null);
    try {
      const response = await fetch(`${API_BASE_URL}/tender/export-excel`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...getAuthHeaders(),
        },
        body: JSON.stringify({
          report,
          perspective,
          job_id: resumableJob?.job_id || report?.tender_id || undefined,
        }),
      });

      if (!response.ok) {
        let errMessage = `Excel export failed (HTTP ${response.status}).`;
        try {
          const errJson = await response.json();
          if (errJson?.message) errMessage = errJson.message;
        } catch {}
        setExcelExportError(errMessage);
        return;
      }

      const blob = await response.blob();
      const disposition = response.headers.get('Content-Disposition') || '';
      const filenameMatch = disposition.match(/filename="?([^"]+)"?/i);
      const fallbackSlug = String(report.filename || report.tender_title || 'Tender')
        .replace(/\.pdf$/i, '')
        .replace(/[^a-zA-Z0-9_-]+/g, '_')
        .slice(0, 64);
      const downloadName = filenameMatch?.[1] || `${fallbackSlug || 'Tender'}_Eligibility_Result.xlsx`;

      const url = window.URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = downloadName;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.URL.revokeObjectURL(url);
    } catch (err: any) {
      setExcelExportError(err?.message || 'Unable to download Excel workbook. Please try again.');
    } finally {
      setIsExportingExcel(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header Bar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 glass-card p-6 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0b1426]">
        <div className="flex items-center space-x-3">
          <div className="p-2.5 rounded-xl bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-400 border border-emerald-300 dark:border-emerald-800">
            <Sparkles className="w-6 h-6 animate-pulse" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-slate-900 dark:text-white tracking-wide">Dynamic AI Tender Eligibility Engine</h1>
            <p className="text-xs text-slate-600 dark:text-slate-400 font-medium">
              Upload ANY tender PDF to dynamically extract clauses &amp; evaluate {activePrimaryShortLabel} Alone vs JV Alone vs {activePrimaryShortLabel} + JV.
            </p>
          </div>
        </div>
      </div>

      {/* Upload Tender & Analysis Toolbar */}
      <form onSubmit={handleRunAnalysis} className="glass-card p-6 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-4 bg-white dark:bg-[#0b1426]">
        {analysisError && (
          <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800 flex items-center space-x-3 text-rose-800 dark:text-rose-200 text-xs font-medium">
            <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{analysisError}</span>
          </div>
        )}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {/* File Upload Box */}
          <div className="md:col-span-2 space-y-1">
            <label className="text-[11px] font-mono text-slate-700 dark:text-slate-300 font-medium uppercase tracking-wider">
              Upload Tender PDF (or Select Working Project)
            </label>
            <div className="flex items-center space-x-3">
              <label className="flex-1 flex items-center justify-between px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-[#15233c] border border-slate-200 dark:border-[#263752] cursor-pointer hover:border-emerald-500 transition-all">
                <span className="text-xs text-slate-600 dark:text-slate-300 truncate">
                  {tenderFile ? tenderFile.name : tenderTitleInput}
                </span>
                <Upload className="w-4 h-4 text-emerald-600 shrink-0 ml-2" />
                <input
                  type="file"
                  accept=".pdf,.doc,.docx"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) {
                      setTenderFile(f);
                      setTenderTitleInput(f.name);
                      setReport(null);
                      setAnalysisError(null);
                    }
                  }}
                />
              </label>
            </div>
          </div>

          {/* Project Category */}
          <div className="space-y-1">
            <label className="text-[11px] font-mono text-slate-700 dark:text-slate-300 font-medium uppercase tracking-wider">Tender Category</label>
            <select
              value={selectedCategory}
              onChange={(e) => setSelectedCategory(e.target.value)}
              className="w-full bg-slate-100 dark:bg-[#15233c] border border-slate-200 dark:border-[#263752] rounded-xl px-3 py-2.5 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
            >
              <option value="RHDS">RHDS Jal Jeevan Mission Rural Water Scheme</option>
              <option value="STP">STP & Sewerage Package (AMRUT 2.0)</option>
              <option value="SOLAR">Solar PV EPC Project</option>
              <option value="KUSUM">PM-Kusum Component-B Solar Pumps</option>
              <option value="EPC">Turnkey Civil & Pipeline EPC</option>
              <option value="ESCO">ESCO Energy Efficiency Pumping</option>
            </select>
          </div>
        </div>

        {/* Primary Bidder Selection (Phase GA-Infra-05) */}
        <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-400">
              Primary Bidder
            </span>
            <span className="text-[11px] font-mono text-emerald-700 dark:text-emerald-400 font-semibold">
              Active: {activePrimaryLegalName}
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3" role="radiogroup" aria-label="Primary Bidder">
            <button
              type="button"
              role="radio"
              aria-checked={selectedPrimaryBidderId === 'comp-desire-01'}
              onClick={() => handlePrimaryBidderChange('comp-desire-01')}
              className={`p-3 rounded-xl border text-left transition-all cursor-pointer flex items-center justify-between gap-3 ${
                selectedPrimaryBidderId === 'comp-desire-01'
                  ? 'border-emerald-600 bg-emerald-50/70 dark:bg-emerald-950/30 ring-2 ring-emerald-500/30'
                  : 'border-slate-200 dark:border-[#263752] bg-slate-50 dark:bg-[#15233c] hover:border-slate-300 dark:hover:border-slate-600'
              }`}
            >
              <div>
                <div className="text-xs font-bold text-slate-900 dark:text-white">Desire Energy</div>
                <div className="text-[11px] font-mono text-slate-600 dark:text-slate-400">
                  DESIRE ENERGY SOLUTIONS PRIVATE LIMITED
                </div>
              </div>
              {selectedPrimaryBidderId === 'comp-desire-01' && (
                <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded bg-emerald-700 text-white shrink-0">
                  SELECTED
                </span>
              )}
            </button>

            <button
              type="button"
              role="radio"
              aria-checked={selectedPrimaryBidderId === 'comp-ga-infra-01'}
              onClick={() => handlePrimaryBidderChange('comp-ga-infra-01')}
              className={`p-3 rounded-xl border text-left transition-all cursor-pointer flex items-center justify-between gap-3 ${
                selectedPrimaryBidderId === 'comp-ga-infra-01'
                  ? 'border-emerald-600 bg-emerald-50/70 dark:bg-emerald-950/30 ring-2 ring-emerald-500/30'
                  : 'border-slate-200 dark:border-[#263752] bg-slate-50 dark:bg-[#15233c] hover:border-slate-300 dark:hover:border-slate-600'
              }`}
            >
              <div>
                <div className="text-xs font-bold text-slate-900 dark:text-white">GA Infra</div>
                <div className="text-[11px] font-mono text-slate-600 dark:text-slate-400">
                  GA INFRA PRIVATE LIMITED
                </div>
              </div>
              {selectedPrimaryBidderId === 'comp-ga-infra-01' && (
                <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded bg-emerald-700 text-white shrink-0">
                  SELECTED
                </span>
              )}
            </button>
          </div>
        </div>

        {/* JV Partner Selection Toolbar */}
        <div className="flex flex-col sm:flex-row items-center justify-between gap-4 pt-3 border-t border-slate-200 dark:border-slate-800">
          <div className="flex flex-wrap items-center gap-3 w-full sm:w-auto">
            <div className="inline-flex rounded-xl border border-slate-200 dark:border-[#263752] bg-slate-100 dark:bg-[#15233c] p-0.5">
              <button
                type="button"
                onClick={() => {
                  setJvMode('desire_alone');
                  setSelectedJvPartnerId('');
                  setActiveAnalysisOption('desire');
                  setAnalysisError(null);
                }}
                className={`px-3 py-1 rounded-lg text-xs font-bold transition cursor-pointer ${jvMode === 'desire_alone'
                  ? 'bg-emerald-700 text-white shadow-xs'
                  : 'text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
              >
                {activePrimaryShortLabel} Alone
              </button>
              <button
                type="button"
                onClick={() => {
                  setJvMode('with_jv');
                  setAnalysisError(null);
                }}
                className={`px-3 py-1 rounded-lg text-xs font-bold transition cursor-pointer ${jvMode === 'with_jv'
                  ? 'bg-emerald-700 text-white shadow-xs'
                  : 'text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
              >
                {activePrimaryShortLabel} + JV
              </button>
            </div>
            <GitMerge className="w-4 h-4 text-emerald-600 shrink-0" />
            <span className="text-xs text-slate-700 dark:text-slate-300 font-medium">
              Select JV Partner for {activePrimaryShortLabel}:
            </span>
            <select
              aria-label="Select JV Partner"
              value={selectedJvPartnerId}
              disabled={loadingPartners}
              onChange={(e) => {
                const nextId = e.target.value;
                setSelectedJvPartnerId(nextId);
                if (nextId) {
                  setJvMode('with_jv');
                  setAnalysisError(null);
                } else {
                  setActiveAnalysisOption('desire');
                }
              }}
              className="bg-slate-100 dark:bg-[#15233c] border border-slate-200 dark:border-[#263752] rounded-xl px-3 py-1.5 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500 font-mono max-w-full"
            >
              <option value="">
                {loadingPartners ? `Loading ${activePrimaryShortLabel} partners...` : 'Select JV Partner'}
              </option>
              {selectablePartnerOptions.map((partner) => (
                <option key={partner.partnerId} value={partner.partnerId}>
                  {formatPrimaryBidderPartnerOptionLabel(partner)}
                </option>
              ))}
            </select>
            {jvMode === 'with_jv' && !selectedJvPartnerId && (
              <span className="text-[11px] font-mono text-amber-700 dark:text-amber-300 font-semibold">
                Select a partner required
              </span>
            )}
          </div>

          <button
            type="submit"
            disabled={analyzing}
            className="w-full sm:w-auto px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-lg shadow-emerald-900/20 flex items-center justify-center space-x-2 transition-all cursor-pointer"
          >
            {analyzing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
            <span>Analyze Tender with AI Engine</span>
          </button>
        </div>
      </form>

      {/* Genuine Event-Driven PDF Processing Progress Panel */}
      <ProcessingProgressPanel progress={processingProgress} />

      {/* Durable Checkpoint Pause / Resume Banner (Phase D4) */}
      {resumableJob && (resumableJob as any).resumable !== false && !analyzing && (
        <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/70 border-2 border-amber-400 dark:border-amber-600 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 text-amber-950 dark:text-amber-100 shadow-sm">
          <div className="space-y-1">
            <div className="flex items-center space-x-2">
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-mono font-bold uppercase bg-amber-200 dark:bg-amber-900 text-amber-900 dark:text-amber-200">
                {resumableJob.status === 'PAUSED_QUOTA'
                  ? 'Paused — API Quota'
                  : resumableJob.status === 'PAUSED_RETRY' || resumableJob.workflow_status === 'RETRY_PENDING'
                    ? 'Paused — Retry Required'
                    : resumableJob.workflow_status === 'INCOMPLETE_REVIEW_REQUIRED'
                      ? 'Paused — Manual Review Required'
                      : resumableJob.status === 'QUEUED' || resumableJob.workflow_status === 'QUEUED'
                        ? 'Queued — Background Extraction'
                        : 'Resumable Checkpoint Saved'}
              </span>
              <span className="text-xs font-semibold">{resumableJob.filename}</span>
            </div>
            <p className="text-xs text-amber-800 dark:text-amber-200">
              Progress saved: <strong>{resumableJob.pages_processed ?? 0} / {resumableJob.total_pages ?? '?'} pages</strong> ({resumableJob.completed_batches ?? 0}/{resumableJob.total_batches ?? '?'} batches).{' '}
              {resumableJob.pause_reason || 'Resume from the last completed batch without losing extracted criteria or re-reading finished pages.'}
            </p>
          </div>
          <div className="flex items-center space-x-2 shrink-0">
            <button
              type="button"
              onClick={() => handleRunAnalysis(undefined, resumableJob)}
              className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white font-bold text-xs shadow cursor-pointer"
            >
              Resume Assessment
            </button>
            <button
              type="button"
              onClick={() => persistResumableJob(null)}
              className="px-3 py-2 rounded-xl bg-white/80 dark:bg-slate-800 border border-amber-300 dark:border-amber-700 text-amber-900 dark:text-amber-200 font-semibold text-xs cursor-pointer"
            >
              Discard
            </button>
          </div>
        </div>
      )}

      {/* Non-Tender Document Rejection Alert */}
      {report && report.is_rejected_non_tender && (
        <div className="p-8 rounded-2xl bg-rose-50 dark:bg-rose-950/80 border-2 border-rose-400 dark:border-rose-700 space-y-4 animate-fadeIn text-center">
          <div className="w-16 h-16 rounded-2xl bg-rose-100 dark:bg-rose-900/80 text-rose-700 dark:text-rose-300 flex items-center justify-center mx-auto">
            <AlertTriangle className="w-8 h-8" />
          </div>
          <div className="space-y-1">
            <span className="px-3 py-1 rounded-full text-xs font-mono font-bold bg-rose-200 text-rose-900 border border-rose-300 uppercase">
              Match Score: 0% — Ineligible (Non-Tender File)
            </span>
            <h3 className="text-xl font-bold text-rose-900 dark:text-rose-100 pt-2">
              Document Rejected — Non-Tender Document Detected
            </h3>
            <p className="text-xs text-rose-700 dark:text-rose-300 font-medium max-w-lg mx-auto leading-relaxed">
              The AI Document Verification Engine verified that this file is an Invoice, Bill, or Receipt and contains ZERO tender bidding clauses or qualification criteria.
            </p>
          </div>
          <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-800 text-xs text-slate-800 dark:text-slate-200 font-mono text-left max-w-2xl mx-auto leading-relaxed">
            {report.executive_summary}
          </div>
        </div>
      )}

      {/* AI Summary Dashboard Cards */}
      {report && !report.is_rejected_non_tender && perspective && (
        <div key={`${report.tender_id || tenderFile?.name || 'report'}-${report.tender_title || ''}`} className="space-y-6">
          {/* Directive 6: Stored Report Banner & Re-analyse Button */}
          {isStoredReport && (
            <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/70 border-2 border-amber-400 dark:border-amber-600 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 text-amber-950 dark:text-amber-100 shadow-sm animate-fadeIn">
              <div className="flex items-center space-x-3">
                <div className="p-2.5 rounded-xl bg-amber-200/80 dark:bg-amber-900/80 text-amber-800 dark:text-amber-300 shrink-0">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div>
                  <div className="text-xs font-bold font-mono tracking-wide">
                    Previously Analysed Tender Report
                  </div>
                  <p className="text-xs text-amber-900 dark:text-amber-200 font-medium">
                    Analysed with build <strong className="font-mono bg-amber-200/60 dark:bg-amber-900 px-1.5 py-0.5 rounded text-amber-950 dark:text-amber-100">{report.build_info?.commit_sha || report.build_info?.commit_hash || 'earlier-build'}</strong> on <strong className="font-mono">{report.build_info?.build_time || 'earlier date'}</strong>.
                  </p>
                  <p className="text-[11px] text-amber-700 dark:text-amber-400">
                    Rules or audited company records may have changed since this report was generated. Click Re-analyse to run fresh evaluation.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleRunAnalysis()}
                disabled={analyzing}
                className="w-full sm:w-auto px-5 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-500 text-white font-bold text-xs shadow-md shadow-amber-900/20 flex items-center justify-center space-x-2 shrink-0 transition-all cursor-pointer"
              >
                <RefreshCw className={`w-4 h-4 ${analyzing ? 'animate-spin' : ''}`} />
                <span>Re-analyse</span>
              </button>
            </div>
          )}
          {/* 3 Dynamic Analysis Options Selection Tabs & Download Report Button */}
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-3">
            <div className="flex items-center space-x-2 overflow-x-auto w-full sm:w-auto">
              <button
                type="button"
                onClick={() => setActiveAnalysisOption('desire')}
                className={`px-4 py-2.5 rounded-xl text-xs font-bold flex items-center space-x-2 transition-all shrink-0 cursor-pointer ${activeAnalysisOption === 'desire'
                  ? 'bg-emerald-700 dark:bg-emerald-600 text-white shadow-md shadow-emerald-900/20'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                  }`}
              >
                <Building2 className="w-4 h-4" />
                <span>OPTION 1 — {reportLeadDisplayShort.toUpperCase()} ALONE</span>
                <span className={`text-[10px] font-mono px-2 py-0.5 rounded font-bold ${activeAnalysisOption === 'desire' ? 'bg-white/20 text-white' : 'bg-slate-200 dark:bg-slate-700 text-slate-800 dark:text-slate-200'
                  }`}>
                  {perspective.tabScores.desire}
                </span>
              </button>

              {jvComp && (
                <>
                  <button
                    type="button"
                    onClick={() => setActiveAnalysisOption('jv')}
                    className={`px-4 py-2.5 rounded-xl text-xs font-bold flex items-center space-x-2 transition-all shrink-0 cursor-pointer ${activeAnalysisOption === 'jv'
                      ? 'bg-emerald-700 dark:bg-emerald-600 text-white shadow-md shadow-emerald-900/20'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                      }`}
                  >
                    <Building2 className="w-4 h-4" />
                    <span>OPTION 2 — {jvComp.name} ALONE</span>
                    <span className={`text-[10px] font-mono px-2 py-0.5 rounded font-bold ${activeAnalysisOption === 'jv' ? 'bg-white/20 text-white' : 'bg-slate-200 dark:bg-slate-700 text-slate-800 dark:text-slate-200'
                      }`}>
                      {perspective.tabScores.jv}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setActiveAnalysisOption('combined')}
                    className={`px-4 py-2.5 rounded-xl text-xs font-bold flex items-center space-x-2 transition-all shrink-0 cursor-pointer ${activeAnalysisOption === 'combined'
                      ? 'bg-emerald-700 dark:bg-emerald-600 text-white shadow-md shadow-emerald-900/20'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                      }`}
                  >
                    <GitMerge className="w-4 h-4" />
                    <span>OPTION 3 — {reportLeadDisplayShort.toUpperCase()} + {jvComp.name} (JV)</span>
                    <span className={`text-[10px] font-mono px-2 py-0.5 rounded font-bold ${activeAnalysisOption === 'combined' ? 'bg-white/20 text-white' : 'bg-slate-200 dark:bg-slate-700 text-slate-800 dark:text-slate-200'
                      }`}>
                      {perspective.tabScores.combined}
                    </span>
                  </button>
                </>
              )}
            </div>

            {/* Download Report Button */}
            <button
              type="button"
              onClick={handleDownloadPdf}
              className="px-4 py-2 rounded-xl bg-slate-900 dark:bg-slate-100 hover:bg-slate-800 dark:hover:bg-white text-white dark:text-slate-900 font-bold text-xs shadow flex items-center space-x-2 transition-all shrink-0 cursor-pointer"
            >
              <Download className="w-4 h-4 text-emerald-400 dark:text-emerald-600" />
              <span>Download Report (PDF)</span>
            </button>
          </div>

          {/* DYNAMIC VERDICT BANNER FOR SELECTED OPTION */}
          <div className="glass-card p-6 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0b1426] flex flex-col md:flex-row items-start md:items-center justify-between gap-4 shadow-sm">
            <div className="space-y-1.5">
              <div className="flex items-center space-x-3 flex-wrap gap-y-2">
                <span className="px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold uppercase tracking-wider bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700">
                  {perspective.badge}
                </span>
                {(() => {
                  const bannerPres = (perspective as any).isVisionReport
                    ? (perspective as any).bannerPresentation
                    : null;
                  const verdictDisplayText = bannerPres
                    ? bannerPres.bannerVerdictText
                    : perspective.verdict;
                  const toneClass = bannerPres
                    ? bannerPres.verdictTone === 'emerald'
                      ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800'
                      : bannerPres.verdictTone === 'amber'
                        ? 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300 font-bold border border-amber-300 dark:border-amber-800'
                        : 'bg-rose-100 text-rose-900 dark:bg-rose-950 dark:text-rose-300 font-bold border border-rose-300 dark:border-rose-800'
                    : perspective.verdict === 'Eligible' || perspective.verdict.startsWith('Eligible')
                      ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800'
                      : perspective.verdict.startsWith('Cannot determine') || perspective.verdict.startsWith('Incomplete')
                        ? 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300 font-bold border border-amber-300 dark:border-amber-800'
                        : 'bg-rose-100 text-rose-900 dark:bg-rose-950 dark:text-rose-300 font-bold border border-rose-300 dark:border-rose-800';
                  return (
                    <span className={`px-3 py-1 rounded-xl text-xs font-mono font-bold uppercase tracking-wider ${toneClass}`}>
                      {verdictDisplayText}
                    </span>
                  );
                })()}
                {(perspective as any).isVisionReport && (
                  <>
                    <span className="px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold bg-indigo-100 text-indigo-900 dark:bg-indigo-950 dark:text-indigo-200 border border-indigo-300 dark:border-indigo-800">
                      Corporate Qualification: {(perspective as any).bannerPresentation?.corporateQualificationLabel ?? (perspective as any).corporateQualificationStatus}
                    </span>
                    <span className="px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold bg-cyan-100 text-cyan-900 dark:bg-cyan-950 dark:text-cyan-200 border border-cyan-300 dark:border-cyan-800">
                      Proposal Readiness: {(perspective as any).bannerPresentation?.proposalReadinessLabel ?? (perspective as any).proposalReadinessStatus}
                    </span>
                  </>
                )}
                {!perspective.isNewEngine && !(perspective as any).isVisionReport && (
                  <span className="text-xs font-mono text-emerald-700 dark:text-emerald-400 font-bold">
                    Score: {perspective.fulfilled_pct} ({perspective.summary_counts.matched} passed ÷ {perspective.summary_counts.checked_count} checked)
                  </span>
                )}
              </div>
              <h2 className="text-lg font-bold text-slate-900 dark:text-white">{fmtVal(report.tender_title)}</h2>
              <p className="text-xs text-slate-600 dark:text-slate-300 max-w-3xl leading-relaxed font-medium">{perspective.executive_summary}</p>
              {(perspective as any).isVisionReport && (perspective as any).jvResolution?.policyNotice && (
                <p className="text-[11px] font-mono text-slate-700 dark:text-slate-300 bg-slate-100 dark:bg-slate-800/80 px-2.5 py-1 rounded-lg inline-block">
                  JV Policy ({(perspective as any).jvResolution.policyStatus}): {(perspective as any).jvResolution.policyNotice}
                </p>
              )}
            </div>

            <div className="p-4 rounded-xl bg-slate-50 dark:bg-[#15233c] border border-slate-200 dark:border-[#263752] shrink-0 text-center space-y-1">
              <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400 font-bold uppercase block">Recommendation</span>
              <span className="text-xs font-bold text-emerald-800 dark:text-emerald-300 block">{perspective.recommendation}</span>
            </div>
          </div>

          {/* 4.a HEADER SUMMARY (10 EXACT FIELDS MODELLED ON TENDER TEAM SUMMARY) */}
          <div className="glass-card p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0b1426] space-y-3">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-2">
              <span className="text-xs font-mono font-bold text-slate-800 dark:text-slate-200 uppercase tracking-wider flex items-center space-x-2">
                <FileText className="w-4 h-4 text-emerald-600" />
                <span>4.a Tender Executive Summary Header (10 Core Commercial Parameters)</span>
              </span>
              <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                Extracted from Document Source
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#111c33] border border-slate-200 dark:border-slate-800">
                <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400 font-bold uppercase block">1. Tender Value</span>
                <span className="text-xs font-bold text-slate-900 dark:text-white block mt-1">{perspective.headerDetails.tenderValue}</span>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#111c33] border border-slate-200 dark:border-slate-800">
                <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400 font-bold uppercase block">2. EMD Amount</span>
                <span className="text-xs font-bold text-slate-900 dark:text-white block mt-1">{perspective.headerDetails.emd}</span>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#111c33] border border-slate-200 dark:border-slate-800">
                <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400 font-bold uppercase block">3. Tender Fee</span>
                <span className="text-xs font-bold text-slate-900 dark:text-white block mt-1">{perspective.headerDetails.fee}</span>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#111c33] border border-slate-200 dark:border-slate-800">
                <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400 font-bold uppercase block">4. Security Deposit / PBG</span>
                <span className="text-xs font-bold text-slate-900 dark:text-white block mt-1">{perspective.headerDetails.pbg}</span>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#111c33] border border-slate-200 dark:border-slate-800">
                <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400 font-bold uppercase block">5. Solvency Required</span>
                <span className="text-xs font-bold text-slate-900 dark:text-white block mt-1">{perspective.headerDetails.solvencyRequired}</span>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#111c33] border border-slate-200 dark:border-slate-800">
                <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400 font-bold uppercase block">6. Defect Liability Period</span>
                <span className="text-xs font-bold text-slate-900 dark:text-white block mt-1">{perspective.headerDetails.defectLiability}</span>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#111c33] border border-slate-200 dark:border-slate-800">
                <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400 font-bold uppercase block">7. Completion Period</span>
                <span className="text-xs font-bold text-slate-900 dark:text-white block mt-1">{perspective.headerDetails.completionPeriod}</span>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#111c33] border border-slate-200 dark:border-slate-800">
                <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400 font-bold uppercase block">8. O&M Period</span>
                <span className="text-xs font-bold text-slate-900 dark:text-white block mt-1">{perspective.headerDetails.omPeriod}</span>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#111c33] border border-slate-200 dark:border-slate-800">
                <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400 font-bold uppercase block">9. Pre-Bid Meeting</span>
                <span className="text-xs font-bold text-slate-900 dark:text-white block mt-1">{perspective.headerDetails.preBidDate}</span>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#111c33] border border-slate-200 dark:border-slate-800">
                <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400 font-bold uppercase block">10. Publish / Due Date</span>
                <span className="text-xs font-bold text-slate-900 dark:text-white block mt-1">{perspective.headerDetails.publishDate}</span>
              </div>
            </div>
          </div>

          {/* DYNAMIC DOCUMENT PROVENANCE BANNER (REPLACES FIXED SECTION BANDS 14/8/6) */}
          <div className="p-4 rounded-xl bg-slate-50 dark:bg-[#111c33] border border-slate-200 dark:border-slate-800 text-xs flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2">
            <div className="flex items-center space-x-2">
              <Layers className="w-4 h-4 text-emerald-600 shrink-0" />
              <span className="font-mono text-slate-700 dark:text-slate-300">
                Document Clause Provenance: <strong>{perspective.totalClauseCount} clauses</strong> extracted dynamically across <strong>{perspective.dynamicPageRange}</strong>. Zero hardcoded section bands.
              </span>
            </div>
            <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
              {(perspective as any).isVisionReport && (perspective as any).canonical_counts
                ? `Deterministic Evaluation: ${(perspective as any).canonical_counts.passCount} PASS / ${(perspective as any).canonical_counts.failCount} FAIL / ${(perspective as any).canonical_counts.cannotCheckCount} CANNOT CHECK${(perspective as any).canonical_counts.infoCount > 0 ? ` / ${(perspective as any).canonical_counts.infoCount} INFO` : ''}`
                : (perspective as any).isVisionReport
                  ? `Deterministic Evaluation: ${perspective.summary_counts.matched} PASS / ${perspective.summary_counts.not_eligible} FAIL / ${perspective.summary_counts.data_missing} CANNOT CHECK`
                  : `Scoring Rule: Score = passed (${perspective.summary_counts.matched}) ÷ checked (${perspective.summary_counts.checked_count})`}
            </div>
          </div>

          {/* EXCEL WORKBOOK RESULT VIEW (SOLE RESULT PRESENTATION — KEYED BY ACTIVE PERSPECTIVE) */}
          <EligibilityExcelResultView
            key={(perspective as any).activePerspectiveKey || activeAnalysisOption}
            report={report}
            perspective={perspective}
            onDownloadExcel={handleDownloadExcel}
            onDownloadPdf={handleDownloadPdf}
            isExportingExcel={isExportingExcel}
            excelExportError={excelExportError}
          />

          {/* 5. REPORT BUILD AUDIT & COMPANY REGISTRATION FOOTER */}
          <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0c1629] flex flex-col sm:flex-row sm:items-center justify-between text-xs text-slate-500 dark:text-slate-400 gap-3 font-mono">
            <div className="flex items-center space-x-2">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
              <span>{reportLeadLegalName} (CIN: <strong className="text-slate-700 dark:text-slate-300">{reportLeadCin}</strong>)</span>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-[11px]">
              <span>Commit: <strong className="text-emerald-600 dark:text-emerald-400 font-bold">{report.build_info?.commit_sha || report.build_info?.commit_hash || getBuildStamp().commit_sha}</strong></span>
              <span>•</span>
              <span>Env: <strong className="text-slate-700 dark:text-slate-300 font-medium">{report.build_info?.vercel_env || getBuildStamp().vercel_env}</strong></span>
              <span>•</span>
              <span>Build Time: <strong className="text-slate-700 dark:text-slate-300 font-medium">{report.build_info?.build_time || getBuildStamp().build_time}</strong></span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
