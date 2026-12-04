'use client';

import React, { useEffect, useState } from 'react';
import {
  FileCheck2,
  Table as TableIcon,
  ShieldCheck,
  FileText,
  Search,
  CheckCircle2,
  XCircle,
  HelpCircle,
  Info,
  Edit3,
  Check,
  Clock,
  BookOpen,
  AlertTriangle,
  AlertOctagon,
  ChevronDown,
  ChevronUp,
  Terminal,
  Copy,
  Download,
  Printer,
  Building2,
  Users,
  Layers,
} from 'lucide-react';
import {
  buildCheckEligibilityFourTabModel,
  applyCriterionReviewAction,
  type CheckEligibilityFourTabModel,
  type UnifiedCriterionReviewItem,
  type UnifiedReconstructedTable,
  type JvSelectionResolution,
} from '@/lib/new-eligibility/eligibilityUiAdapter';

export interface EligibilityResultTabsProps {
  report: any;
  perspective: any;
  jvResolution: JvSelectionResolution;
  onDownloadPdf: () => void;
}

type ResultTabKey = 'criteria' | 'tables' | 'evaluation' | 'report';

export const EligibilityResultTabs: React.FC<EligibilityResultTabsProps> = ({
  report,
  perspective,
  jvResolution,
  onDownloadPdf,
}) => {
  const [activeTab, setActiveTab] = useState<ResultTabKey>('criteria');
  const [model, setModel] = useState<CheckEligibilityFourTabModel>(() =>
    buildCheckEligibilityFourTabModel(report, perspective, jvResolution)
  );

  // Sync session state whenever a fresh report or JV perspective arrives
  useEffect(() => {
    setModel(buildCheckEligibilityFourTabModel(report, perspective, jvResolution));
    setSelectedTableIndex(0);
  }, [report, perspective, jvResolution]);

  // Tab 1 filters & modals
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  const [selectedMateriality, setSelectedMateriality] = useState<string>('ALL');
  const [selectedEvalStatus, setSelectedEvalStatus] = useState<string>('ALL');
  const [selectedReviewStatus, setSelectedReviewStatus] = useState<string>('ALL');
  const [editingCriterion, setEditingCriterion] = useState<UnifiedCriterionReviewItem | null>(null);
  const [editValue, setEditValue] = useState('');
  const [editUnit, setEditUnit] = useState('');
  const [editReason, setEditReason] = useState('');
  const [rejectingCriterion, setRejectingCriterion] = useState<UnifiedCriterionReviewItem | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  // Tab 2 table selector (0-based index into model.tables)
  const [selectedTableIndex, setSelectedTableIndex] = useState<number>(0);

  // Tab 3 expanders & JV tab
  const [evalScenarioTab, setEvalScenarioTab] = useState<'standalone' | 'jv'>('standalone');
  const [openGroup, setOpenGroup] = useState<string | null>('financial');

  // Tab 4 report controls
  const [reportViewMode, setReportViewMode] = useState<'structured' | 'terminal' | 'markdown'>('structured');
  const [copiedReport, setCopiedReport] = useState(false);

  const handleUpdateCriterion = (
    target: UnifiedCriterionReviewItem,
    action: { type: 'APPROVE' | 'EDIT' | 'REJECT'; editedValue?: string; editedUnit?: string; reason?: string }
  ) => {
    const updatedItem = applyCriterionReviewAction(target, action);
    setModel((prev) => ({
      ...prev,
      criteria: prev.criteria.map((c) =>
        c.criterion_id === target.criterion_id && c.clause_number === target.clause_number ? updatedItem : c
      ),
    }));
  };

  const filteredCriteria = model.criteria.filter((c) => {
    const q = searchTerm.trim().toLowerCase();
    const matchesSearch =
      !q ||
      c.criterion_id.toLowerCase().includes(q) ||
      c.clause_number.toLowerCase().includes(q) ||
      c.requirement_summary.toLowerCase().includes(q) ||
      c.verbatim_quote.toLowerCase().includes(q) ||
      c.parameter_key.toLowerCase().includes(q);

    const matchesCategory =
      selectedCategory === 'ALL' || c.category === selectedCategory;

    const matchesMateriality =
      selectedMateriality === 'ALL' ||
      (selectedMateriality === 'MANDATORY' && c.materiality_group === 'MANDATORY') ||
      (selectedMateriality === 'CONTRACT_INFO' && c.materiality_group === 'CONTRACT_INFO');

    const matchesEvalStatus =
      selectedEvalStatus === 'ALL' || c.evaluation_status === selectedEvalStatus;

    const matchesReviewStatus =
      selectedReviewStatus === 'ALL' || c.review_status === selectedReviewStatus;

    return matchesSearch && matchesCategory && matchesMateriality && matchesEvalStatus && matchesReviewStatus;
  });

  const activeTable: UnifiedReconstructedTable | undefined =
    model.tables[selectedTableIndex] || model.tables[0];

  const evalStatusBadge = (st: UnifiedCriterionReviewItem['evaluation_status']) => {
    if (st === 'PASS') {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-mono font-bold bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-700">
          <CheckCircle2 className="w-3.5 h-3.5" />
          PASS
        </span>
      );
    }
    if (st === 'FAIL') {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-mono font-bold bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300 border border-rose-300 dark:border-rose-700">
          <XCircle className="w-3.5 h-3.5" />
          FAIL
        </span>
      );
    }
    if (st === 'INFO') {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-mono font-bold bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 border border-slate-300 dark:border-slate-700">
          <Info className="w-3.5 h-3.5" />
          INFO
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-mono font-bold bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300 border border-amber-300 dark:border-amber-700">
        <HelpCircle className="w-3.5 h-3.5" />
        CANNOT CHECK
      </span>
    );
  };

  const reviewBadge = (st: UnifiedCriterionReviewItem['review_status']) => {
    switch (st) {
      case 'APPROVED':
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-700">
            <CheckCircle2 className="w-3 h-3" />
            APPROVED
          </span>
        );
      case 'EDITED':
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-purple-100 dark:bg-purple-950/70 text-purple-800 dark:text-purple-300 border border-purple-300 dark:border-purple-700">
            <Edit3 className="w-3 h-3" />
            EDITED
          </span>
        );
      case 'REJECTED':
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 dark:bg-rose-950/70 text-rose-800 dark:text-rose-300 border border-rose-300 dark:border-rose-700">
            <XCircle className="w-3 h-3" />
            REJECTED
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700">
            <Clock className="w-3 h-3" />
            VERIFIED
          </span>
        );
    }
  };

  const handleCopyText = () => {
    const text =
      reportViewMode === 'markdown'
        ? model.finalReport.markdownReport
        : model.finalReport.renderedText;
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(text);
      setCopiedReport(true);
      setTimeout(() => setCopiedReport(false), 2000);
    }
  };

  const handleDownloadText = (ext: 'txt' | 'md') => {
    const content = ext === 'md' ? model.finalReport.markdownReport : model.finalReport.renderedText;
    const mime = ext === 'md' ? 'text/markdown;charset=utf-8' : 'text/plain;charset=utf-8';
    const el = document.createElement('a');
    el.href = URL.createObjectURL(new Blob([content], { type: mime }));
    el.download = `Desire_Eligibility_Report_${(report?.tender_id || 'evaluation').replace(/[^a-zA-Z0-9_-]/g, '_')}.${ext}`;
    document.body.appendChild(el);
    el.click();
    document.body.removeChild(el);
  };

  return (
    <div className="space-y-5">
      {/* Navigation Header for the 4 Restored Check Eligibility Result Tabs */}
      <div className="bg-white dark:bg-[#0b1426] border border-slate-200 dark:border-slate-800 rounded-2xl p-2 shadow-sm overflow-x-auto">
        <div className="flex items-center gap-1.5 min-w-max">
          {[
            { id: 'criteria' as const, label: `Criteria Review (${model.counts.total})`, icon: FileCheck2 },
            { id: 'tables' as const, label: `Reconstructed Tables (${model.tables.length})`, icon: TableIcon },
            { id: 'evaluation' as const, label: 'Dual Eligibility Evaluation', icon: ShieldCheck },
            { id: 'report' as const, label: 'Final Evaluation Report', icon: FileText },
          ].map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`px-4 py-2.5 rounded-xl text-xs font-bold flex items-center gap-2 transition-all cursor-pointer ${isActive
                    ? 'bg-emerald-700 text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
              >
                <Icon className="w-4 h-4" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* TAB 1: CRITERIA REVIEW */}
      {activeTab === 'criteria' && (
        <div className="space-y-4">
          <div className="bg-white dark:bg-[#0b1426] border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-sm space-y-3">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="relative flex-1 max-w-lg">
                <Search className="w-4 h-4 absolute left-3 top-2.5 text-slate-400" />
                <input
                  type="text"
                  placeholder="Search by criterion ID, clause number, quote text, or parameter..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="w-full pl-9 pr-3 py-1.5 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>
              <div className="text-xs font-mono text-slate-600 dark:text-slate-300">
                Showing <strong>{filteredCriteria.length}</strong> of <strong>{model.counts.total}</strong> Extracted Criteria
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-4 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-slate-500 font-semibold">Category:</span>
                {[
                  { id: 'ALL', label: `All (${model.counts.total})` },
                  { id: 'Financial', label: `Financial (${model.counts.financial})` },
                  { id: 'Technical', label: `Technical (${model.counts.technical})` },
                  { id: 'Others', label: `Others (${model.counts.others})` },
                  { id: 'Checklist / Terms / Scope', label: `Checklist / Terms / Scope (${model.counts.checklistTermsScope})` },
                ].map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setSelectedCategory(cat.id)}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer ${selectedCategory === cat.id
                        ? 'bg-emerald-600 text-white'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                      }`}
                  >
                    {cat.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1.5">
                <span className="text-slate-500 font-semibold">Materiality:</span>
                {[
                  { id: 'ALL', label: 'All' },
                  { id: 'MANDATORY', label: 'Mandatory' },
                  { id: 'CONTRACT_INFO', label: 'Contract / Info' },
                ].map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setSelectedMateriality(m.id)}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer ${selectedMateriality === m.id
                        ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                      }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-slate-500 font-semibold">Evaluation Status:</span>
                {[
                  { id: 'ALL', label: `All (${model.counts.total})` },
                  { id: 'PASS', label: `PASS (${model.counts.passCount})` },
                  { id: 'FAIL', label: `FAIL (${model.counts.failCount})` },
                  { id: 'CANNOT CHECK', label: `CANNOT CHECK (${model.counts.cannotCheckCount})` },
                  { id: 'INFO', label: `INFO (${model.counts.infoCount})` },
                ].map((ev) => (
                  <button
                    key={ev.id}
                    type="button"
                    onClick={() => setSelectedEvalStatus(ev.id)}
                    className={`px-2 py-0.5 rounded text-[11px] font-mono font-bold cursor-pointer ${selectedEvalStatus === ev.id
                        ? ev.id === 'PASS'
                          ? 'bg-emerald-700 text-white'
                          : ev.id === 'FAIL'
                            ? 'bg-rose-700 text-white'
                            : ev.id === 'CANNOT CHECK'
                              ? 'bg-amber-600 text-white'
                              : 'bg-slate-900 dark:bg-white text-white dark:text-slate-900'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                      }`}
                  >
                    {ev.label}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-slate-500 font-semibold">Reviewer Workflow Status:</span>
                {[
                  { id: 'ALL', label: 'All' },
                  { id: 'VERIFIED', label: 'Verified' },
                  { id: 'APPROVED', label: 'Approved' },
                  { id: 'EDITED', label: 'Edited' },
                  { id: 'REJECTED', label: 'Rejected' },
                ].map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => setSelectedReviewStatus(s.id)}
                    className={`px-2 py-0.5 rounded text-[11px] font-medium cursor-pointer ${selectedReviewStatus === s.id
                        ? 'bg-slate-800 dark:bg-slate-200 text-white dark:text-slate-900'
                        : 'text-slate-500 hover:text-slate-800'
                      }`}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="space-y-4">
            {filteredCriteria.map((item) => (
              <div
                key={`${item.criterion_id}-${item.clause_number}`}
                className="bg-white dark:bg-[#0b1426] border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-sm space-y-4"
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-mono font-bold px-2 py-0.5 rounded bg-slate-900 text-white dark:bg-white dark:text-slate-900">
                      {item.criterion_id}
                    </span>
                    <span className="text-xs font-bold text-slate-800 dark:text-slate-200">
                      {item.clause_number}
                    </span>
                    <span className="text-xs font-mono px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                      {item.source_page ? `Page ${item.source_page}` : 'Page N/A'}
                    </span>
                    <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                      {item.category}
                    </span>
                    <span className="text-[11px] font-bold px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                      {item.materiality_group === 'MANDATORY' ? 'Mandatory' : 'Optional / Contract / Info'} ({item.materiality})
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    {evalStatusBadge(item.evaluation_status)}
                    {reviewBadge(item.review_status)}
                  </div>
                </div>

                <div>
                  <h4 className="text-sm font-bold text-slate-900 dark:text-white">{item.requirement_summary}</h4>
                  <div className="mt-1 flex flex-wrap gap-3 text-xs font-mono text-slate-500 dark:text-slate-400">
                    <span>Parameter: <strong className="text-slate-700 dark:text-slate-200">{item.parameter_key}</strong></span>
                    <span>Extracted: <strong className="text-slate-800 dark:text-white">
                      {item.extracted_value !== null && item.extracted_value !== undefined && String(item.extracted_value).trim() !== ''
                        ? String(item.edited_value ?? item.extracted_value)
                        : 'Qualitative Requirement'}
                      {item.extracted_unit ? ` ${item.extracted_unit}` : ''}
                    </strong></span>
                    <span>Conditions: <strong className="text-slate-700 dark:text-slate-200">{item.measurement_conditions}</strong></span>
                  </div>
                </div>

                <div className="bg-slate-50 dark:bg-slate-800/60 rounded-xl p-3.5 border-l-4 border-emerald-500">
                  <p className="text-[10px] font-mono font-bold text-slate-500 uppercase tracking-wider mb-1 flex items-center gap-1.5">
                    <BookOpen className="w-3.5 h-3.5" />
                    Original Tender Quotation ({item.clause_number}, {item.source_page ? `Page ${item.source_page}` : 'Page N/A'})
                  </p>
                  <blockquote className="text-xs text-slate-700 dark:text-slate-200 italic leading-relaxed">
                    &ldquo;{item.verbatim_quote}&rdquo;
                  </blockquote>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  <div className="p-3 rounded-xl bg-emerald-50/50 dark:bg-emerald-950/20 border border-emerald-200/80 dark:border-emerald-900 space-y-1">
                    <div className="font-bold text-emerald-900 dark:text-emerald-300 uppercase font-mono text-[10px]">
                      Company Evidence & Source Provenance (Verification: {item.verification_status})
                    </div>
                    <p className="text-slate-800 dark:text-slate-200 font-medium">{item.company_evidence_summary}</p>
                    {item.evidence_sources.length > 0 ? (
                      <ul className="list-disc pl-4 space-y-0.5 text-[11px] font-mono text-slate-600 dark:text-slate-300">
                        {item.evidence_sources.map((src, idx) => (
                          <li key={idx}>{src}</li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-[11px] font-mono text-amber-800 dark:text-amber-300">
                        No verified company document cited.
                      </p>
                    )}
                  </div>

                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-bold text-slate-700 dark:text-slate-300 uppercase font-mono text-[10px]">
                        {item.verification_mode === 'GEMINI_AI_RECONCILED'
                          ? 'Gemini AI & Rule Verification'
                          : item.verification_mode === 'LEGACY_RULE_AUDIT'
                            ? 'Legacy Rule Evaluation'
                            : 'Evidence Verification Reasoning & Comparison'}
                      </span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`text-[9px] font-mono px-1.5 py-0.5 rounded font-bold ${item.verification_mode === 'GEMINI_AI_RECONCILED'
                              ? 'bg-indigo-100 dark:bg-indigo-950 text-indigo-800 dark:text-indigo-200 border border-indigo-300 dark:border-indigo-700'
                              : item.verification_mode === 'LEGACY_RULE_AUDIT'
                                ? 'bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-200 border border-amber-300 dark:border-amber-700'
                                : 'bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                            }`}
                        >
                          {item.verification_mode === 'GEMINI_AI_RECONCILED'
                            ? `Gemini AI Verified${item.verification_model_used ? ` (${item.verification_model_used})` : ''}`
                            : item.verification_mode === 'LEGACY_RULE_AUDIT'
                              ? 'Legacy Engine (Non-Vision)'
                              : 'Deterministic Rule Audit (Offline)'}
                        </span>
                        {item.evidence_assessment_state && (
                          <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-bold">
                            {item.evidence_assessment_state}
                          </span>
                        )}
                      </div>
                    </div>
                    {item.comparison_or_calculation_performed && (
                      <p className="text-[11px] font-mono text-slate-600 dark:text-slate-300">
                        <strong>Comparison:</strong> {item.comparison_or_calculation_performed}
                      </p>
                    )}
                    <p className="text-slate-700 dark:text-slate-300 leading-relaxed">
                      {item.ai_verification_reasoning || item.missing_evidence_or_explanation}
                    </p>
                    {item.rule_constraint_applied && (
                      <p className="text-[10px] font-mono text-emerald-700 dark:text-emerald-400">
                        Rule Check: {item.rule_constraint_applied}
                      </p>
                    )}
                    {item.correction_reason && (
                      <p className="text-[11px] font-mono text-purple-700 dark:text-purple-300 pt-1">
                        Optional Reviewer Note (does not override AI result): {item.correction_reason}
                      </p>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2 pt-1 border-t border-slate-100 dark:border-slate-800">
                  <button
                    type="button"
                    onClick={() => handleUpdateCriterion(item, { type: 'APPROVE' })}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 hover:bg-emerald-100 cursor-pointer"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>Approve</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingCriterion(item);
                      setEditValue(item.extracted_value !== null && item.extracted_value !== undefined ? String(item.extracted_value) : '');
                      setEditUnit(item.extracted_unit || '');
                      setEditReason(item.correction_reason || 'Verified against verbatim tender clause text.');
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 cursor-pointer"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    <span>Edit</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setRejectingCriterion(item);
                      setRejectReason(item.correction_reason || '');
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800 hover:bg-rose-100 cursor-pointer"
                  >
                    <XCircle className="w-3.5 h-3.5" />
                    <span>Reject</span>
                  </button>
                </div>
              </div>
            ))}

            {filteredCriteria.length === 0 && (
              <div className="p-10 text-center text-xs text-slate-500 bg-white dark:bg-[#0b1426] rounded-2xl border border-slate-200 dark:border-slate-800">
                No criteria match your current search or filter selection.
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: RECONSTRUCTED TABLES */}
      {activeTab === 'tables' && (
        <div className="space-y-4">
          {model.tables.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-500 bg-white dark:bg-[#0b1426] rounded-2xl border border-slate-200 dark:border-slate-800">
              No structured tables were returned in this report payload. When Gemini Vision extracts tables from an uploaded PDF, complete multi-page matrices appear here without row truncation.
            </div>
          ) : (
            <>
              <div className="bg-white dark:bg-[#0b1426] border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-sm space-y-3">
                <div className="text-xs font-mono font-bold text-slate-800 dark:text-slate-200 uppercase tracking-wider">
                  {model.tables.length} Reconstructed Tender Table(s) — Zero Row Truncation
                </div>
                <div className="flex flex-wrap gap-2">
                  {model.tables.map((t, idx) => (
                    <button
                      key={`${t.table_identifier}-${idx}`}
                      type="button"
                      onClick={() => setSelectedTableIndex(idx)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${selectedTableIndex === idx
                          ? 'bg-emerald-700 text-white'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                        }`}
                    >
                      {t.table_identifier}: {t.title} (pp. {t.start_page}–{t.end_page})
                    </button>
                  ))}
                </div>
              </div>

              {activeTable && (
                <div className="bg-white dark:bg-[#0b1426] border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-sm space-y-4">
                  <div className="flex flex-col md:flex-row md:items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="px-2 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300 font-mono text-xs font-bold">
                          {activeTable.table_identifier}
                        </span>
                        <span className="text-xs font-mono text-slate-500">
                          Pages {activeTable.start_page}{activeTable.end_page !== activeTable.start_page ? `–${activeTable.end_page}` : ''}
                        </span>
                        {activeTable.is_multi_page && (
                          <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded bg-indigo-100 dark:bg-indigo-950 text-indigo-800 dark:text-indigo-300">
                            Multi-Page Continuation
                          </span>
                        )}
                        <span className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded ${activeTable.reliability_status === 'RELIABLE'
                            ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                            : 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300'
                          }`}>
                          {activeTable.reliability_status} ({Math.round(activeTable.reconstruction_confidence * 100)}% conf)
                        </span>
                      </div>
                      <h3 className="text-base font-bold text-slate-900 dark:text-white mt-1.5">{activeTable.title}</h3>
                    </div>
                    <div className="text-xs font-mono text-slate-500">
                      {activeTable.rows.length} Full Rows • {activeTable.category}
                    </div>
                  </div>

                  {activeTable.quality_issues.length > 0 && (
                    <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200 space-y-1">
                      <div className="font-bold flex items-center gap-1.5">
                        <AlertTriangle className="w-4 h-4 text-amber-600" />
                        Table Quality & Financial Cross-Check Notices
                      </div>
                      <ul className="list-disc pl-5 space-y-0.5">
                        {activeTable.quality_issues.map((iss, i) => (
                          <li key={i}>{iss}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  <div className="overflow-x-auto border border-slate-200 dark:border-slate-700 rounded-xl">
                    <table className="w-full text-xs text-left border-collapse">
                      <thead className="bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 font-mono text-[11px]">
                        {activeTable.header_levels.map((lvl) => (
                          <tr key={lvl.level} className="border-b border-slate-200 dark:border-slate-700">
                            <th className="p-2.5 text-slate-400 text-center w-10">
                              {lvl.level === 1 ? '#' : ''}
                            </th>
                            {lvl.headers.map((h, hIdx) => (
                              <th
                                key={hIdx}
                                colSpan={h.colSpan}
                                rowSpan={h.rowSpan}
                                className="p-2.5 border-l border-slate-200 dark:border-slate-700 font-bold"
                              >
                                {h.title}
                              </th>
                            ))}
                          </tr>
                        ))}
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono">
                        {activeTable.rows.map((row, rIdx) => (
                          <tr
                            key={rIdx}
                            className={
                              row.isSubtotalOrTotalRow
                                ? 'bg-emerald-50/70 dark:bg-emerald-950/30 font-bold'
                                : 'hover:bg-slate-50/60 dark:hover:bg-slate-800/30'
                            }
                          >
                            <td className="p-2.5 text-center text-slate-400 text-[10px]">
                              {row.rowIndex} <span className="block text-[9px]">p.{row.sourcePage}</span>
                            </td>
                            {row.cells.map((cell, cIdx) => (
                              <td
                                key={cIdx}
                                colSpan={cell.colSpan}
                                rowSpan={cell.rowSpan}
                                className="p-2.5 border-l border-slate-100 dark:border-slate-800 text-slate-800 dark:text-slate-200"
                              >
                                <span>{cell.isEmptyStructural || cell.value === '' ? '—' : cell.value}</span>
                                {cell.unit && !String(cell.value).includes(cell.unit) && (
                                  <span className="ml-1 text-[10px] text-slate-500">{cell.unit}</span>
                                )}
                                {cell.uncertaintyFlag && cell.uncertaintyFlag !== 'NONE' && (
                                  <span className="ml-1.5 text-[10px] px-1.5 py-0.2 rounded bg-amber-100 text-amber-800">
                                    {cell.uncertaintyFlag}
                                  </span>
                                )}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {activeTable.footnotes.length > 0 && (
                    <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs">
                      <span className="font-bold text-slate-700 dark:text-slate-300 block mb-1">Footnotes:</span>
                      <ul className="list-disc pl-5 text-slate-600 dark:text-slate-400 space-y-0.5">
                        {activeTable.footnotes.map((fn, i) => (
                          <li key={i}>{fn}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* TAB 3: DUAL ELIGIBILITY EVALUATION */}
      {activeTab === 'evaluation' && (
        <div className="space-y-5">
          <div className="bg-white dark:bg-[#0b1426] border border-slate-200 dark:border-slate-800 rounded-xl p-2 flex items-center justify-between">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setEvalScenarioTab('standalone')}
                className={`px-4 py-2 rounded-lg text-xs font-bold flex items-center gap-2 cursor-pointer ${evalScenarioTab === 'standalone' ? 'bg-emerald-700 text-white' : 'text-slate-600 dark:text-slate-300'
                  }`}
              >
                <Building2 className="w-4 h-4" />
                <span>Desire Alone vs Dual Evaluation</span>
              </button>
              <button
                type="button"
                onClick={() => setEvalScenarioTab('jv')}
                className={`px-4 py-2 rounded-lg text-xs font-bold flex items-center gap-2 cursor-pointer ${evalScenarioTab === 'jv' ? 'bg-emerald-700 text-white' : 'text-slate-600 dark:text-slate-300'
                  }`}
              >
                <Users className="w-4 h-4" />
                <span>JV Policy & Consortium Impact</span>
              </button>
            </div>
          </div>

          {evalScenarioTab === 'standalone' ? (
            <div className="space-y-5">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="bg-white dark:bg-[#0b1426] border border-slate-200 dark:border-slate-800 border-t-4 border-t-emerald-600 rounded-2xl p-5 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-mono font-bold text-slate-500 uppercase">A. Corporate Qualification</span>
                    <span className="px-2.5 py-0.5 rounded-full text-xs font-mono font-bold bg-amber-100 dark:bg-amber-950 text-amber-900 dark:text-amber-300">
                      {model.dualEvaluation.corporate_qualification.status}
                    </span>
                  </div>
                  <p className="text-xs text-slate-700 dark:text-slate-300">{model.dualEvaluation.corporate_qualification.summary}</p>
                  <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-1 text-xs font-mono">
                    <div className="flex justify-between"><span>Financial Eligibility:</span><strong>{model.dualEvaluation.corporate_qualification.financial_status}</strong></div>
                    <div className="flex justify-between"><span>Technical Eligibility:</span><strong>{model.dualEvaluation.corporate_qualification.technical_status}</strong></div>
                    <div className="flex justify-between"><span>Other Legal & Statutory:</span><strong>{model.dualEvaluation.corporate_qualification.others_status}</strong></div>
                  </div>
                </div>

                <div className="bg-white dark:bg-[#0b1426] border border-slate-200 dark:border-slate-800 border-t-4 border-t-amber-500 rounded-2xl p-5 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-mono font-bold text-slate-500 uppercase">B. Proposal Readiness</span>
                    <span className="px-2.5 py-0.5 rounded-full text-xs font-mono font-bold bg-orange-100 dark:bg-orange-950 text-orange-900 dark:text-orange-300">
                      {model.dualEvaluation.proposal_readiness.status}
                    </span>
                  </div>
                  <p className="text-xs text-slate-700 dark:text-slate-300">{model.dualEvaluation.proposal_readiness.summary}</p>
                  {model.dualEvaluation.proposal_readiness.missing_items.length > 0 && (
                    <ul className="list-disc pl-4 text-[11px] text-slate-600 dark:text-slate-400 space-y-0.5">
                      {model.dualEvaluation.proposal_readiness.missing_items.map((m, idx) => (
                        <li key={idx}>{m}</li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              <div className="p-4 rounded-2xl bg-slate-900 text-white border border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="px-2 py-0.5 rounded bg-amber-400 text-slate-950 font-mono text-[10px] font-bold uppercase">
                      C. Overall Verdict
                    </span>
                    <span className="text-sm font-mono font-bold text-amber-300">
                      {model.dualEvaluation.overall_verdict}
                    </span>
                  </div>
                  <p className="text-xs text-slate-300 mt-1">{model.dualEvaluation.overall_verdict_text}</p>
                </div>
              </div>

              {/* Group Accordions Strictly Ordered: Financial -> Technical -> Others */}
              {[
                { key: 'financial', letter: 'A', title: 'Financial Eligibility', status: model.dualEvaluation.corporate_qualification.financial_status, items: model.finalReport.financialCriteria },
                { key: 'technical', letter: 'B', title: 'Technical Eligibility', status: model.dualEvaluation.corporate_qualification.technical_status, items: model.finalReport.technicalCriteria },
                { key: 'others', letter: 'C', title: 'Other Eligibility Conditions', status: model.dualEvaluation.corporate_qualification.others_status, items: model.criteria.filter((c) => c.category === 'Others') },
              ].map((grp) => (
                <div key={grp.key} className="bg-white dark:bg-[#0b1426] border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setOpenGroup(openGroup === grp.key ? null : grp.key)}
                    className="w-full p-4 flex items-center justify-between text-left cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/40"
                  >
                    <div className="flex items-center gap-3">
                      <span className="w-7 h-7 rounded-lg bg-slate-100 dark:bg-slate-800 font-bold text-xs flex items-center justify-center">
                        {grp.letter}
                      </span>
                      <span className="text-sm font-bold text-slate-900 dark:text-white">{grp.title} ({grp.items.length})</span>
                      <span className="text-xs font-mono font-bold px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800">{grp.status}</span>
                    </div>
                    {openGroup === grp.key ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                  </button>
                  {openGroup === grp.key && (
                    <div className="p-4 border-t border-slate-100 dark:border-slate-800 space-y-2 text-xs">
                      {grp.items.length === 0 ? (
                        <p className="text-slate-500">No criteria extracted in this section.</p>
                      ) : (
                        grp.items.map((c) => (
                          <div key={c.criterion_id} className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                            <div>
                              <span className="font-mono font-bold">{c.criterion_id}</span> ({c.clause_number}, p.{c.source_page ?? 'N/A'}): {c.requirement_summary}
                              <div className="text-[11px] text-slate-500 mt-0.5">{c.company_evidence_summary}</div>
                            </div>
                            {evalStatusBadge(c.evaluation_status)}
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <div className={`p-5 rounded-2xl border-2 space-y-3 ${model.dualEvaluation.jv_evaluation.policyStatus === 'PROHIBITED'
                ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-400 dark:border-rose-700'
                : 'bg-white dark:bg-[#0b1426] border-slate-200 dark:border-slate-800'
              }`}>
              <div className="flex items-center gap-2">
                <AlertOctagon className="w-5 h-5 text-rose-600" />
                <h3 className="text-sm font-bold uppercase tracking-wider">
                  JV Policy Status: {model.dualEvaluation.jv_evaluation.policyStatus}
                </h3>
              </div>
              <p className="text-xs text-slate-700 dark:text-slate-200">{model.dualEvaluation.jv_evaluation.reason}</p>
              <div className="text-xs font-mono text-slate-600 dark:text-slate-300 space-y-1">
                <div>Selected Partner: <strong>{model.dualEvaluation.jv_evaluation.selectedPartnerName || 'None (Desire Alone)'}</strong></div>
                <div>Credential Pooling Permitted: <strong>{model.dualEvaluation.jv_evaluation.poolingPermitted ? 'YES' : 'NO'}</strong></div>
                {model.dualEvaluation.jv_evaluation.sourcePage && (
                  <div>Governing Clause Page: <strong>Page {model.dualEvaluation.jv_evaluation.sourcePage}</strong></div>
                )}
                {model.dualEvaluation.jv_evaluation.sourceQuote && (
                  <blockquote className="italic border-l-2 border-slate-400 pl-2">&ldquo;{model.dualEvaluation.jv_evaluation.sourceQuote}&rdquo;</blockquote>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 4: FINAL EVALUATION REPORT */}
      {activeTab === 'report' && (
        <div className="space-y-4">
          <div className="bg-white dark:bg-[#0b1426] border border-slate-200 dark:border-slate-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-lg text-xs">
              {[
                { id: 'structured' as const, label: 'Executive Report', icon: Layers },
                { id: 'terminal' as const, label: 'Monospace View', icon: Terminal },
                { id: 'markdown' as const, label: 'Markdown View', icon: FileText },
              ].map((m) => {
                const Icon = m.icon;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setReportViewMode(m.id)}
                    className={`px-3 py-1.5 rounded-md font-bold flex items-center gap-1.5 cursor-pointer ${reportViewMode === m.id ? 'bg-emerald-700 text-white' : 'text-slate-600 dark:text-slate-300'
                      }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    <span>{m.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleCopyText}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                {copiedReport ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedReport ? 'Copied' : 'Copy'}</span>
              </button>
              <button
                type="button"
                onClick={() => handleDownloadText('md')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>.MD</span>
              </button>
              <button
                type="button"
                onClick={onDownloadPdf}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-900 dark:bg-white text-white dark:text-slate-900 cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>Printable PDF</span>
              </button>
            </div>
          </div>

          {reportViewMode === 'structured' && (
            <div className="bg-white dark:bg-[#0b1426] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-5 text-xs">
              <div className="border-b border-slate-200 dark:border-slate-800 pb-3">
                <h2 className="text-lg font-bold text-slate-900 dark:text-white">{model.finalReport.tenderTitle}</h2>
                <p className="text-slate-600 dark:text-slate-300 mt-1">{model.finalReport.executiveSummary}</p>
                <div className="mt-2 flex flex-wrap gap-2 font-mono text-[11px]">
                  <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-900 font-bold">Overall Verdict: {model.dualEvaluation.overall_verdict}</span>
                  <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800">Corporate Qualification: {model.dualEvaluation.corporate_qualification.status}</span>
                  <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800">Proposal Readiness: {model.dualEvaluation.proposal_readiness.status}</span>
                  <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800">JV Policy: {model.dualEvaluation.jv_evaluation.policyStatus}</span>
                </div>
              </div>

              {model.finalReport.auditWarnings.length > 0 && (
                <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 space-y-1">
                  <div className="font-bold text-amber-900 dark:text-amber-200">Extraction Warnings & Limitations</div>
                  <ul className="list-disc pl-4 space-y-0.5 text-amber-900 dark:text-amber-200">
                    {model.finalReport.auditWarnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}

              {[
                { title: '1. Financial Eligibility', items: model.finalReport.financialCriteria },
                { title: '2. Technical Eligibility', items: model.finalReport.technicalCriteria },
                { title: '3. Other Eligibility Conditions & Submission Checklist', items: model.finalReport.otherCriteria },
              ].map((sec) => (
                <div key={sec.title} className="space-y-2">
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white border-b border-slate-100 dark:border-slate-800 pb-1">
                    {sec.title} ({sec.items.length})
                  </h3>
                  {sec.items.map((c) => (
                    <div key={c.criterion_id} className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-900/50 border border-slate-200 dark:border-slate-800 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-slate-900 dark:text-white">
                          [{c.criterion_id}] {c.clause_number} ({c.source_page ? `Page ${c.source_page}` : 'Page N/A'}) — {c.requirement_summary}
                        </span>
                        {evalStatusBadge(c.evaluation_status)}
                      </div>
                      <div className="text-slate-600 dark:text-slate-300">
                        Evidence: {c.company_evidence_summary} {c.evidence_sources.length > 0 ? `| Sources: ${c.evidence_sources.join('; ')}` : ''}
                      </div>
                      <div className="text-slate-500">{c.missing_evidence_or_explanation}</div>
                    </div>
                  ))}
                </div>
              ))}

              {model.finalReport.missingDocuments.length > 0 && (
                <div className="space-y-1 pt-2 border-t border-slate-200 dark:border-slate-800">
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">Missing Documents & Unverified Evidence ({model.finalReport.missingDocuments.length})</h3>
                  <ul className="list-disc pl-5 text-slate-600 dark:text-slate-300 space-y-0.5">
                    {model.finalReport.missingDocuments.map((d, i) => (
                      <li key={i}>{d}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {reportViewMode === 'terminal' && (
            <pre className="p-5 rounded-2xl bg-slate-950 text-slate-100 font-mono text-xs whitespace-pre-wrap overflow-x-auto max-h-[640px] overflow-y-auto">
              {model.finalReport.renderedText}
            </pre>
          )}

          {reportViewMode === 'markdown' && (
            <pre className="p-5 rounded-2xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200 font-mono text-xs whitespace-pre-wrap overflow-x-auto max-h-[640px] overflow-y-auto">
              {model.finalReport.markdownReport}
            </pre>
          )}
        </div>
      )}

      {/* Edit Modal (Session-only; never alters evaluation status or fabricates evidence) */}
      {editingCriterion && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-xl max-w-lg w-full p-6 shadow-xl border border-slate-200 dark:border-slate-800 space-y-4 text-xs">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <h3 className="text-sm font-bold">Edit Criterion Annotation: {editingCriterion.criterion_id}</h3>
              <button type="button" onClick={() => setEditingCriterion(null)}>✕</button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="font-semibold block mb-1">Value</label>
                <input type="text" value={editValue} onChange={(e) => setEditValue(e.target.value)} className="w-full p-2 border rounded-lg dark:bg-slate-800 dark:border-slate-700" />
              </div>
              <div>
                <label className="font-semibold block mb-1">Unit</label>
                <input type="text" value={editUnit} onChange={(e) => setEditUnit(e.target.value)} className="w-full p-2 border rounded-lg dark:bg-slate-800 dark:border-slate-700" />
              </div>
              <div>
                <label className="font-semibold block mb-1">Reviewer Note</label>
                <textarea rows={3} value={editReason} onChange={(e) => setEditReason(e.target.value)} className="w-full p-2 border rounded-lg dark:bg-slate-800 dark:border-slate-700" />
              </div>
              <p className="text-[11px] text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 p-2 rounded-lg">
                Session annotation only: manual edits do not fabricate company evidence or elevate CANNOT CHECK / FAIL to PASS.
              </p>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setEditingCriterion(null)} className="px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800">Cancel</button>
              <button
                type="button"
                onClick={() => {
                  handleUpdateCriterion(editingCriterion, {
                    type: 'EDIT',
                    editedValue: editValue,
                    editedUnit: editUnit,
                    reason: editReason,
                  });
                  setEditingCriterion(null);
                }}
                className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white font-bold"
              >
                Save Session Note
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reject Modal */}
      {rejectingCriterion && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-xl max-w-md w-full p-6 shadow-xl border border-slate-200 dark:border-slate-800 space-y-4 text-xs">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <h3 className="text-sm font-bold text-rose-600">Reject Criterion: {rejectingCriterion.criterion_id}</h3>
              <button type="button" onClick={() => setRejectingCriterion(null)}>✕</button>
            </div>
            <textarea rows={3} value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} placeholder="Explain why this clause is marked rejected..." className="w-full p-2 border rounded-lg dark:bg-slate-800 dark:border-slate-700" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setRejectingCriterion(null)} className="px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800">Cancel</button>
              <button
                type="button"
                onClick={() => {
                  handleUpdateCriterion(rejectingCriterion, { type: 'REJECT', reason: rejectReason });
                  setRejectingCriterion(null);
                }}
                className="px-3 py-1.5 rounded-lg bg-rose-600 text-white font-bold"
              >
                Confirm Reject
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

