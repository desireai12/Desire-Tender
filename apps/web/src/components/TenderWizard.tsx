'use client';

import React, { useState, useEffect } from 'react';
import { 
  CheckCircle2, 
  XCircle, 
  Upload, 
  FileText, 
  ArrowRight, 
  AlertTriangle, 
  Sparkles, 
  Wand2,
  Check,
  ArrowLeft,
  Building2,
  GitMerge,
  HelpCircle,
  Loader2,
  Users,
  ShieldCheck,
  Award,
  Sliders,
  TrendingUp,
  Percent,
  ChevronDown,
  Coins,
  Wrench,
  FileCheck2,
  Layers
} from 'lucide-react';
import { API_BASE_URL } from '@/lib/api';
import { isSupabaseConfigured, supabase } from '@/lib/supabase';
import { 
  ProjectCategory, 
  DepartmentRole, 
  TenderProcess 
} from '@/lib/types';
import { CompanyRecord } from './CompanyDetailsView';
import { ClauseBreakdownItem, DynamicTenderEvaluationReport } from './EligibilityChecker';

interface TenderWizardProps {
  currentProvider: 'gemini' | 'openai';
  activeRole: DepartmentRole;
  onTenderCreated: (process: TenderProcess) => void;
}

// Helper to classify clauses into Financial, Technical, and Others (strictly following AGENTS.md order)
export function getClauseCategory(item: any): 'financial' | 'technical' | 'others' {
  if (
    item.active_status === 'SUBMISSION_ITEM' || 
    item.active_status === 'CONTRACT_TERM' || 
    item.clause_group === 'mandatory_submission' || 
    item.clause_group === 'contract_term' ||
    item.clause_category === 'submission' ||
    item.clause_category === 'contract'
  ) {
    return 'others';
  }
  const title = String(item.clause_title || '').toLowerCase();
  const req = String(item.tender_requirement || item.required_value || '').toLowerCase();
  const reqType = String(item.requirement_type || '').toLowerCase();
  const grp = String(item.group || '').toLowerCase();

  if (
    reqType.includes('financial') || 
    grp === 'financial' || 
    /turnover|net\s*worth|solvency|liquid|credit|bid\s*capacity|bidding\s*capacity|profit|pat\b|working\s*capital|financial/i.test(title + ' ' + req)
  ) {
    return 'financial';
  }

  if (
    reqType.includes('technical') || 
    grp === 'technical' || 
    /experience|similar\s*work|single\s*work|o&m|pipeline|pumping|license|registration|class|iso|quality|personnel|staff|equipment|machinery/i.test(title + ' ' + req)
  ) {
    return 'technical';
  }

  return 'others';
}

export const TenderWizard: React.FC<TenderWizardProps> = ({
  currentProvider,
  activeRole,
  onTenderCreated,
}) => {
  const [currentStep, setCurrentStep] = useState<1 | 2 | 3 | 4>(1);

  // Clause Category Filter State (All / Financial / Technical / Others)
  const [categoryFilter, setCategoryFilter] = useState<'all' | 'financial' | 'technical' | 'others'>('all');
  const [showFullTitle, setShowFullTitle] = useState<boolean>(false);

  // Master Companies State
  const [companies, setCompanies] = useState<CompanyRecord[]>([]);
  const [selectedJvPartnerId, setSelectedJvPartnerId] = useState<string>('comp-vhp-04');
  const [desireCompanyId, setDesireCompanyId] = useState<string>('comp-desire-01');
  const [showOptionalJv, setShowOptionalJv] = useState<boolean>(false);

  // Fixed Statutory JV Equity Ratio based on official Consortium Agreement:
  // For Adroit AAPL (comp-aapl-05): 75% Desire : 25% Partner
  // For Vinod H Patel (comp-vhp-04) & standard partners: 51% Desire : 49% Partner (Statutory Lead Consortium)
  const desireEquityRatio = selectedJvPartnerId === 'comp-aapl-05' ? 75 : 51;

  // Step 1 State
  const [tenderTitle, setTenderTitle] = useState<string>('Banaskantha Bulk Water Transmission Package (GWSSB / WRD Gujarat - ₹69.78 Cr)');
  const [initiatingDepartment, setInitiatingDepartment] = useState<DepartmentRole>(activeRole);
  const [selectedCategory, setSelectedCategory] = useState<ProjectCategory>('EPC');
  const [uploadedTenderFile, setUploadedTenderFile] = useState<File | null>(null);
  const [uploadedBOQFile, setUploadedBOQFile] = useState<File | null>(null);

  // Analysis option — always start on Desire (Priority 1)
  const [activeAnalysisOption, setActiveAnalysisOption] = useState<'desire' | 'jv' | 'combined'>('desire');

  // Step 2 Staged Processing State
  const [analysisProgress, setAnalysisProgress] = useState<number>(0);
  const [analysisStageText, setAnalysisStageText] = useState<string>('Reading Tender Document & Extracting Specifications...');
  const [analysisError, setAnalysisError] = useState<string | null>(null);

  // Step 3 Dynamic Assessment Report State
  const [evaluationReport, setEvaluationReport] = useState<DynamicTenderEvaluationReport | null>(null);

  // Step 3 Background Ingestion & Auto-Upgrade Tracking State
  const [isFullReport, setIsFullReport] = useState<boolean>(false);
  const [isBackgroundIngesting, setIsBackgroundIngesting] = useState<boolean>(false);
  const [ingestionStatus, setIngestionStatus] = useState<{ stored: number; total: number } | null>(null);
  const [isAutoUpgrading, setIsAutoUpgrading] = useState<boolean>(false);
  const [currentTenderId, setCurrentTenderId] = useState<string | null>(null);

  // Background Ingestion Status Polling & Auto-Upgrade (Runs every 15s on Step 3)
  useEffect(() => {
    if (currentStep !== 3 || !currentTenderId || isFullReport || isAutoUpgrading) return;

    let isSubscribed = true;

    const checkIngestionStatus = async () => {
      try {
        const expectedTotal = ingestionStatus?.total || (evaluationReport as any)?.chunk_metrics?.total_chunks || 0;
        const res = await fetch(`${API_BASE_URL}/tender/status?tender_id=${encodeURIComponent(currentTenderId)}&expected_chunks=${expectedTotal}`);
        if (!res.ok) return;
        const statusData = await res.json();

        if (!isSubscribed) return;

        if (statusData && statusData.status === 'success') {
          if (typeof statusData.stored_chunks === 'number' && typeof statusData.total_chunks === 'number') {
            setIngestionStatus({ stored: statusData.stored_chunks, total: statusData.total_chunks });
          }

          if (statusData.is_complete === true) {
            console.log(`[AUTO_UPGRADE] Background ingestion complete for ${currentTenderId}. Triggering automatic full RAG re-analysis...`);
            setIsBackgroundIngesting(false);
            setIsAutoUpgrading(true);

            // Auto-trigger full-document re-analysis
            await handleTriggerAutoUpgrade(currentTenderId);
          }
        }
      } catch (err) {
        console.warn('[INGESTION_POLLER_ERROR]', err);
      }
    };

    checkIngestionStatus();
    const interval = setInterval(checkIngestionStatus, 15000);

    return () => {
      isSubscribed = false;
      clearInterval(interval);
    };
  }, [currentStep, currentTenderId, isFullReport, isAutoUpgrading]);

  // Trigger Automatic Report Upgrade when background vector ingestion finishes
  const handleTriggerAutoUpgrade = async (tenderIdToUpgrade: string) => {
    try {
      const formData = new FormData();
      if (uploadedTenderFile) {
        formData.append('file', uploadedTenderFile);
      }
      formData.append('tender_id', tenderIdToUpgrade);
      formData.append('project_category', selectedCategory);
      formData.append('tender_title', tenderTitle);
      formData.append('jv_partner_id', selectedJvPartnerId);

      const res = await fetch(`${API_BASE_URL}/tender/analyze?provider=${currentProvider}`, {
        method: 'POST',
        body: formData,
        signal: AbortSignal.timeout(120000)
      });

      const data = await res.json().catch(() => null);

      if (res.ok && data && data.status !== 'error') {
        const upgradedReport = data.evaluation_report || data.report;
        if (upgradedReport) {
          setEvaluationReport(upgradedReport);
          setIsFullReport(true);
          setIsBackgroundIngesting(false);
        }
      }
    } catch (e) {
      console.error('[AUTO_UPGRADE_ERROR]', e);
    } finally {
      setIsAutoUpgrading(false);
    }
  };

  // Fetch Master Companies on Mount
  useEffect(() => {
    const fetchMasterCompanies = async () => {
      try {
        const res = await fetch(`${API_BASE_URL}/companies`);
        if (res.ok) {
          const data = await res.json();
          if (data.companies && Array.isArray(data.companies)) {
            setCompanies(data.companies);
            // Default to first valid JV Partner if current default not found
            const jvPartners = data.companies.filter((c: CompanyRecord) => c.type === 'JV Partner');
            if (jvPartners.length > 0 && !jvPartners.some((p: CompanyRecord) => p.id === selectedJvPartnerId)) {
              setSelectedJvPartnerId(jvPartners[0].id);
            }
          }
        }
      } catch (e) {
        console.error('Failed to load companies:', e);
      }
    };
    fetchMasterCompanies();
  }, []);

  // Handle File Upload on Step 1
  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>, type: 'tender' | 'boq') => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (type === 'tender') {
      setUploadedTenderFile(file);
      setEvaluationReport(null);
      setAnalysisError(null);
      setAnalysisProgress(0);
      setTenderTitle(file.name.replace(/\.[^/.]+$/, '').replace(/_/g, ' '));
    } else if (type === 'boq') {
      setUploadedBOQFile(file);
    }
  };

  // Resolve Active Companies (strictly filtered to JV Partners for partner side)
  const desireComp = companies.find(c => c.type === 'Desire Energy' || c.id === desireCompanyId) || { 
    id: 'comp-desire-01',
    name: 'DESIRE ENERGY SOLUTIONS PRIVATE LIMITED', 
    type: 'Desire Energy',
    average_turnover: 290.27, 
    net_worth: 52.62, 
    solvency_amount: 72.18 
  };
  
  const jvComp = companies.find(c => c.id === selectedJvPartnerId && c.type === 'JV Partner') || 
    companies.find(c => c.type === 'JV Partner') || { 
    id: 'comp-vhp-04',
    name: 'VINOD H PATEL', 
    type: 'JV Partner',
    average_turnover: 191.39, 
    net_worth: 33.37, 
    solvency_amount: 10.0 
  };

  // Dynamic Calculated JV Partner Share %
  const partnerEquityRatio = 100 - desireEquityRatio;

  // Dynamic Financial Contributions based on Equity Split
  const pooledTurnover = Number((desireComp.average_turnover + jvComp.average_turnover).toFixed(2));
  const pooledNetWorth = Number((desireComp.net_worth + jvComp.net_worth).toFixed(2));
  const pooledSolvency = Number(((desireComp.solvency_amount || 72.18) + (jvComp.solvency_amount || 10.0)).toFixed(2));

  // Start Document Processing & Switch to Step 2 Loading Animation
  const startDocumentAnalysis = () => {
    setEvaluationReport(null);
    setAnalysisError(null);
    setCurrentStep(2);
    setAnalysisProgress(10);
    setAnalysisStageText('Uploading & Inspecting Tender Specification Document...');
    handleRunAnalysis();
  };

  // Run AI Tender Analysis API
  const handleRunAnalysis = async () => {
    let fetchedReport: DynamicTenderEvaluationReport | null = null;
    let isRejected = false;
    let rejectMsg = '';
    setEvaluationReport(null);
    setAnalysisError(null);

    try {
      let storagePath: string | null = null;

      if (uploadedTenderFile) {
        setAnalysisProgress(15);
        setAnalysisStageText('Obtaining Secure Signed Upload URL from Server...');

        const sessionToken = typeof localStorage !== 'undefined'
          ? (localStorage.getItem('desire_session_token') || localStorage.getItem('token') || '')
          : '';

        const urlRes = await fetch(`${API_BASE_URL}/tender/upload-url`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(sessionToken ? { 'Authorization': `Bearer ${sessionToken}` } : {})
          },
          body: JSON.stringify({ filename: uploadedTenderFile.name })
        });

        const urlData = await urlRes.json().catch(() => null);
        if (!urlRes.ok || !urlData?.signed_url || !urlData?.storage_path) {
          const errMsg = urlData?.message || urlData?.detail || `Server returned HTTP ${urlRes.status} creating upload URL.`;
          setAnalysisError(`[UPLOAD_FAILED] ${errMsg}`);
          setAnalysisProgress(0);
          return;
        }

        setAnalysisProgress(25);
        setAnalysisStageText('Uploading Document Directly to Private Storage Bucket...');

        const putRes = await fetch(urlData.signed_url, {
          method: 'PUT',
          headers: {
            'Content-Type': uploadedTenderFile.type || 'application/pdf'
          },
          body: uploadedTenderFile
        });

        if (!putRes.ok) {
          setAnalysisError(`[UPLOAD_FAILED] Direct cloud storage upload failed with HTTP ${putRes.status}.`);
          setAnalysisProgress(0);
          return;
        }

        storagePath = urlData.storage_path;
        console.log(`[STORAGE_UPLOAD] Signed Upload URL Success. Storage Path: ${storagePath}`);
      }

      setAnalysisProgress(35);
      setAnalysisStageText('Parsing All Tender Clauses, Requirements & Technical Specifications...');

      const sessionToken = typeof localStorage !== 'undefined'
        ? (localStorage.getItem('desire_session_token') || localStorage.getItem('token') || '')
        : '';

      const res = await fetch(`${API_BASE_URL}/tender/analyze?provider=${currentProvider}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(sessionToken ? { 'Authorization': `Bearer ${sessionToken}` } : {})
        },
        body: JSON.stringify({
          storage_path: storagePath,
          filename: uploadedTenderFile ? uploadedTenderFile.name : 'uploaded_document.pdf',
          tender_title: tenderTitle,
          project_category: selectedCategory,
          jv_partner_id: selectedJvPartnerId
        }),
        signal: AbortSignal.timeout(180000)
      });

      setAnalysisProgress(65);
      setAnalysisStageText('Evaluating Desire Energy vs. Tender Criteria (Clause by Clause)...');

      const data = await res.json().catch(() => null);

      if (res.ok && data && data.status !== 'error') {
        fetchedReport = data.evaluation_report || data.report;
        if (data.is_rejected_non_tender || (fetchedReport && (fetchedReport as any).is_rejected_non_tender)) {
          isRejected = true;
          rejectMsg = fetchedReport?.executive_summary || 'Uploaded file is a Non-Tender document.';
        }

        if (fetchedReport?.tender_title) {
          setTenderTitle(fetchedReport.tender_title);
        }
        if (fetchedReport?.project_category) {
          setSelectedCategory(fetchedReport.project_category as any);
        }

        setAnalysisProgress(85);
        setAnalysisStageText('Ranking Best JV Partners & Generating Consortium Recommendations...');

        // Auto-select the highest scoring AI Recommended JV Partner
        if (fetchedReport && (fetchedReport as any).partner_recommendations && Array.isArray((fetchedReport as any).partner_recommendations)) {
          const topRec = (fetchedReport as any).partner_recommendations[0];
          if (topRec && topRec.company_id) {
            setSelectedJvPartnerId(topRec.company_id);
          }
        }

        const tid = data?.tender_id || (fetchedReport as any)?.tender_id || null;
        const mode = data?.analysis_mode || (fetchedReport as any)?.analysis_mode || 'preview';
        const isIngesting = data?.is_background_ingesting ?? (mode !== 'full');
        const metrics = data?.chunk_metrics || (fetchedReport as any)?.chunk_metrics || null;

        setCurrentTenderId(tid);
        setIsFullReport(mode === 'full');
        setIsBackgroundIngesting(isIngesting);
        if (metrics) {
          setIngestionStatus({ stored: metrics.indexed_chunks, total: metrics.total_chunks });
        }
      } else {
        const errorType = data?.error_type || 'SERVER_ERROR';
        const errorMsg = data?.message || data?.detail || `Server returned status ${res.status}.`;
        setAnalysisError(`[${errorType}] ${errorMsg}`);
        setCurrentStep(1);
        return;
      }
    } catch (err: any) {
      console.error('Tender analysis API call error:', err);
      const isScriptError = err instanceof ReferenceError || err instanceof TypeError || err?.name === 'ReferenceError' || err?.name === 'TypeError';
      const isTimeout = err?.name === 'AbortError' || err?.message?.includes('timeout') || err?.message?.includes('aborted');

      let errType: string;
      let errMsg: string;

      if (isScriptError) {
        errType = 'FRONTEND_SCRIPT_ERROR';
        errMsg = `Client UI runtime error: ${err?.name || 'Error'}: ${err?.message || String(err)}`;
      } else if (isTimeout) {
        errType = 'AI_TIMEOUT';
        errMsg = 'The tender analysis request timed out after 120s. Please try again.';
      } else {
        errType = 'NETWORK_ERROR';
        errMsg = `Network connection error: ${err?.message || String(err)}`;
      }

      setAnalysisError(`[${errType}] ${errMsg}`);
      setCurrentStep(1);
      return;
    }

    if (isRejected && fetchedReport) {
      setEvaluationReport(fetchedReport);
      setAnalysisProgress(100);
      setAnalysisStageText(`Document Rejected: ${rejectMsg}`);
      setTimeout(() => {
        setCurrentStep(3);
      }, 500);
      return;
    }

    if (fetchedReport) {
      setEvaluationReport(fetchedReport);
      // ALWAYS start on Desire tab — user sees Desire score first, then decides on JV
      setActiveAnalysisOption('desire');
      setAnalysisProgress(100);
      setAnalysisStageText(`Full Report Ready: ${(fetchedReport.clauses_breakdown || []).length} Clauses Extracted & Evaluated.`);
      setTimeout(() => {
        setCurrentStep(3);
      }, 400);
    } else {
      setAnalysisProgress(0);
      setAnalysisError(prev => prev || 'Tender analysis returned an empty report. Please verify the uploaded document or retry.');
      setCurrentStep(1);
    }
  };

  // Submit Finalized Tender to Process Queue
  const handleSubmitToQueue = () => {
    const newProcess: TenderProcess = {
      id: `TND-${Date.now().toString().slice(-6)}`,
      tender_name: tenderTitle,
      project_category: selectedCategory,
      project_locked: true,
      department_assigned: initiatingDepartment,
      current_stage: '1_ELIGIBILITY',
      stage_status: 'Completed',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      eligibility_result: {
        is_eligible: evaluationReport?.verdict !== 'Ineligible',
        score: evaluationReport?.eligibility_score || 100,
        reasoning: evaluationReport?.executive_summary || 'Verified against company records.'
      },
      uploaded_files: {
        tender_pdf: uploadedTenderFile?.name || 'Uploaded_Tender.pdf'
      },
      audit_trail: [
        {
          id: `log-${Date.now()}`,
          user: `Officer (${activeRole})`,
          department: activeRole,
          timestamp: new Date().toISOString().replace('T', ' ').slice(0, 19),
          action: `Uploaded Tender & Completed Dynamic AI Check Eligibility with ${jvComp.name} (${desireEquityRatio}:${partnerEquityRatio})`,
          status: 'Completed',
          next_pending_action: 'Estimation Team to generate Stage 3 BOQ Costing'
        }
      ]
    };
    onTenderCreated(newProcess);
  };

  // Perspective Data helper (MATHEMATICALLY SYNCHRONIZED & DYNAMIC)
  const getPerspectiveData = () => {
    if (!evaluationReport) {
      return {
        badge: 'OPTION 1 — DESIRE ENERGY ALONE',
        entityName: 'Desire Energy Alone',
        verdict: 'PROCESSING',
        score: 0,
        fulfilled_pct: '0%',
        option1_pct: '0%',
        option2_pct: '0%',
        option3_pct: '100%',
        summary_counts: { total_criteria: 0, matched: 0, partial: 0, not_matching: 0, data_missing: 0, submission_items: 0, contract_terms: 0 },
        desireCounts: { total_criteria: 0, matched: 0, partial: 0, not_matching: 0, data_missing: 0, submission_items: 0, contract_terms: 0 },
        jvCounts: { total_criteria: 0, matched: 0, partial: 0, not_matching: 0, data_missing: 0, submission_items: 0, contract_terms: 0 },
        combinedCounts: { total_criteria: 0, matched: 0, partial: 0, not_matching: 0, data_missing: 0, submission_items: 0, contract_terms: 0 },
        total_count: 0,
        matched_count: 0,
        partial_count: 0,
        not_matching_count: 0,
        data_missing_count: 0,
        evaluatedClauses: [],
        tabScores: { desire: '0%', jv: '0%', combined: '100%' },
        recommendation: 'Analyzing tender clauses...',
        executive_summary: 'Processing AI Report...'
      };
    }

    const clauses = evaluationReport.clauses_breakdown || [];
    const totalCount = clauses.length || 1;

    // Helper to extract score from report
    const extractScore = (obj: any): number | null => {
      if (!obj) return null;
      if (typeof obj.score === 'number' && !isNaN(obj.score)) return obj.score;
      if (obj.fulfilled_pct) {
        const m = String(obj.fulfilled_pct).match(/(\d+)/);
        if (m) return parseInt(m[1], 10);
      }
      return null;
    };

    const desireTargetScore = extractScore(evaluationReport.desire_alone);
    const jvTargetScore = extractScore(evaluationReport.jv_alone);
    const combinedTargetScore = extractScore(evaluationReport.combined_jv);

    // Evaluate perspective with exact clause-by-clause scoring
    const evaluatePerspective = (mode: 'desire' | 'jv' | 'combined') => {
      const evaluated = clauses.map(c => {
        let val = c.combined_value;
        let status: string = (c.status as any) || 'MATCH';
        let pct = 100;

        // Desire standalone capability on this clause
        let dStatus: string = (c.desire_status as any) || 'MATCH';
        const dVal = (c.desire_value || '').toLowerCase();
        if (c.desire_status === 'POSSIBLE MATCH' || dVal.includes('possible match') || dVal.includes('manual verification') || dVal.includes('inter-state registration equivalence')) {
          dStatus = 'POSSIBLE MATCH';
        } else if (!c.desire_status) {
          if (dVal.includes('data not') || dVal.includes('missing') || dVal.includes('cannot be checked')) {
            dStatus = 'CANNOT BE CHECKED';
          } else if (dVal.includes('lacks') || dVal.includes('not met') || dVal.includes('0%') || dVal.includes('no experience') || dVal.includes('ineligible') || dVal.includes('cannot bid')) {
            dStatus = 'NOT MATCHING';
          } else if (dVal.includes('partial') || dVal.includes('50%') || dVal.includes('75%') || dVal.includes('requires jv') || dVal.includes('gap')) {
            dStatus = 'PARTIAL MATCH';
          }
        }

        // JV Partner capability on this clause
        let jStatus: string = (c.jv_status as any) || 'MATCH';
        const jVal = (c.jv_value || '').toLowerCase();
        if (c.jv_status === 'POSSIBLE MATCH' || jVal.includes('possible match') || jVal.includes('manual verification')) {
          jStatus = 'POSSIBLE MATCH';
        } else if (!c.jv_status) {
          if (jVal.includes('data not') || jVal.includes('missing') || jVal.includes('cannot be checked')) {
            jStatus = 'CANNOT BE CHECKED';
          } else if (jVal.includes('lacks') || jVal.includes('not met') || jVal.includes('0%') || jVal.includes('no experience') || jVal.includes('cannot bid') || jVal.includes('ineligible') || jVal.includes('not matching') || jVal.includes('no esco') || jVal.includes('no solar')) {
            jStatus = 'NOT MATCHING';
          } else if (jVal.includes('partial') || dVal.includes('50%') || jVal.includes('gap') || jVal.includes('below') || jVal.includes('insufficient')) {
            jStatus = 'PARTIAL MATCH';
          }
        }

        if (mode === 'desire') {
          val = c.desire_value || '';
          status = dStatus;
          pct = status === 'MATCH' ? 100 : status === 'POSSIBLE MATCH' ? 85 : status === 'PARTIAL MATCH' ? 50 : 0;
        } else if (mode === 'jv') {
          val = c.jv_value || '';
          status = jStatus;
          pct = status === 'MATCH' ? 100 : status === 'POSSIBLE MATCH' ? 85 : status === 'PARTIAL MATCH' ? 50 : 0;
        } else {
          val = c.combined_value || `${c.desire_value || ''} + ${c.jv_value || ''}`;
          if (dStatus === 'MATCH' || jStatus === 'MATCH' || c.status === 'MATCH') {
            status = 'MATCH';
            pct = 100;
          } else if (dStatus === 'POSSIBLE MATCH' || jStatus === 'POSSIBLE MATCH' || c.status === 'POSSIBLE MATCH') {
            status = 'POSSIBLE MATCH';
            pct = 85;
          } else if (dStatus === 'PARTIAL MATCH' || jStatus === 'PARTIAL MATCH' || c.status === 'PARTIAL MATCH') {
            status = 'PARTIAL MATCH';
            pct = 50;
          } else if (c.status === 'SUBMISSION_ITEM' || dStatus === 'SUBMISSION_ITEM') {
            status = 'SUBMISSION_ITEM';
            pct = 100;
          } else if (c.status === 'CONTRACT_TERM' || dStatus === 'CONTRACT_TERM') {
            status = 'CONTRACT_TERM';
            pct = 100;
          } else if (c.status === 'CANNOT BE CHECKED' || dStatus === 'CANNOT BE CHECKED' || jStatus === 'CANNOT BE CHECKED' || c.status === 'DATA MISSING') {
            status = 'CANNOT BE CHECKED';
            pct = 0;
          } else {
            status = 'NOT MATCHING';
            pct = 0;
          }
        }

        return {
          ...c,
          active_val: val,
          active_status: status,
          active_pct: pct
        };
      });

      const matched = evaluated.filter(c => c.active_status === 'MATCH').length;
      const possible = evaluated.filter(c => c.active_status === 'POSSIBLE MATCH').length;
      const partial = evaluated.filter(c => c.active_status === 'PARTIAL MATCH').length;
      const notMatching = evaluated.filter(c => c.active_status === 'NOT MATCHING' || c.active_status === 'NOT ELIGIBLE').length;
      const missing = evaluated.filter(c => c.active_status === 'DATA NOT AVAILABLE' || c.active_status === 'CANNOT BE CHECKED' || c.active_status === 'DATA MISSING').length;
      const submission = evaluated.filter(c => c.active_status === 'SUBMISSION_ITEM').length;
      const contractTerms = evaluated.filter(c => c.active_status === 'CONTRACT_TERM').length;

      // Score strictly from qualification criteria (submission items and post-award contract terms are not scored):
      const qualCriteria = evaluated.filter(c => c.active_status !== 'SUBMISSION_ITEM' && c.active_status !== 'CONTRACT_TERM');
      const qualTotal = qualCriteria.length > 0 ? qualCriteria.length : totalCount;
      const score = Math.min(100, Math.round(((matched * 100) + (possible * 85) + (partial * 50)) / qualTotal));

      return {
        score,
        pctStr: `${score}%`,
        evaluated,
        counts: {
          total_criteria: totalCount,
          matched,
          partial,
          not_matching: notMatching,
          data_missing: missing,
          submission_items: submission,
          contract_terms: contractTerms
        }
      };
    };

    const desireEval = evaluatePerspective('desire');
    const jvEval = evaluatePerspective('jv');
    const combinedEval = evaluatePerspective('combined');

    const activeEval = activeAnalysisOption === 'desire' ? desireEval : activeAnalysisOption === 'jv' ? jvEval : combinedEval;

    let badge = `OPTION 3 — DESIRE (${desireEquityRatio}%) + ${jvComp.name.split(' ')[0]} (${partnerEquityRatio}%) COMBINED`;
    let entityName = `Combined Consortium (Desire Energy + ${jvComp.name})`;
    let verdict = combinedEval.counts.data_missing > 0 
      ? `Cannot determine: ${combinedEval.counts.data_missing} criteria need data`
      : combinedEval.counts.not_matching > 0 ? 'Partially Qualified Consortium' : 'Fully Qualified Consortium';
    let recommendation = evaluationReport.recommendation || `Consortium achieves ${activeEval.pctStr} qualification`;

    if (activeAnalysisOption === 'desire') {
      badge = 'OPTION 1 — DESIRE ENERGY ALONE';
      entityName = 'Desire Energy Alone';
      verdict = desireEval.counts.data_missing > 0
        ? `Cannot determine: ${desireEval.counts.data_missing} criteria need data`
        : desireEval.counts.not_matching > 0 ? 'Ineligible Standalone' : 'Eligible Standalone';
      recommendation = evaluationReport.recommendation || `Desire Energy Standalone: ${activeEval.pctStr} score`;
    } else if (activeAnalysisOption === 'jv') {
      badge = `OPTION 2 — ${jvComp.name.toUpperCase()} ALONE`;
      entityName = `${jvComp.name} Alone`;
      verdict = jvEval.counts.data_missing > 0
        ? `Cannot determine: ${jvEval.counts.data_missing} criteria need data`
        : jvEval.counts.not_matching > 0 ? 'Partner Incomplete Standalone' : 'Partner Standalone Qualified';
      recommendation = evaluationReport.jv_alone ? `Partner satisfies ${activeEval.pctStr} standalone` : 'Partner assessment for consortium bidding';
    }

    return {
      badge,
      entityName,
      verdict,
      score: activeEval.score,
      fulfilled_pct: activeEval.pctStr,
      option1_pct: desireEval.pctStr,
      option2_pct: jvTargetScore !== null ? jvEval.pctStr : 'Optional',
      option3_pct: combinedTargetScore !== null ? combinedEval.pctStr : 'Optional',
      recommendation,
      executive_summary: activeAnalysisOption === 'desire'
        ? `Desire Energy Standalone AI Analysis: Evaluated ${totalCount} extracted tender clauses for '${evaluationReport.tender_title}' against Desire Energy credentials (₹${desireComp.average_turnover} Cr avg turnover, ₹${desireComp.net_worth} Cr net worth). Standalone verdict: ${verdict}.`
        : activeAnalysisOption === 'jv'
        ? `${jvComp.name} Standalone AI Analysis: Evaluated ${totalCount} extracted tender clauses against ${jvComp.name} credentials (₹${jvComp.average_turnover} Cr avg turnover, ₹${jvComp.net_worth} Cr net worth). Partner status: ${verdict}.`
        : `Combined Consortium AI Analysis: Evaluated ${totalCount} extracted tender clauses against Desire Energy (${desireEquityRatio}%) + ${jvComp.name} (${partnerEquityRatio}%) with ₹${pooledTurnover} Cr pooled turnover and ₹${pooledNetWorth} Cr pooled net worth. Consortium status: ${verdict}.`,
      summary_counts: activeEval.counts,
      desireCounts: desireEval.counts,
      jvCounts: jvEval.counts,
      combinedCounts: combinedEval.counts,
      total_count: activeEval.counts.total_criteria,
      matched_count: activeEval.counts.matched,
      partial_count: activeEval.counts.partial,
      not_matching_count: activeEval.counts.not_matching,
      data_missing_count: activeEval.counts.data_missing,
      evaluatedClauses: activeEval.evaluated,
      tabScores: {
        desire: desireEval.pctStr,
        jv: jvTargetScore !== null ? jvEval.pctStr : 'Optional',
        combined: combinedTargetScore !== null ? combinedEval.pctStr : 'Optional'
      }
    };
  };

  const perspective = getPerspectiveData();

  const currentReport = (evaluationReport && !(evaluationReport as any).is_rejected_non_tender) ? {
    tender_id: evaluationReport.tender_id,
    tender_title: evaluationReport.tender_title || tenderTitle,
    project_category: evaluationReport.project_category || selectedCategory,
    filename: evaluationReport.filename || 'tender.pdf',
    verdict: evaluationReport.verdict || 'Eligible',
    eligibility_score: evaluationReport.eligibility_score || 0,
    overall_health: evaluationReport.overall_health || 'Green',
    recommendation: evaluationReport.recommendation || '',
    executive_summary: evaluationReport.executive_summary || '',
    desire_alone: evaluationReport.desire_alone || { score: 0, status: 'Processing', fulfilled_pct: '0%' },
    jv_alone: evaluationReport.jv_alone || { score: 0, status: 'Processing', fulfilled_pct: '0%' },
    combined_jv: evaluationReport.combined_jv || { score: 0, status: 'Processing', fulfilled_pct: '0%' },
    clauses_breakdown: evaluationReport.clauses_breakdown || [],
    jv_rules_audit: evaluationReport.jv_rules_audit || [],
    partner_recommendations: (evaluationReport as any).partner_recommendations || [],
    summary_counts: evaluationReport.summary_counts || { total_criteria: 0, matched: 0, partial: 0, not_matching: 0, data_missing: 0, submission_items: 0, contract_terms: 0 }
  } : null;

  // Filter only registered JV Partners (STRICTLY EXCLUDE COMPETITORS)
  const availableJvPartners = companies.filter(c => c.type === 'JV Partner');

  return (
    <div className="space-y-8 animate-fadeIn">
      {/* Module Banner */}
      <div className="glass-card p-6 rounded-2xl border border-teal-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center space-x-2 text-teal-800 font-semibold font-mono text-xs mb-1">
            <Wand2 className="w-4 h-4" />
            <span>DYNAMIC AI TENDER ELIGIBILITY & CONSORTIUM ENGINE</span>
          </div>
          <h2 className="text-2xl font-display font-bold text-slate-900">
            Tender Assessment & Qualification Wizard
          </h2>
          <p className="text-xs text-slate-700 font-medium mt-1">
            Upload ANY tender PDF. The AI engine dynamically extracts all clauses, evaluates Desire Standalone capability, and automatically suggests the best JV Consortium Partner with dynamic equity split controls.
          </p>
        </div>
        <div className="px-3.5 py-2 rounded-xl bg-teal-50 border border-teal-200 text-teal-800 font-mono text-xs text-center shrink-0">
          Step {currentStep} of 4
        </div>
      </div>

      {/* 4-Step Guided Stepper Bar */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {[
          { num: 1, title: 'Step 1: Upload Tender PDF', desc: 'Provide Tender Documents' },
          { num: 2, title: 'Step 2: AI Document Analysis', desc: 'Extract Specifications & Rules' },
          { num: 3, title: 'Step 3: AI Partner & 3-Option Report', desc: 'AI Partner Suggestion & % Split' },
          { num: 4, title: 'Step 4: Save & Process Entry', desc: 'Database Entry' }
        ].map((s) => {
          const isActive = currentStep === s.num;
          const isDone = currentStep > s.num;
          return (
            <div
              key={s.num}
              onClick={() => { if (s.num === 1 || (s.num === 3 && evaluationReport) || (s.num === 4 && evaluationReport)) setCurrentStep(s.num as any); }}
              className={`p-4 rounded-xl border transition-all cursor-pointer ${
                isActive
                  ? 'bg-teal-700 border-2 border-teal-800 text-white shadow-md'
                  : isDone
                  ? 'bg-emerald-50 border border-emerald-300 text-emerald-900 hover:bg-emerald-100'
                  : 'bg-white border border-slate-200 text-slate-600 opacity-80 hover:opacity-100'
              }`}
            >
              <div className="flex items-center space-x-3">
                <div
                  className={`w-8 h-8 rounded-lg flex items-center justify-center font-bold text-xs ${
                    isActive
                      ? 'bg-white text-teal-800 font-bold'
                      : isDone
                      ? 'bg-emerald-600 text-white font-bold'
                      : 'bg-slate-100 text-slate-700 font-bold border border-slate-300'
                  }`}
                >
                  {isDone ? <Check className="w-4 h-4" /> : s.num}
                </div>
                <div>
                  <h4 className={`text-xs font-bold ${isActive ? 'text-white font-bold' : 'text-slate-900 font-bold'}`}>{s.title}</h4>
                  <p className={`text-[11px] font-medium ${isActive ? 'text-teal-100' : 'text-slate-600'}`}>{s.desc}</p>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* STEP 1: CLEAN UPLOAD & SETUP (NO MANUAL PARTNER SELECTION - AI WILL SUGGEST BEST PARTNER IN STEP 3) */}
      {currentStep === 1 && (
        <div className="glass-card p-6 md:p-8 rounded-2xl border border-slate-200 space-y-6">
          {analysisError && (
            <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 flex items-start space-x-3 text-rose-800 text-xs font-medium">
              <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-bold text-rose-900">Analysis Issue Detected</p>
                <p>{analysisError}</p>
              </div>
            </div>
          )}

          <div className="flex items-center justify-between">
            <h3 className="text-base font-bold text-slate-900 flex items-center space-x-2">
              <Upload className="w-5 h-5 text-teal-800 font-semibold" />
              <span>Step 1: Tender Details & Document Upload</span>
            </h3>
            <span className="text-[11px] font-mono text-emerald-700 font-bold px-2.5 py-1 rounded bg-emerald-50 border border-emerald-200">
              AI Partner Matching Enabled
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="space-y-2">
              <label className="text-xs font-mono text-slate-600 font-semibold">Tender Project Name / Title *</label>
              <input
                type="text"
                value={tenderTitle}
                onChange={(e) => setTenderTitle(e.target.value)}
                placeholder="e.g. Banaskantha Bulk Water Transmission Package (GWSSB - ₹69.78 Cr)"
                className="w-full bg-slate-50 border border-slate-300 rounded-xl px-4 py-2.5 text-xs text-slate-900 font-medium focus:outline-none focus:border-teal-600"
              />
            </div>

            <div className="space-y-2">
              <label className="text-xs font-mono text-slate-600 font-semibold">Project Category Vertical *</label>
              <select
                value={selectedCategory}
                onChange={(e) => setSelectedCategory(e.target.value as ProjectCategory)}
                className="w-full bg-slate-50 border border-slate-300 rounded-xl px-4 py-2.5 text-xs text-slate-900 font-medium focus:outline-none focus:border-teal-600"
              >
                <option value="EPC">Turnkey Civil & Pipeline EPC</option>
                <option value="ESCO">ESCO & Water Pumping Project</option>
                <option value="STP">STP & Sewerage Package</option>
                <option value="RHDS">RHDS Jal Jeevan Mission Rural Water Scheme</option>
                <option value="SOLAR">Solar PV EPC Project</option>
                <option value="KUSUM">PM-Kusum Component-B Solar Pumps</option>
              </select>
            </div>
          </div>

          {/* Tender PDF Drag & Drop */}
          <div className="space-y-2">
            <label className="text-xs font-mono text-slate-600 font-semibold">Upload Tender Specification PDF (NIT / RFP / Volume 1) *</label>
            <label className="flex flex-col items-center justify-center p-8 rounded-2xl border-2 border-dashed border-teal-300 hover:border-teal-500 bg-teal-50/40 hover:bg-teal-50/80 cursor-pointer transition-all">
              <Upload className="w-8 h-8 text-teal-800 font-semibold mb-2" />
              <span className="text-xs font-bold text-slate-900">
                {uploadedTenderFile ? uploadedTenderFile.name : 'Drag & drop tender PDF here, or click to browse'}
              </span>
              <span className="text-[11px] text-slate-600 font-medium mt-1">Supports official tender NIT, RFP, PQ guidelines PDF documents</span>
              <input
                type="file"
                accept=".pdf,.doc,.docx"
                className="hidden"
                onChange={(e) => handleFileChange(e, 'tender')}
              />
            </label>
          </div>

          {/* AI Partner Suggestion Note */}
          <div className="p-4 rounded-xl bg-slate-100 border border-slate-200 flex items-start space-x-3">
            <Sparkles className="w-5 h-5 text-teal-700 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <h4 className="text-xs font-bold text-slate-900">Automatic AI Partner Synergy Matching</h4>
              <p className="text-[11px] text-slate-600 leading-relaxed">
                You do not need to pre-select a JV partner. After uploading, the AI engine will parse the tender's technical & financial requirements, evaluate standalone capability, and automatically recommend the best-matched JV Partner with interactive % split controls.
              </p>
            </div>
          </div>

          <div className="flex justify-end pt-4 border-t border-slate-200">
            <button
              onClick={startDocumentAnalysis}
              className="px-6 py-3 rounded-xl bg-teal-700 hover:bg-teal-800 text-white font-bold text-xs shadow-lg shadow-teal-900/20 flex items-center space-x-2 transition-all cursor-pointer"
            >
              <span>Analyze Tender & Generate AI Recommendations</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* STEP 2: DOCUMENT PROCESSING STATE */}
      {currentStep === 2 && (
        <div className="glass-card p-12 rounded-2xl border border-slate-200 flex flex-col items-center justify-center text-center space-y-6">
          {analysisError ? (
            <div className="p-6 rounded-2xl bg-rose-50 border border-rose-300 space-y-4 max-w-xl text-left">
              <div className="flex items-start space-x-3 text-rose-900">
                <AlertTriangle className="w-6 h-6 text-rose-600 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <h4 className="font-bold text-sm">Analysis Issue Detected</h4>
                  <p className="text-xs font-mono">{analysisError}</p>
                </div>
              </div>
              <button
                onClick={() => { setAnalysisError(null); setCurrentStep(1); }}
                className="px-4 py-2 bg-rose-700 hover:bg-rose-800 text-white rounded-xl text-xs font-bold transition cursor-pointer"
              >
                Return to Step 1 (Upload Document)
              </button>
            </div>
          ) : (
            <>
              <Loader2 className="w-12 h-12 text-teal-800 font-semibold animate-spin" />
              <div className="space-y-2 max-w-md">
                <h3 className="text-base font-bold text-slate-900">Executing Dynamic AI Eligibility & Synergy Engine</h3>
                <p className="text-xs text-slate-700 font-medium">{analysisStageText}</p>
              </div>
              <div className="w-full max-w-md bg-slate-100 border border-slate-200 rounded-full h-2 overflow-hidden">
                <div
                  className="bg-gradient-to-r from-teal-500 to-emerald-500 h-full transition-all duration-300"
                  style={{ width: `${analysisProgress}%` }}
                />
              </div>
            </>
          )}
        </div>
      )}

      {/* STEP 3: DYNAMIC ASSESSMENT REPORT & AI PARTNER RECOMMENDATION WITH DYNAMIC % SPLIT */}
      {currentStep === 3 && evaluationReport && (evaluationReport as any).is_rejected_non_tender && (
        <div className="p-8 rounded-2xl bg-rose-50 dark:bg-rose-950/80 border-2 border-rose-400 dark:border-rose-700 space-y-6 animate-fadeIn text-center max-w-3xl mx-auto">
          <div className="w-16 h-16 rounded-2xl bg-rose-100 dark:bg-rose-900/80 text-rose-700 dark:text-rose-300 flex items-center justify-center mx-auto">
            <AlertTriangle className="w-8 h-8" />
          </div>
          <div className="space-y-2">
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
          <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-800 text-xs text-slate-800 dark:text-slate-200 font-mono text-left leading-relaxed">
            {evaluationReport.executive_summary}
          </div>
          <div className="pt-2">
            <button
              onClick={() => setCurrentStep(1)}
              className="px-6 py-3 rounded-xl bg-teal-800 text-white font-bold text-xs hover:bg-teal-900 transition shadow-md cursor-pointer"
            >
              ← Upload Official Tender Document (NIB / RFP)
            </button>
          </div>
        </div>
      )}

      {currentStep === 3 && evaluationReport && !(evaluationReport as any).is_rejected_non_tender && currentReport && (
        <div key={`${evaluationReport.tender_id || uploadedTenderFile?.name || 'report'}-${evaluationReport.tender_title || ''}`} className="space-y-6">

          {/* ⚡ REAL-TIME INGESTION STATUS & AUTO-UPGRADE BANNER */}
          {isAutoUpgrading ? (
            <div className="p-4 rounded-2xl bg-cyan-900 text-white border-2 border-cyan-400 shadow-md flex items-center justify-between gap-4 animate-pulse">
              <div className="flex items-center space-x-3">
                <Loader2 className="w-5 h-5 text-cyan-300 animate-spin shrink-0" />
                <div>
                  <h4 className="text-xs font-bold uppercase tracking-wider text-cyan-200">
                    Background Indexing Finished! Upgrading Report...
                  </h4>
                  <p className="text-xs text-cyan-100 font-medium">
                    100% pgvector Semantic Index complete. Re-evaluating eligibility clauses across full document context...
                  </p>
                </div>
              </div>
              <span className="px-3 py-1 rounded-full text-[10px] font-mono font-bold bg-cyan-800 text-cyan-100 border border-cyan-500 shrink-0">
                Auto-Upgrading Now
              </span>
            </div>
          ) : !isFullReport ? (
            <div className="p-4 rounded-2xl bg-amber-500/10 border-2 border-amber-400/80 text-amber-950 dark:text-amber-100 shadow-sm flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
              <div className="flex items-start space-x-3">
                <div className="p-2 rounded-xl bg-amber-400/20 text-amber-800 dark:text-amber-300 shrink-0 mt-0.5">
                  <Sparkles className="w-4 h-4 animate-pulse" />
                </div>
                <div>
                  <div className="flex items-center space-x-2">
                    <span className="px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold uppercase tracking-wider bg-amber-200 dark:bg-amber-900 text-amber-900 dark:text-amber-100 border border-amber-400">
                      Fast Preview Report — Based on Partial Scan
                    </span>
                    <span className="text-[10px] font-mono font-bold text-amber-700 dark:text-amber-300">
                      (Indexed {ingestionStatus?.stored || 0} / {ingestionStatus?.total || '...'} Chunks)
                    </span>
                  </div>
                  <p className="text-xs font-medium text-slate-700 dark:text-slate-300 mt-1 leading-relaxed">
                    This instant preview was generated in ~4 seconds. Background vector ingestion is currently embedding all document pages. 
                    <strong> This report will automatically update in-place once full indexing completes</strong> (polling status every 15s).
                  </p>
                </div>
              </div>

              <div className="flex items-center space-x-2 self-end sm:self-auto shrink-0">
                <Loader2 className="w-3.5 h-3.5 text-amber-600 animate-spin" />
                <span className="text-[11px] font-mono font-bold text-amber-800 dark:text-amber-200">
                  Background Indexing...
                </span>
              </div>
            </div>
          ) : (((evaluationReport as any)?.debug?.extracted_text_length && (evaluationReport as any).debug.extracted_text_length < 500) || (evaluationReport as any)?.is_scanned_pdf === true) ? (
            <div className="p-4 rounded-2xl bg-amber-500/10 border-2 border-amber-400/80 text-amber-950 dark:text-amber-100 shadow-sm flex items-center justify-between gap-4">
              <div className="flex items-start space-x-3">
                <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <div className="flex items-center space-x-2">
                    <span className="px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold uppercase tracking-wider bg-amber-200 dark:bg-amber-900 text-amber-900 dark:text-amber-100 border border-amber-400">
                      ⚠️ Scanned PDF / Limited Text Layer Warning
                    </span>
                    <span className="text-[10px] font-mono font-bold text-amber-700 dark:text-amber-300">
                      ({ingestionStatus?.total || 1} Chunk / {(evaluationReport as any)?.debug?.extracted_text_length || 'low'} Chars Extracted)
                    </span>
                  </div>
                  <p className="text-xs font-medium text-slate-700 dark:text-slate-300 mt-1 leading-relaxed">
                    This document yielded a low extracted character count (under 500 chars). If this is a scanned image or scanned tables PDF, full multi-page clause extraction requires OCR processing.
                  </p>
                </div>
              </div>
              <span className="px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold bg-amber-100 text-amber-800 border border-amber-300 shrink-0">
                Low Text Density
              </span>
            </div>
          ) : (
            <div className="p-3.5 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-300 dark:border-emerald-700/60 text-emerald-950 dark:text-emerald-100 shadow-sm flex items-center justify-between gap-4">
              <div className="flex items-center space-x-2.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <div>
                  <span className="text-xs font-bold text-emerald-900 dark:text-emerald-100">
                    Full Document Analysis Complete
                  </span>
                  <span className="text-xs text-emerald-700 dark:text-emerald-300 font-medium ml-2">
                    • 100% pgvector Semantic Indexing Verified across all {ingestionStatus?.total || (evaluationReport as any)?.chunk_metrics?.total_chunks || 'document'} chunks.
                  </span>
                </div>
              </div>
              <span className="px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold bg-emerald-100 text-emerald-800 border border-emerald-300 shrink-0">
                Full 3D RAG Complete
              </span>
            </div>
          )}

          {/* ⚠️ DESIRE INELIGIBLE ALERT — Show Best Alternative Partner */}
          {(() => {
            const bestPartnerData = (evaluationReport as any).best_partner_if_desire_ineligible;
            const desireScore = perspective.tabScores?.desire ? parseInt(perspective.tabScores.desire) : 100;
            if (bestPartnerData?.applicable && desireScore < 70) {
              return (
                <div className="p-5 rounded-2xl border-2 border-amber-400 bg-amber-50 space-y-3">
                  <div className="flex items-start space-x-3">
                    <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <h4 className="text-sm font-bold text-amber-900">⚠️ Desire Energy May Not Qualify Standalone — Alternative Partner Recommended</h4>
                      <p className="text-xs text-amber-800 font-medium leading-relaxed">{bestPartnerData.explanation}</p>
                    </div>
                  </div>
                  <div className="p-4 rounded-xl bg-white border border-amber-200 space-y-2">
                    <div className="flex items-center space-x-2">
                      <Sparkles className="w-4 h-4 text-teal-700" />
                      <span className="text-xs font-bold text-slate-900">Recommended Lead Partner for This Tender:</span>
                      <span className="px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold bg-teal-100 text-teal-800 border border-teal-300">
                        Best Fit for Tender Gaps
                      </span>
                    </div>
                    <h3 className="text-sm font-bold text-teal-900">{bestPartnerData.recommended_partner_name}</h3>
                    <p className="text-xs text-slate-700 font-medium leading-relaxed">{bestPartnerData.why}</p>
                  </div>
                </div>
              );
            }
            return null;
          })()}

          {/* SINGLE PLAIN-LANGUAGE SUMMARY LINE */}
          {(() => {
            const dScore = parseInt(perspective.option1_pct || '0');
            const dMissing = perspective.desireCounts?.data_missing || 0;
            const dMatched = perspective.desireCounts?.matched || 0;
            const dTotal = perspective.desireCounts?.total_criteria || 0;
            const dSubmission = perspective.desireCounts?.submission_items || 0;
            const dContract = perspective.desireCounts?.contract_terms || 0;
            const dQualTotal = Math.max(0, dTotal - dSubmission - dContract);
            const isDesireQualified = dMissing === 0 && dScore >= 90;
            const isCannotDetermine = dMissing > 0;

            const summaryText = isDesireQualified
              ? `Desire Energy qualifies standalone (${perspective.option1_pct}). Direct standalone bid is recommended.`
              : isCannotDetermine
              ? `Cannot determine standalone eligibility: ${dMissing} of ${dQualTotal} qualification criteria need verification (${dMatched} verified).`
              : `Desire Energy does not qualify standalone (Score: ${perspective.option1_pct}).`;

            return (
              <div className={`p-4 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-sm ${
                isDesireQualified ? 'bg-emerald-50 border-emerald-300 text-emerald-900' : isCannotDetermine ? 'bg-amber-50 border-amber-300 text-amber-900' : 'bg-rose-50 border-rose-300 text-rose-900'
              }`}>
                <div className="flex items-center space-x-3">
                  {isDesireQualified ? (
                    <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                  ) : isCannotDetermine ? (
                    <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0" />
                  ) : (
                    <XCircle className="w-5 h-5 text-rose-600 shrink-0" />
                  )}
                  <div>
                    <h3 className="text-sm font-bold">
                      {summaryText}
                    </h3>
                    <p className="text-xs font-medium opacity-90 mt-0.5">
                      {isDesireQualified 
                        ? 'Desire Energy meets all eligibility requirements independently. Direct standalone bid is recommended.' 
                        : isCannotDetermine
                        ? `Desire Energy alone satisfies ${perspective.option1_pct} of evaluated criteria. Pending items do not prevent tender evaluation.`
                        : `Desire Energy alone satisfies ${perspective.option1_pct} of evaluated criteria.`}
                    </p>
                  </div>
                </div>
              </div>
            );
          })()}

          {/* 3 Dynamic Analysis Options Selection Tabs */}
          <div className="flex items-center space-x-2 border-b border-slate-200 pb-2 overflow-x-auto">
            {/* OPTION 1: DESIRE ALONE — ALWAYS SHOWN FIRST */}
            {(() => {
              const dScore = parseInt(perspective.option1_pct || '0');
              const isActive = activeAnalysisOption === 'desire';
              const color = dScore >= 80 ? 'emerald' : dScore >= 50 ? 'amber' : 'rose';
              const colorMap: Record<string, string> = {
                emerald: isActive ? 'bg-emerald-700 border-2 border-emerald-800 text-white shadow-md' : 'bg-white border border-emerald-400 text-emerald-900 hover:bg-emerald-50',
                amber:   isActive ? 'bg-amber-600 border-2 border-amber-700 text-white shadow-md'   : 'bg-white border border-amber-400 text-amber-900 hover:bg-amber-50',
                rose:    isActive ? 'bg-rose-700 border-2 border-rose-800 text-white shadow-md'     : 'bg-white border border-rose-400 text-rose-900 hover:bg-rose-50',
              };
              return (
                <button
                  onClick={() => setActiveAnalysisOption('desire')}
                  className={`px-4 py-3 rounded-xl text-xs font-semibold flex items-center space-x-2 transition-all shrink-0 cursor-pointer ${colorMap[color]}`}
                >
                  <Building2 className="w-4 h-4" />
                  <span>OPTION 1 — DESIRE ALONE</span>
                  <span className={`text-[10px] font-mono px-2 py-0.5 rounded font-bold ${isActive ? 'bg-white/20' : 'bg-slate-100 text-slate-700'}`}>
                    {perspective.option1_pct}
                  </span>
                  {dScore >= 80 && <CheckCircle2 className="w-3.5 h-3.5" />}
                  {dScore >= 50 && dScore < 80 && <AlertTriangle className="w-3.5 h-3.5" />}
                  {dScore < 50 && <XCircle className="w-3.5 h-3.5" />}
                </button>
              );
            })()}

            {/* OPTION 2: JV ALONE */}
            {(() => {
              const jScore = parseInt(perspective.option2_pct || '0');
              const isActive = activeAnalysisOption === 'jv';
              return (
                <button
                  onClick={() => setActiveAnalysisOption('jv')}
                  className={`px-4 py-3 rounded-xl text-xs font-semibold flex items-center space-x-2 transition-all shrink-0 cursor-pointer ${
                    isActive ? 'bg-teal-700 border-2 border-teal-800 text-white shadow-md font-bold' : 'bg-white border border-slate-300 text-slate-800 hover:bg-slate-50 font-medium'
                  }`}
                >
                  <Building2 className="w-4 h-4" />
                  <span>OPTION 2 — JV ALONE ({jvComp.name})</span>
                  <span className={`text-[10px] font-mono px-2 py-0.5 rounded font-bold ${isActive ? 'bg-white/20' : 'bg-slate-100 text-slate-700'}`}>
                    {perspective.option2_pct}
                  </span>
                </button>
              );
            })()}

            {/* OPTION 3: COMBINED CONSORTIUM */}
            {(() => {
              const cScore = parseInt(perspective.option3_pct || '0');
              const isActive = activeAnalysisOption === 'combined';
              return (
                <button
                  onClick={() => setActiveAnalysisOption('combined')}
                  className={`px-4 py-3 rounded-xl text-xs font-semibold flex items-center space-x-2 transition-all shrink-0 cursor-pointer ${
                    isActive ? 'bg-teal-700 border-2 border-teal-800 text-white shadow-md font-bold' : 'bg-white border border-slate-300 text-slate-800 hover:bg-slate-50 font-medium'
                  }`}
                >
                  <GitMerge className="w-4 h-4" />
                  <span>OPTION 3 — DESIRE ({desireEquityRatio}%) + {jvComp.name.split(' ')[0]} ({partnerEquityRatio}%)</span>
                  <span className={`text-[10px] font-mono px-2 py-0.5 rounded font-bold ${isActive ? 'bg-black/30 text-emerald-300' : 'bg-slate-100 text-slate-700'}`}>
                    {perspective.option3_pct}
                  </span>
                  {cScore >= 90 && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />}
                </button>
              );
            })()}
          </div>

          {/* 🌟 HIGHLIGHTED TENDER DETAILS & ELIGIBILITY VERDICT CARD */}
          <div className="p-6 rounded-2xl border-2 border-teal-500/30 bg-gradient-to-br from-teal-50/60 via-white to-emerald-50/40 shadow-sm space-y-4">
            {/* Top Status & Metrics Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-teal-100 pb-3">
              <div className="flex items-center space-x-2.5 flex-wrap gap-y-2">
                <span className="px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold uppercase tracking-wider bg-white text-slate-800 border border-slate-300 shadow-xs">
                  {perspective.badge}
                </span>
                <span className={`px-3 py-0.5 rounded-full text-xs font-mono font-bold uppercase tracking-wider shadow-xs ${
                  perspective.verdict.includes('Eligible') && !perspective.verdict.includes('Ineligible')
                    ? 'bg-emerald-600 text-white'
                    : perspective.verdict.includes('Cannot determine')
                    ? 'bg-amber-500 text-white'
                    : 'bg-rose-600 text-white'
                }`}>
                  {perspective.verdict}
                </span>
                <span className="text-xs font-mono font-bold text-teal-800 bg-teal-100/80 px-2.5 py-0.5 rounded-full border border-teal-300">
                  Match Score: {perspective.fulfilled_pct}
                </span>
              </div>

              <div className="flex items-center space-x-2 text-xs font-mono text-slate-700 bg-white px-3 py-1 rounded-xl border border-teal-200 shadow-xs">
                <FileText className="w-3.5 h-3.5 text-teal-700 shrink-0" />
                <span className="font-semibold text-slate-500">Source:</span>
                <span className="font-bold text-teal-900 truncate max-w-[200px] sm:max-w-[320px]">
                  {uploadedTenderFile?.name || currentReport.filename || 'Tender Document.pdf'}
                </span>
              </div>
            </div>

            {/* Prominently Highlighted Tender Title Card */}
            <div className="p-4 rounded-xl bg-white border border-teal-200/80 shadow-xs space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-mono font-bold uppercase tracking-wider text-teal-800 flex items-center space-x-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-teal-600" />
                  <span>Official Tender Identification & Scope</span>
                </span>
                {(currentReport.tender_title?.length || 0) > 140 && (
                  <button
                    type="button"
                    onClick={() => setShowFullTitle(!showFullTitle)}
                    className="text-[11px] font-mono font-bold text-teal-700 hover:text-teal-900 underline cursor-pointer"
                  >
                    {showFullTitle ? '▲ Collapse Scope' : '▼ View Full Scope'}
                  </button>
                )}
              </div>
              <h2 className={`text-sm sm:text-base font-bold text-slate-900 leading-snug tracking-tight ${
                !showFullTitle && (currentReport.tender_title?.length || 0) > 140 ? 'line-clamp-2' : ''
              }`}>
                {currentReport.tender_title}
              </h2>
            </div>

            {/* Clean, Non-Repetitive Evaluation Summary & Recommendation */}
            <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 pt-1">
              <div className="space-y-1 text-xs text-slate-700 leading-relaxed max-w-2xl">
                <p className="font-medium">
                  Evaluated <strong className="text-slate-900 font-bold">{perspective.summary_counts.total_criteria} extracted criteria</strong> against verified corporate credentials 
                  (Turnover: <strong className="text-slate-900 font-bold">₹{desireComp.average_turnover} Cr avg</strong>, 
                  Net Worth: <strong className="text-slate-900 font-bold">₹{desireComp.net_worth} Cr</strong>, 
                  Solvency: <strong className="text-slate-900 font-bold">₹{(desireComp as any).solvency || (desireComp as any).solvency_amount || '72.18'} Cr</strong>).
                </p>
              </div>

              <div className="p-3.5 rounded-xl bg-white border border-teal-300/80 shrink-0 text-left sm:text-center space-y-1 shadow-xs w-full md:w-auto">
                <span className="text-[10px] font-mono text-slate-500 font-bold uppercase block">Recommendation</span>
                <span className="text-xs font-bold text-teal-950 block">{perspective.recommendation}</span>
              </div>
            </div>
          </div>

          {/* Dynamic Criteria Summary Stats */}
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3 text-center">
            <div className="glass-card p-3 rounded-xl border border-slate-200 bg-white shadow-sm">
              <span className="text-[10px] font-mono text-slate-500 font-bold uppercase block">Total Criteria</span>
              <span className="text-sm font-bold text-slate-900">
                {perspective.summary_counts.total_criteria}
              </span>
            </div>
            <div className="glass-card p-3 rounded-xl border border-emerald-500/30 bg-emerald-50 shadow-sm">
              <span className="text-[10px] font-mono text-emerald-800 font-bold uppercase block">Matched (100%)</span>
              <span className="text-sm font-bold text-emerald-800">
                {perspective.summary_counts.matched}
              </span>
            </div>
            <div className="glass-card p-3 rounded-xl border border-amber-500/30 bg-amber-50 shadow-sm">
              <span className="text-[10px] font-mono text-amber-800 font-bold uppercase block">Partial Match (50%)</span>
              <span className="text-sm font-bold text-amber-900">
                {perspective.summary_counts.partial}
              </span>
            </div>
            <div className="glass-card p-3 rounded-xl border border-rose-500/30 bg-rose-50 shadow-sm">
              <span className="text-[10px] font-mono text-rose-800 font-bold uppercase block">Not Matching (0%)</span>
              <span className="text-sm font-bold text-rose-800">
                {perspective.summary_counts.not_matching}
              </span>
            </div>
            <div className="glass-card p-3 rounded-xl border border-blue-500/30 bg-blue-50 shadow-sm">
              <span className="text-[10px] font-mono text-blue-800 font-bold uppercase block">Submission Items</span>
              <span className="text-sm font-bold text-blue-800">
                {perspective.summary_counts.submission_items || 0}
              </span>
            </div>
            <div className="glass-card p-3 rounded-xl border border-violet-500/30 bg-violet-50 shadow-sm">
              <span className="text-[10px] font-mono text-violet-800 font-bold uppercase block">Contract Terms</span>
              <span className="text-sm font-bold text-violet-800">
                {perspective.summary_counts.contract_terms || 0}
              </span>
            </div>
            <div className="glass-card p-3 rounded-xl border border-slate-300 bg-slate-50 shadow-sm">
              <span className="text-[10px] font-mono text-slate-500 font-bold uppercase block">Data Missing / Pending</span>
              <span className="text-sm font-bold text-slate-700">
                {perspective.summary_counts.data_missing}
              </span>
            </div>
          </div>

          {/* Criteria Arithmetic Accounting Breakdown */}
          <div className="px-3.5 py-2 rounded-lg bg-slate-100/80 border border-slate-200 text-[11px] font-mono text-slate-700 flex flex-wrap items-center justify-between gap-2 shadow-xs">
            <span>
              <strong>Accounting:</strong> {perspective.summary_counts.matched} Matched + {perspective.summary_counts.partial} Partial + {perspective.summary_counts.not_matching} Not Matching + {perspective.summary_counts.data_missing} Pending + {perspective.summary_counts.submission_items || 0} Submission Items + {perspective.summary_counts.contract_terms || 0} Contract Terms = <strong>{perspective.summary_counts.total_criteria} Total Clauses</strong>
            </span>
            <span className="text-slate-500 text-[10px]">
              Only qualification criteria are scored. Submission items are checked at bid submission; contract terms apply after award.
            </span>
          </div>

          {/* CONSORTIUM WIN STRATEGY & SYNERGY RATIONALE BOX — ONLY DISPLAYED WHEN COMBINED OPTION IS ACTIVE */}
          {activeAnalysisOption === 'combined' && (
            <div className="p-4.5 rounded-xl bg-slate-900 text-white space-y-3 shadow-md border border-slate-800">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
                <div className="flex items-center space-x-2 text-emerald-400 font-mono text-xs font-bold">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>CONSORTIUM CLAUSE POOLING & SYNERGY AUDIT</span>
                </div>
                <div className="flex items-center space-x-2">
                  <span className="px-2 py-0.5 rounded text-[10px] font-mono bg-teal-950 text-teal-300 border border-teal-800 font-semibold">
                    {perspective.evaluatedClauses.length} Clauses Audited
                  </span>
                  <span className="px-2.5 py-0.5 rounded text-[11px] font-mono bg-emerald-950 text-emerald-300 border border-emerald-700 font-bold">
                    Combined Pool Fit: {perspective.option3_pct}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                <div className="p-3 rounded-lg bg-slate-800/90 border border-slate-700 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-mono text-teal-300 font-bold uppercase">1. Desire Standalone</span>
                    <span className="text-xs font-bold text-teal-400 font-mono">{perspective.option1_pct}</span>
                  </div>
                  <p className="text-slate-300 text-[11px] leading-relaxed font-medium">
                    {perspective.summary_counts.matched} of {perspective.summary_counts.total_criteria} criteria verified on record. Average turnover ₹{desireComp.average_turnover} Cr, net worth ₹{desireComp.net_worth} Cr from audited statements.
                  </p>
                </div>

                <div className="p-3 rounded-lg bg-slate-800/90 border border-slate-700 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-mono text-amber-300 font-bold uppercase">2. {jvComp.name.split(' ')[0]} Standalone</span>
                    <span className="text-xs font-bold text-amber-400 font-mono">{perspective.option2_pct}</span>
                  </div>
                  <p className="text-slate-300 text-[11px] leading-relaxed font-medium">
                    Partner credentials from database: ₹{jvComp.average_turnover} Cr turnover, ₹{jvComp.net_worth} Cr net worth.
                  </p>
                </div>

                <div className="p-3 rounded-lg bg-emerald-950/80 border border-emerald-700/80 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-mono text-emerald-300 font-bold uppercase">3. Combined Consortium Pool</span>
                    <span className="text-xs font-bold text-emerald-300 font-mono">{perspective.option3_pct}</span>
                  </div>
                  <p className="text-emerald-100 text-[11px] leading-relaxed font-medium">
                    Pooled financial capacity: ₹{pooledTurnover} Cr turnover and ₹{pooledNetWorth} Cr net worth across consortium members.
                  </p>
                </div>
              </div>

              <div className="pt-1 text-[11px] text-slate-300 font-mono flex items-center space-x-1.5 bg-slate-800/40 p-2 rounded-lg border border-slate-800">
                <span className="text-emerald-400 font-bold">📌 Clause Pooling Note:</span>
                <span>Consortium score ({perspective.option3_pct}) is derived by clause-by-clause resource pooling across all {perspective.summary_counts.total_criteria} criteria, NOT an arithmetic addition of standalone scores.</span>
              </div>
            </div>
          )}

          {/* DYNAMIC CLAUSE-LEVEL AI TABLE ACCORDING TO SELECTED OPTION & CATEGORY FILTER */}
          {(() => {
            const allEvaluated = perspective.evaluatedClauses || [];
            const financialCount = allEvaluated.filter(c => getClauseCategory(c) === 'financial').length;
            const technicalCount = allEvaluated.filter(c => getClauseCategory(c) === 'technical').length;
            const othersCount = allEvaluated.filter(c => getClauseCategory(c) === 'others').length;

            const categoryWeight: Record<'financial' | 'technical' | 'others', number> = {
              financial: 1,
              technical: 2,
              others: 3,
            };

            const filteredClauses = allEvaluated
              .filter(item => {
                if (categoryFilter === 'all') return true;
                return getClauseCategory(item) === categoryFilter;
              })
              .sort((a, b) => {
                const catA = getClauseCategory(a);
                const catB = getClauseCategory(b);
                return categoryWeight[catA] - categoryWeight[catB];
              });

            return (
              <div className="glass-card p-6 rounded-2xl border border-slate-200 space-y-4 bg-white">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-3">
                  <div className="flex items-center space-x-2">
                    <h3 className="text-sm font-bold text-slate-900">
                      Extracted Tender Clause Analysis ({allEvaluated.length} Clauses Evaluated)
                    </h3>
                    <span className="px-2 py-0.5 rounded text-[10px] font-mono bg-slate-100 text-slate-800 border border-slate-300 font-bold">
                      {perspective.badge}
                    </span>
                  </div>
                  <span className="text-xs text-slate-500 font-medium font-mono">
                    Order: Financial → Technical → Others
                  </span>
                </div>

                {/* 🏷️ CATEGORY FILTER BUTTONS */}
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <span className="text-xs font-mono font-bold text-slate-500 uppercase tracking-wider mr-1">Filter View:</span>
                  
                  <button
                    type="button"
                    onClick={() => setCategoryFilter('all')}
                    className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold flex items-center space-x-2 transition-all cursor-pointer ${
                      categoryFilter === 'all'
                        ? 'bg-slate-900 text-white shadow-xs font-bold'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200 border border-slate-200'
                    }`}
                  >
                    <Layers className="w-3.5 h-3.5" />
                    <span>All Clauses</span>
                    <span className={`text-[10px] font-mono px-1.5 py-0.2 rounded-full font-bold ${
                      categoryFilter === 'all' ? 'bg-white/20 text-white' : 'bg-white text-slate-700 border border-slate-200'
                    }`}>
                      {allEvaluated.length}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setCategoryFilter('financial')}
                    className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold flex items-center space-x-2 transition-all cursor-pointer ${
                      categoryFilter === 'financial'
                        ? 'bg-teal-700 text-white shadow-xs font-bold ring-2 ring-teal-500/30'
                        : 'bg-teal-50 text-teal-900 hover:bg-teal-100 border border-teal-200'
                    }`}
                  >
                    <Coins className="w-3.5 h-3.5 text-amber-300" />
                    <span>Financial Criteria</span>
                    <span className={`text-[10px] font-mono px-1.5 py-0.2 rounded-full font-bold ${
                      categoryFilter === 'financial' ? 'bg-white/20 text-white' : 'bg-white text-teal-800 border border-teal-300'
                    }`}>
                      {financialCount}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setCategoryFilter('technical')}
                    className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold flex items-center space-x-2 transition-all cursor-pointer ${
                      categoryFilter === 'technical'
                        ? 'bg-blue-700 text-white shadow-xs font-bold ring-2 ring-blue-500/30'
                        : 'bg-blue-50 text-blue-900 hover:bg-blue-100 border border-blue-200'
                    }`}
                  >
                    <Wrench className="w-3.5 h-3.5 text-blue-200" />
                    <span>Technical Criteria</span>
                    <span className={`text-[10px] font-mono px-1.5 py-0.2 rounded-full font-bold ${
                      categoryFilter === 'technical' ? 'bg-white/20 text-white' : 'bg-white text-blue-800 border border-blue-300'
                    }`}>
                      {technicalCount}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setCategoryFilter('others')}
                    className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold flex items-center space-x-2 transition-all cursor-pointer ${
                      categoryFilter === 'others'
                        ? 'bg-purple-700 text-white shadow-xs font-bold ring-2 ring-purple-500/30'
                        : 'bg-purple-50 text-purple-900 hover:bg-purple-100 border border-purple-200'
                    }`}
                  >
                    <FileCheck2 className="w-3.5 h-3.5 text-purple-200" />
                    <span>Others & Submissions</span>
                    <span className={`text-[10px] font-mono px-1.5 py-0.2 rounded-full font-bold ${
                      categoryFilter === 'others' ? 'bg-white/20 text-white' : 'bg-white text-purple-800 border border-purple-300'
                    }`}>
                      {othersCount}
                    </span>
                  </button>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-700 font-medium font-mono text-[10px] uppercase tracking-wider bg-slate-100 border border-slate-200">
                        <th className="p-3">Clause & Page</th>
                        <th className="p-3">Tender Requirement</th>
                        {activeAnalysisOption === 'desire' && <th className="p-3 text-teal-800 font-bold">Desire Energy Value</th>}
                        {activeAnalysisOption === 'jv' && <th className="p-3 text-teal-800 font-bold">{jvComp.name} Value</th>}
                        {activeAnalysisOption === 'combined' && (
                          <>
                            <th className="p-3 text-teal-800 font-bold">Desire Energy ({desireEquityRatio}%)</th>
                            <th className="p-3 text-teal-800 font-bold">{jvComp.name} ({partnerEquityRatio}%)</th>
                            <th className="p-3 text-slate-900 font-bold">Combined Result</th>
                            <th className="p-3">Applicable JV Rule</th>
                          </>
                        )}
                        <th className="p-3">Match Status</th>
                        <th className="p-3">Fulfilled %</th>
                        <th className="p-3">Gap & Notes</th>
                        <th className="p-3">Required Doc</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredClauses.length === 0 ? (
                        <tr>
                          <td colSpan={activeAnalysisOption === 'combined' ? 9 : 6} className="p-8 text-center text-slate-500 font-mono text-xs">
                            No clauses found for the selected category filter.
                          </td>
                        </tr>
                      ) : (
                        filteredClauses.map((item, idx) => {
                          const statusVal = item.active_status;
                          const cat = getClauseCategory(item);
                          return (
                            <tr key={idx} className="hover:bg-slate-50 transition-colors">
                              <td className="p-3">
                                <div className="flex items-center space-x-1.5 mb-1">
                                  <span className="font-mono text-[10px] text-teal-800 font-semibold">{item.clause_no} ({item.page_ref})</span>
                                  {cat === 'financial' && (
                                    <span className="px-1.5 py-0.2 rounded text-[9px] font-mono font-bold bg-teal-100 text-teal-900 border border-teal-200">
                                      Financial
                                    </span>
                                  )}
                                  {cat === 'technical' && (
                                    <span className="px-1.5 py-0.2 rounded text-[9px] font-mono font-bold bg-blue-100 text-blue-900 border border-blue-200">
                                      Technical
                                    </span>
                                  )}
                                  {cat === 'others' && (
                                    <span className="px-1.5 py-0.2 rounded text-[9px] font-mono font-bold bg-purple-100 text-purple-900 border border-purple-200">
                                      Others
                                    </span>
                                  )}
                                </div>
                                <span className="font-semibold text-slate-900 block">{item.clause_title}</span>
                              </td>
                              <td className="p-3 text-slate-600">{item.tender_requirement}</td>
                              {activeAnalysisOption === 'desire' && <td className="p-3 text-teal-800 font-mono font-medium">{item.active_val}</td>}
                              {activeAnalysisOption === 'jv' && <td className="p-3 text-teal-800 font-bold font-mono font-medium">{item.active_val}</td>}
                              {activeAnalysisOption === 'combined' && (
                                <>
                                  <td className="p-3 text-teal-800 font-mono">{item.desire_value}</td>
                                  <td className="p-3 text-teal-800 font-bold font-mono">{item.jv_value}</td>
                                  <td className="p-3 text-slate-900 font-mono font-bold">{item.combined_value}</td>
                                  <td className="p-3 text-slate-700 font-medium font-mono text-[11px]">{item.applicable_jv_rule}</td>
                                </>
                              )}
                              <td className="p-3">
                                <span
                                  className={`inline-flex items-center space-x-1 px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold ${
                                    statusVal === 'MATCH'
                                      ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                                      : (statusVal === 'POSSIBLE MATCH' || statusVal.includes('POSSIBLE') || statusVal.includes('MANUAL'))
                                      ? 'bg-indigo-50 text-indigo-900 border border-indigo-300 font-bold shadow-sm'
                                      : statusVal === 'PARTIAL MATCH'
                                      ? 'bg-amber-100 text-amber-900 font-bold border border-amber-200'
                                      : statusVal === 'NOT MATCHING'
                                      ? 'bg-rose-100 text-rose-800 border border-rose-200'
                                      : 'bg-slate-100 text-slate-700 border border-slate-300'
                                  }`}
                                >
                                  {statusVal === 'MATCH' && <CheckCircle2 className="w-3 h-3" />}
                                  {(statusVal === 'POSSIBLE MATCH' || statusVal.includes('POSSIBLE') || statusVal.includes('MANUAL')) && <AlertTriangle className="w-3 h-3 text-indigo-600" />}
                                  {statusVal === 'PARTIAL MATCH' && <AlertTriangle className="w-3 h-3 text-amber-700" />}
                                  {statusVal === 'NOT MATCHING' && <XCircle className="w-3 h-3" />}
                                  {statusVal === 'DATA NOT AVAILABLE' && <HelpCircle className="w-3 h-3" />}
                                  <span>{statusVal === 'POSSIBLE MATCH' ? 'Possible Match — Manual Verification Required' : statusVal}</span>
                                </span>
                              </td>
                              <td className="p-3 font-mono font-bold text-teal-800 font-semibold">
                                {item.active_pct}%
                              </td>
                              <td className="p-3 text-slate-700 font-medium text-[11px]">{item.gap_notes}</td>
                              <td className="p-3 text-slate-600 font-mono text-[11px]">{item.required_doc}</td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })()}

          {/* Empty State — No Clauses */}
          {perspective.evaluatedClauses.length === 0 && (
            <div className="glass-card p-10 rounded-2xl border border-slate-200 bg-white text-center space-y-4">
              <div className="w-12 h-12 rounded-full bg-amber-50 border border-amber-200 flex items-center justify-center mx-auto">
                <HelpCircle className="w-6 h-6 text-amber-600" />
              </div>
              <h4 className="text-sm font-bold text-slate-900">Clause Extraction Incomplete</h4>
              <p className="text-xs text-slate-600 font-medium max-w-sm mx-auto">
                The AI could not extract individual clauses from the uploaded document. This may be a scanned/image PDF.
                The executive summary above still provides an overall eligibility assessment.
              </p>
              <button
                onClick={() => setCurrentStep(1)}
                className="px-5 py-2.5 rounded-xl bg-teal-700 text-white font-bold text-xs hover:bg-teal-800 transition cursor-pointer"
              >
                Try Again with a Different Document
              </button>
            </div>
          )}

          {/* AI Partner Recommendation Cards — Only shown during Combined Consortium view */}
          {(() => {
            const recs = (evaluationReport as any).partner_recommendations as Array<any>;
            if (!recs || recs.length === 0 || activeAnalysisOption !== 'combined') return null;
            const isDesireStandalone100 = (perspective.tabScores?.desire === '100%' || perspective.option1_pct === '100%' || (typeof evaluationReport.desire_alone?.score === 'number' && evaluationReport.desire_alone.score >= 90));

            return (
              <div className="glass-card p-6 rounded-2xl border border-slate-200 bg-white space-y-4 shadow-sm">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="flex items-center space-x-2">
                    <Users className="w-5 h-5 text-teal-800" />
                    <h3 className="text-sm font-bold text-slate-900">AI-Ranked JV Partner Options for Consortium Bidding</h3>
                  </div>
                  <span className="text-[10px] font-mono text-slate-600 font-bold uppercase">Ranked by Financial & Technical Fit</span>
                </div>

                {isDesireStandalone100 && (
                  <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-300 flex items-center space-x-2.5 text-xs font-semibold text-emerald-950">
                    <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                    <span>🟢 <strong>Standalone Qualification Confirmed</strong>: Desire Energy is 100% Qualified alone for this tender. Joint Venture bidding is optional.</span>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {recs.slice(0, 3).map((rec: any, i: number) => {
                    const cId = rec.company_id || rec.partner_id || `comp-${i}`;
                    const cName = rec.company_name || rec.partner_name || rec.name || 'JV Partner';
                    const cReason = rec.reason || rec.suitability || rec.key_advantage || rec.rationale || 'High capability partner';
                    const cRank = rec.rank || (i + 1);
                    const cScore = rec.match_score || 85;
                    const cTurnover = rec.turnover_cr || (cId === 'comp-vhp-04' ? 191.39 : cId === 'comp-aapl-05' ? 35.22 : 37.01);
                    const isSelected = selectedJvPartnerId === cId;

                    return (
                      <div
                        key={cId}
                        onClick={() => setSelectedJvPartnerId(cId)}
                        className={`p-4 rounded-xl border-2 cursor-pointer transition-all ${
                          isSelected
                            ? 'border-teal-700 bg-teal-50/80 shadow-md ring-2 ring-teal-600/30'
                            : 'border-slate-300 bg-white hover:border-teal-400 hover:bg-slate-50'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2 mb-2">
                          <div className="flex items-center space-x-1.5 flex-wrap gap-y-1">
                            <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-teal-900 text-white">Rank #{cRank}</span>
                            {isSelected && (
                              <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-emerald-700 text-white shadow-sm">Selected Partner</span>
                            )}
                          </div>
                          <div className="text-right shrink-0">
                            <span className={`text-sm font-bold font-mono ${
                              cScore >= 90 ? 'text-emerald-800 font-bold' : cScore >= 70 ? 'text-amber-800 font-bold' : 'text-rose-800'
                            }`}>{cScore}% Fit</span>
                          </div>
                        </div>

                        <h4 className="text-xs font-bold text-slate-900 mb-1">{cName}</h4>
                        <p className="text-[11px] text-slate-800 font-medium leading-relaxed mb-3">{cReason}</p>

                        <div className="pt-2 border-t border-slate-200 flex items-center justify-between text-[10px] font-mono">
                          <span className="text-teal-950 font-bold">Avg Turnover: ₹{cTurnover} Cr</span>
                          <span className="text-slate-700 font-bold">Desire {desireEquityRatio}% : Partner {partnerEquityRatio}%</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })()}

          {/* Step 3 Navigation Actions */}
          <div className="flex justify-between pt-4 border-t border-slate-200">
            <button
              onClick={() => setCurrentStep(1)}
              className="px-5 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold flex items-center space-x-2"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Back to Step 1</span>
            </button>
            <button
              onClick={() => setCurrentStep(4)}
              className="px-6 py-2.5 rounded-xl bg-teal-700 hover:bg-teal-800 text-white font-bold text-xs shadow-lg shadow-teal-900/20 flex items-center space-x-2"
            >
              <span>Proceed to Step 4: Submit to Queue</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* STEP 4: SUBMIT TO QUEUE */}
      {currentStep === 4 && (
        <div className="glass-card p-8 rounded-2xl border border-slate-200 space-y-6 text-center max-w-2xl mx-auto">
          <div className="w-12 h-12 rounded-full bg-emerald-100 text-emerald-800 font-bold border border-emerald-200 flex items-center justify-center mx-auto">
            <CheckCircle2 className="w-6 h-6" />
          </div>
          <div className="space-y-2">
            <h3 className="text-lg font-bold text-slate-900">Save Dynamic Assessment & Add to Process Queue</h3>
            <p className="text-xs text-slate-700 font-medium">
              The dynamic AI evaluation report for '{tenderTitle}' has been generated with {jvComp.name} consortium ({desireEquityRatio}:{partnerEquityRatio} equity ratio) and saved to the database. Submit to enter stage 1 of the tender process queue.
            </p>
          </div>

          <div className="pt-4 flex justify-center space-x-4">
            <button
              onClick={() => setCurrentStep(3)}
              className="px-5 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold text-xs"
            >
              Review Report
            </button>
            <button
              onClick={handleSubmitToQueue}
              className="px-6 py-2.5 rounded-xl bg-teal-700 hover:bg-teal-800 text-white font-bold text-xs shadow-lg shadow-teal-900/20"
            >
              Submit to Queue
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
