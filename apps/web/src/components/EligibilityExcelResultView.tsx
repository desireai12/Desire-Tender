'use client';

import React, { useMemo, useState } from 'react';
import {
  FileSpreadsheet,
  Printer,
  ChevronDown,
  ChevronRight,
  Search,
  Loader2,
  AlertTriangle,
  Building2,
  Table as TableIcon,
} from 'lucide-react';
import {
  buildEligibilityExcelViewModel,
  classifyDocumentRetrievalStatus,
  EXCEL_CRITERIA_COLUMNS,
  type EligibilityExcelViewModel,
  type ExcelCriterionRow,
  type ExcelCriterionStatus,
} from '@/lib/new-eligibility/eligibilityExcelModel';

export interface EligibilityExcelResultViewProps {
  report: any;
  perspective: any;
  onDownloadExcel: () => Promise<void> | void;
  onDownloadPdf: () => void;
  isExportingExcel?: boolean;
  excelExportError?: string | null;
}

type SheetKey = 'eligibility_result' | 'company_data';
type StatusFilter = 'ALL' | ExcelCriterionStatus;

function formatNum(val: number | string | null): string {
  if (val === null || val === undefined || val === '') return '—';
  if (typeof val === 'number' && Number.isFinite(val)) {
    return val.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  return String(val);
}

function getStatusCellClasses(status?: string): string {
  const s = (status || '').trim().toUpperCase();
  if (s === 'PASS' || s === 'ELIGIBLE' || s === 'Y') {
    return 'bg-[#C6EFCE] text-[#006100] dark:bg-emerald-950/90 dark:text-emerald-200 font-bold';
  }
  if (s === 'FAIL' || s === 'NOT ELIGIBLE' || s === 'N') {
    return 'bg-[#FFC7CE] text-[#9C0006] dark:bg-rose-950/90 dark:text-rose-200 font-bold';
  }
  if (s === 'CANNOT CHECK' || s === 'CANNOT DETERMINE' || s === 'INCOMPLETE' || s === 'CHECK') {
    return 'bg-[#FFEB9C] text-[#9C6500] dark:bg-amber-950/90 dark:text-amber-200 font-bold';
  }
  return 'bg-slate-200/80 text-slate-800 dark:bg-slate-800 dark:text-slate-200 font-semibold';
}

export function resolvePerspectiveScopeKey(perspective: any, report: any): string {
  return String(
    perspective?.activePerspectiveKey ||
      perspective?.perspectiveLabel ||
      report?.evaluated_entities?.leadCompanyId ||
      'default'
  );
}

export const EligibilityExcelResultView: React.FC<EligibilityExcelResultViewProps> = ({
  report,
  perspective,
  onDownloadExcel,
  onDownloadPdf,
  isExportingExcel = false,
  excelExportError = null,
}) => {
  const [activeSheet, setActiveSheet] = useState<SheetKey>('eligibility_result');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [expandedRows, setExpandedRows] = useState<Record<string, boolean>>({});

  const perspectiveScopeKey = resolvePerspectiveScopeKey(perspective, report);
  const toggleRowDrawer = (rowKey: string) => {
    setExpandedRows((prev) => ({ ...prev, [rowKey]: !prev[rowKey] }));
  };

  const viewModel: EligibilityExcelViewModel = useMemo(
    () => buildEligibilityExcelViewModel(report, perspective),
    [report, perspective]
  );

  const toggleSection = (key: string) => {
    setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const setAllCollapsed = (isCollapsed: boolean) => {
    const keys = [
      'sec-1',
      'sec-2',
      'sec-3',
      'sec-4',
      'sec-5',
      'sec-6',
      'sec-7',
      'sec-8',
      'sec-9',
      'sec-10',
    ];
    const next: Record<string, boolean> = {};
    keys.forEach((k) => {
      next[k] = isCollapsed;
    });
    setCollapsed(next);
  };

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filterRow = (row: ExcelCriterionRow): boolean => {
    if (statusFilter !== 'ALL' && row.status !== statusFilter) return false;
    if (!normalizedQuery) return true;
    const hay = `${row.id} ${row.criterion} ${row.clausePage} ${row.tenderRequirement} ${row.howItWasWorkedOut} ${row.notesAndCaveats}`.toLowerCase();
    return hay.includes(normalizedQuery);
  };

  const scrollToSection = (sectionId: string) => {
    setCollapsed((prev) => ({ ...prev, [sectionId]: false }));
    const el = document.getElementById(`excel-${sectionId}`);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1426] shadow-sm overflow-hidden">
      {/* ─── WORKBOOK TOP BANNER (NAVY #1F3864 MATCHING EXCEL REFERENCE) ─── */}
      <div className="bg-[#1F3864] text-white px-5 py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-wider px-2 py-0.5 rounded bg-white/15 text-blue-100">
              <TableIcon className="w-3.5 h-3.5" />
              Eligibility Workbook View
            </span>
            <span className={`px-2.5 py-0.5 rounded text-[11px] font-mono ${getStatusCellClasses(viewModel.header.overallVerdict)}`}>
              {viewModel.header.overallVerdict}
            </span>
            <span className="px-2 py-0.5 rounded text-[11px] font-mono bg-white/15 text-white">
              Corp. Qual: {viewModel.header.corporateQualification}
            </span>
            <span className="px-2 py-0.5 rounded text-[11px] font-mono bg-white/15 text-white">
              Proposal: {viewModel.header.proposalReadiness}
            </span>
          </div>
          <h2 className="text-base sm:text-lg font-bold tracking-tight break-words">
            {viewModel.header.title}
          </h2>
          <p className="text-xs text-blue-100/90 font-mono break-words">
            {viewModel.header.subtitle}
          </p>
        </div>

        {/* Distinct Download Excel (.xlsx) & Download PDF Actions */}
        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onDownloadExcel}
            disabled={isExportingExcel}
            data-testid="download-excel-btn"
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-bold bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white shadow-sm transition-colors cursor-pointer"
          >
            {isExportingExcel ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <FileSpreadsheet className="w-4 h-4" />
            )}
            <span>{isExportingExcel ? 'Generating Excel...' : 'Download Excel (.xlsx)'}</span>
          </button>

          <button
            type="button"
            onClick={onDownloadPdf}
            data-testid="download-pdf-btn"
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-bold bg-white/15 hover:bg-white/25 text-white border border-white/30 transition-colors cursor-pointer"
          >
            <Printer className="w-4 h-4" />
            <span>Download PDF</span>
          </button>
        </div>
      </div>

      {/* Notice Strip + Export Error */}
      <div className="bg-[#D9E1F2] dark:bg-slate-800/90 border-b border-slate-300 dark:border-slate-700 px-5 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[11px] text-[#1F3864] dark:text-slate-200">
        <span className="italic">{viewModel.header.notice}</span>
        <div className="flex items-center gap-2 font-mono shrink-0">
          <span className="px-2 py-0.5 rounded bg-[#C6EFCE] text-[#006100] font-bold">
            PASS: {viewModel.criteriaCounts.pass}
          </span>
          <span className="px-2 py-0.5 rounded bg-[#FFC7CE] text-[#9C0006] font-bold">
            FAIL: {viewModel.criteriaCounts.fail}
          </span>
          <span className="px-2 py-0.5 rounded bg-[#FFEB9C] text-[#9C6500] font-bold">
            CHECK: {viewModel.criteriaCounts.cannotCheck}
          </span>
          {viewModel.criteriaCounts.info > 0 && (
            <span className="px-2 py-0.5 rounded bg-slate-200 text-slate-800 font-bold">
              INFO: {viewModel.criteriaCounts.info}
            </span>
          )}
          <span className="px-2 py-0.5 rounded bg-white/80 dark:bg-slate-900 text-slate-800 dark:text-slate-100 font-bold border border-slate-300 dark:border-slate-600">
            TOTAL: {viewModel.criteriaCounts.total}
          </span>
        </div>
      </div>

      {excelExportError && (
        <div className="px-5 py-2.5 bg-rose-50 dark:bg-rose-950/60 border-b border-rose-200 dark:border-rose-800 text-xs text-rose-800 dark:text-rose-200 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{excelExportError}</span>
        </div>
      )}

      {/* ─── WORKBOOK SHEET TABS ─── */}
      <div className="bg-slate-100 dark:bg-[#0e1930] border-b border-slate-300 dark:border-slate-700 px-4 pt-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setActiveSheet('eligibility_result')}
            className={`px-4 py-2 text-xs font-bold rounded-t-lg border-t border-x transition-colors cursor-pointer ${
              activeSheet === 'eligibility_result'
                ? 'bg-white dark:bg-[#0b1426] text-[#1F3864] dark:text-white border-slate-300 dark:border-slate-700 -mb-px'
                : 'bg-slate-200/70 dark:bg-slate-800/60 text-slate-600 dark:text-slate-400 border-transparent hover:bg-slate-200'
            }`}
          >
            Sheet 1: Eligibility Result
          </button>
          <button
            type="button"
            onClick={() => setActiveSheet('company_data')}
            className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold rounded-t-lg border-t border-x transition-colors cursor-pointer ${
              activeSheet === 'company_data'
                ? 'bg-white dark:bg-[#0b1426] text-[#1F3864] dark:text-white border-slate-300 dark:border-slate-700 -mb-px'
                : 'bg-slate-200/70 dark:bg-slate-800/60 text-slate-600 dark:text-slate-400 border-transparent hover:bg-slate-200'
            }`}
          >
            <Building2 className="w-3.5 h-3.5" />
            <span>Sheet 2: Company Data Used</span>
          </button>
        </div>

        {activeSheet === 'eligibility_result' && (
          <div className="flex items-center gap-2 pb-1.5">
            <button
              type="button"
              onClick={() => setAllCollapsed(false)}
              className="text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:text-[#1F3864] dark:hover:text-white px-2 py-1 rounded hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer"
            >
              Expand All
            </button>
            <button
              type="button"
              onClick={() => setAllCollapsed(true)}
              className="text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:text-[#1F3864] dark:hover:text-white px-2 py-1 rounded hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer"
            >
              Collapse All
            </button>
          </div>
        )}
      </div>

      {/* ═══════════════════════════════════════════════════════════════════════ */}
      {/* SHEET 1: ELIGIBILITY RESULT (SECTIONS 1–10)                            */}
      {/* ═══════════════════════════════════════════════════════════════════════ */}
      {activeSheet === 'eligibility_result' && (
        <div className="p-4 space-y-5">
          {/* Quick Section Jump Bar + Status Filter + Search */}
          <div className="flex flex-col gap-3 p-3 rounded-lg bg-slate-50 dark:bg-[#101c34] border border-slate-200 dark:border-slate-700">
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className="font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider mr-1">
                Sections:
              </span>
              {[
                { id: 'sec-1', label: '1. Overview' },
                { id: 'sec-2', label: '2. Result' },
                { id: 'sec-3', label: `3. Financial (${viewModel.sections[0].counts.total})` },
                { id: 'sec-4', label: `4. Technical (${viewModel.sections[1].counts.total})` },
                { id: 'sec-5', label: `5. General & Personnel (${viewModel.sections[2].counts.total})` },
                { id: 'sec-6', label: `6. Docs & Declarations (${viewModel.sections[3].counts.total})` },
                { id: 'sec-7', label: '7. Joint Venture' },
                { id: 'sec-8', label: `8. Checklist (${viewModel.documentsChecklist.length})` },
                { id: 'sec-9', label: `9. Audit (${viewModel.unclearAndAudit.length})` },
                { id: 'sec-10', label: '10. Run Info' },
              ].map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => scrollToSection(s.id)}
                  className="px-2 py-1 rounded bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 hover:bg-[#D9E1F2] dark:hover:bg-slate-700 font-medium transition-colors cursor-pointer"
                >
                  {s.label}
                </button>
              ))}
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-2 border-t border-slate-200 dark:border-slate-700">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider mr-1">
                  Filter Criteria:
                </span>
                {(['ALL', 'PASS', 'FAIL', 'CANNOT CHECK', 'INFO'] as StatusFilter[]).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setStatusFilter(st)}
                    className={`px-2.5 py-1 rounded text-[11px] font-bold border transition-colors cursor-pointer ${
                      statusFilter === st
                        ? 'bg-[#1F3864] text-white border-[#1F3864]'
                        : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    {st === 'ALL' ? `All (${viewModel.criteriaCounts.total})` : st}
                  </button>
                ))}
              </div>

              <div className="relative w-full sm:w-64">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search ID, clause, requirement..."
                  className="w-full pl-8 pr-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-[#1F3864]"
                />
              </div>
            </div>
          </div>

          {/* ─── SECTION 1: TENDER OVERVIEW ─── */}
          <section id="excel-sec-1" className="border border-slate-300 dark:border-slate-700 rounded-lg overflow-hidden">
            <button
              type="button"
              onClick={() => toggleSection('sec-1')}
              className="w-full flex items-center justify-between px-4 py-2.5 bg-[#D9E1F2] dark:bg-slate-800 text-[#1F3864] dark:text-slate-100 font-bold text-xs tracking-wide cursor-pointer"
            >
              <span className="flex items-center gap-2">
                {collapsed['sec-1'] ? <ChevronRight className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                1. Tender overview
              </span>
              <span className="text-[11px] font-mono opacity-80">{viewModel.tenderOverview.length} fields</span>
            </button>
            {!collapsed['sec-1'] && (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-xs">
                  <tbody>
                    {viewModel.tenderOverview.map((kv, idx) => (
                      <tr key={idx} className="border-t border-slate-200 dark:border-slate-700">
                        <td className="w-56 sm:w-64 px-3 py-2 font-semibold bg-slate-50 dark:bg-slate-900/60 text-slate-800 dark:text-slate-200 border-r border-slate-200 dark:border-slate-700 align-top">
                          {kv.label}
                        </td>
                        <td className="px-3 py-2 text-slate-900 dark:text-slate-100 whitespace-normal break-words align-top">
                          {kv.value}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* ─── SECTION 2: RESULT SUMMARY ─── */}
          <section id="excel-sec-2" className="border border-slate-300 dark:border-slate-700 rounded-lg overflow-hidden">
            <button
              type="button"
              onClick={() => toggleSection('sec-2')}
              className="w-full flex items-center justify-between px-4 py-2.5 bg-[#D9E1F2] dark:bg-slate-800 text-[#1F3864] dark:text-slate-100 font-bold text-xs tracking-wide cursor-pointer"
            >
              <span className="flex items-center gap-2">
                {collapsed['sec-2'] ? <ChevronRight className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                2. Result (Overall Result & Criteria Count)
              </span>
              <span className="text-[11px] font-mono opacity-80">{viewModel.header.overallVerdict}</span>
            </button>
            {!collapsed['sec-2'] && (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-xs">
                  <tbody>
                    {viewModel.resultSummary.map((kv, idx) => (
                      <tr key={idx} className="border-t border-slate-200 dark:border-slate-700">
                        <td className="w-56 sm:w-64 px-3 py-2 font-semibold bg-slate-50 dark:bg-slate-900/60 text-slate-800 dark:text-slate-200 border-r border-slate-200 dark:border-slate-700 align-top">
                          {kv.label}
                        </td>
                        <td
                          className={`px-3 py-2 whitespace-normal break-words align-top ${
                            kv.highlightStatus
                              ? getStatusCellClasses(kv.highlightStatus)
                              : 'text-slate-900 dark:text-slate-100'
                          }`}
                        >
                          {kv.value}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* ─── SECTIONS 3–6: 11-COLUMN CRITERIA SPREADSHEET TABLES ─── */}
          {viewModel.sections.map((section) => {
            const secKey = `sec-${section.sectionNumber}`;
            const visibleRows = section.rows.filter(filterRow);
            return (
              <section
                key={section.id}
                id={`excel-${secKey}`}
                className="border border-slate-300 dark:border-slate-700 rounded-lg overflow-hidden"
              >
                <button
                  type="button"
                  onClick={() => toggleSection(secKey)}
                  className="w-full flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 bg-[#D9E1F2] dark:bg-slate-800 text-[#1F3864] dark:text-slate-100 font-bold text-xs tracking-wide cursor-pointer"
                >
                  <span className="flex items-center gap-2">
                    {collapsed[secKey] ? <ChevronRight className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                    <span>{section.title}</span>
                  </span>
                  <span className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono">
                    <span className="px-1.5 py-0.5 rounded bg-white/80 dark:bg-slate-900 text-slate-800 dark:text-slate-200">
                      {visibleRows.length === section.rows.length
                        ? `${section.counts.total} rows`
                        : `${visibleRows.length} / ${section.counts.total} shown`}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-[#C6EFCE] text-[#006100]">
                      {section.counts.pass} PASS
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-[#FFC7CE] text-[#9C0006]">
                      {section.counts.fail} FAIL
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-[#FFEB9C] text-[#9C6500]">
                      {section.counts.cannotCheck} CHECK
                    </span>
                  </span>
                </button>

                {!collapsed[secKey] && (
                  <div className="overflow-x-auto max-h-[680px] overflow-y-auto">
                    <table className="w-full min-w-[1280px] border-collapse text-xs">
                      <thead className="sticky top-0 z-10">
                        <tr className="bg-[#1F3864] text-white">
                          {EXCEL_CRITERIA_COLUMNS.map((col, idx) => (
                            <th
                              key={col}
                              className={`px-2.5 py-2.5 font-bold border border-slate-500/40 whitespace-nowrap ${
                                idx >= 4 && idx <= 8 ? 'text-center' : 'text-left'
                              }`}
                            >
                              {col}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {visibleRows.length === 0 ? (
                          <tr>
                            <td
                              colSpan={11}
                              className="px-4 py-4 text-center italic text-slate-500 dark:text-slate-400 border-t border-slate-200 dark:border-slate-700"
                            >
                              {section.rows.length === 0
                                ? 'No criteria extracted in this category for this tender.'
                                : 'No rows match the active filter/search in this section.'}
                            </td>
                          </tr>
                        ) : (
                          visibleRows.map((row, idx) => {
                            const rowKey = `${perspectiveScopeKey}::${section.id}::${row.id}::${idx}`;
                            const isExpanded = Boolean(expandedRows[rowKey]);
                            const refs = row.companyEvidenceRefs || [];
                            const ledger = row.retrievalLedger || null;
                            const sf = row.shortfall || null;
                            return (
                              <React.Fragment key={rowKey}>
                                <tr
                                  className={`border-t border-slate-300 dark:border-slate-700 ${
                                    idx % 2 === 1
                                      ? 'bg-slate-50/90 dark:bg-slate-900/40'
                                      : 'bg-white dark:bg-[#0b1426]'
                                  } hover:bg-blue-50/50 dark:hover:bg-slate-800/50`}
                                >
                                  {/* 1. ID + Expandable Evidence & Audit Drawer Toggle */}
                                  <td className="px-2.5 py-2 border-r border-slate-200 dark:border-slate-700 font-mono font-bold text-[#1F3864] dark:text-blue-300 text-center align-top whitespace-nowrap w-24">
                                    <button
                                      type="button"
                                      onClick={() => toggleRowDrawer(rowKey)}
                                      aria-expanded={isExpanded}
                                      aria-label={`Toggle evidence details for ${row.id}`}
                                      className="inline-flex items-center gap-1 hover:underline cursor-pointer"
                                    >
                                      {isExpanded ? (
                                        <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                                      ) : (
                                        <ChevronRight className="w-3.5 h-3.5 shrink-0" />
                                      )}
                                      <span>{row.id}</span>
                                    </button>
                                  </td>
                                  {/* 2. Criterion */}
                                  <td className="px-2.5 py-2 border-r border-slate-200 dark:border-slate-700 font-semibold text-slate-900 dark:text-white align-top whitespace-normal break-words min-w-[180px] max-w-[240px]">
                                    {row.criterion}
                                  </td>
                                  {/* 3. Clause / Page */}
                                  <td className="px-2.5 py-2 border-r border-slate-200 dark:border-slate-700 font-mono text-[11px] text-slate-700 dark:text-slate-300 align-top whitespace-normal break-words min-w-[120px] max-w-[170px]">
                                    {row.clausePage}
                                  </td>
                                  {/* 4. What the Tender Requires */}
                                  <td className="px-2.5 py-2 border-r border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-200 align-top whitespace-normal break-words min-w-[260px] max-w-[360px] leading-relaxed">
                                    {row.tenderRequirement}
                                  </td>
                                  {/* 5. Required */}
                                  <td className="px-2.5 py-2 border-r border-slate-200 dark:border-slate-700 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100 align-top whitespace-normal break-words min-w-[100px] max-w-[150px]">
                                    {formatNum(row.requiredValue)}
                                  </td>
                                  {/* 6. Company Has */}
                                  <td className="px-2.5 py-2 border-r border-slate-200 dark:border-slate-700 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100 align-top whitespace-normal break-words min-w-[100px] max-w-[150px]">
                                    {formatNum(row.companyHasValue)}
                                  </td>
                                  {/* 7. Unit */}
                                  <td className="px-2.5 py-2 border-r border-slate-200 dark:border-slate-700 text-center font-mono text-[11px] text-slate-600 dark:text-slate-300 align-top whitespace-nowrap w-20">
                                    {row.unit || '—'}
                                  </td>
                                  {/* 8. Margin */}
                                  <td
                                    className={`px-2.5 py-2 border-r border-slate-200 dark:border-slate-700 text-right font-mono tabular-nums font-bold align-top whitespace-nowrap w-24 ${
                                      sf && sf.isCalculable === false
                                        ? 'text-amber-700 dark:text-amber-300 text-[11px] font-normal'
                                        : row.margin === null
                                          ? 'text-slate-400'
                                          : row.margin >= 0
                                            ? 'text-[#006100] dark:text-emerald-400'
                                            : 'text-[#9C0006] dark:text-rose-400'
                                    }`}
                                    title={sf && sf.isCalculable === false ? sf.nonCalculableReason || 'Not calculable' : undefined}
                                  >
                                    {sf && sf.isCalculable === false
                                      ? 'Not calculable'
                                      : row.margin !== null
                                        ? `${row.margin > 0 ? '+' : ''}${formatNum(row.margin)}`
                                        : '—'}
                                  </td>
                                  {/* 9. Status */}
                                  <td
                                    className={`px-2.5 py-2 border-r border-slate-200 dark:border-slate-700 text-center align-top whitespace-nowrap w-28 ${getStatusCellClasses(
                                      row.status
                                    )}`}
                                  >
                                    <div>{row.status}</div>
                                    {row.status === 'CANNOT CHECK' && row.cannotCheckReasonCode && (
                                      <div className="mt-1 text-[10px] font-mono font-normal opacity-90 whitespace-normal">
                                        {row.cannotCheckReasonCode}
                                      </div>
                                    )}
                                  </td>
                                  {/* 10. How It Was Worked Out */}
                                  <td className="px-2.5 py-2 border-r border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 align-top whitespace-normal break-words min-w-[240px] max-w-[340px] leading-relaxed">
                                    {row.howItWasWorkedOut}
                                  </td>
                                  {/* 11. Notes & Caveats */}
                                  <td className="px-2.5 py-2 text-slate-600 dark:text-slate-400 align-top whitespace-normal break-words min-w-[220px] max-w-[320px] leading-relaxed">
                                    {row.notesAndCaveats || '—'}
                                  </td>
                                </tr>
                                {isExpanded && (
                                  <tr className="bg-slate-50 dark:bg-slate-900/70 border-t border-slate-200 dark:border-slate-700">
                                    <td colSpan={11} className="px-4 py-3">
                                      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 text-xs">
                                        {/* A. CANNOT_CHECK Explanation Panel */}
                                        {row.status === 'CANNOT CHECK' && (
                                          <div className="p-3 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50/70 dark:bg-amber-950/30 space-y-1.5">
                                            <div className="flex flex-wrap items-center gap-2">
                                              <span className="font-bold text-amber-900 dark:text-amber-200">
                                                CANNOT CHECK Reason
                                              </span>
                                              {row.cannotCheckReasonCode && (
                                                <span className="px-2 py-0.5 rounded bg-amber-200 dark:bg-amber-900 text-amber-950 dark:text-amber-100 font-mono text-[11px] font-bold">
                                                  {row.cannotCheckReasonCode}
                                                </span>
                                              )}
                                            </div>
                                            <p className="text-slate-800 dark:text-slate-200 leading-relaxed whitespace-normal break-words">
                                              {row.howItWasWorkedOut}
                                            </p>
                                          </div>
                                        )}

                                        {/* B. Verified Shortfall / Excess Panel */}
                                        {sf && (
                                          <div className="p-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1426] space-y-1.5">
                                            <div className="font-bold text-[#1F3864] dark:text-blue-200">
                                              {sf.isCalculable
                                                ? 'Verified Numerical Comparison'
                                                : 'Shortfall: Not calculable'}
                                            </div>
                                            {sf.isCalculable ? (
                                              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 font-mono text-[11px]">
                                                <div>
                                                  <span className="text-slate-500">Required:</span>{' '}
                                                  <span className="font-bold">{formatNum(sf.requiredValue)} {sf.unit || ''}</span>
                                                </div>
                                                <div>
                                                  <span className="text-slate-500">Verified:</span>{' '}
                                                  <span className="font-bold">{formatNum(sf.verifiedValue)} {sf.unit || ''}</span>
                                                </div>
                                                <div>
                                                  <span className="text-slate-500">
                                                    {(sf.shortfallAmount ?? 0) > 0 ? 'Shortfall:' : 'Excess:'}
                                                  </span>{' '}
                                                  <span
                                                    className={`font-bold ${
                                                      (sf.shortfallAmount ?? 0) > 0
                                                        ? 'text-[#9C0006] dark:text-rose-400'
                                                        : 'text-[#006100] dark:text-emerald-400'
                                                    }`}
                                                  >
                                                    {(sf.shortfallAmount ?? 0) > 0
                                                      ? `${formatNum(sf.shortfallAmount)} ${sf.unit || ''}`
                                                      : `+${formatNum(sf.excessAmount)} ${sf.unit || ''}`}
                                                  </span>
                                                </div>
                                                {sf.applicableFinancialYear && (
                                                  <div className="col-span-2 sm:col-span-3 text-slate-600 dark:text-slate-300">
                                                    FY: {sf.applicableFinancialYear}
                                                  </div>
                                                )}
                                                {sf.sourceProvenance && sf.sourceProvenance.length > 0 && (
                                                  <div className="col-span-2 sm:col-span-3 text-slate-600 dark:text-slate-300 whitespace-normal break-words">
                                                    Source: {sf.sourceProvenance.join('; ')}
                                                  </div>
                                                )}
                                              </div>
                                            ) : (
                                              <p className="text-slate-700 dark:text-slate-300 whitespace-normal break-words">
                                                {sf.nonCalculableReason || 'Qualifying verified value is unavailable.'}
                                              </p>
                                            )}
                                          </div>
                                        )}

                                        {/* C. Evidence & Provenance References */}
                                        <div className="p-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1426] space-y-1.5">
                                          <div className="font-bold text-[#1F3864] dark:text-blue-200">
                                            Evidence &amp; Provenance ({refs.length})
                                          </div>
                                          {refs.length === 0 ? (
                                            <p className="text-slate-500 italic">
                                              No verified company evidence records cited for this criterion.
                                            </p>
                                          ) : (
                                            <ul className="space-y-1">
                                              {refs.map((r, rIdx) => (
                                                <li
                                                  key={`${r.recordId}-${rIdx}`}
                                                  className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-700 dark:text-slate-300 border-b border-slate-100 dark:border-slate-800 pb-1 last:border-b-0"
                                                >
                                                  <span className="font-semibold text-slate-900 dark:text-white">
                                                    {r.label}
                                                  </span>
                                                  <span className="font-mono text-slate-500">
                                                    [{r.sourceDocument} · {r.sourcePageOrRef}]
                                                  </span>
                                                  {r.valueUsed !== null && r.valueUsed !== undefined && (
                                                    <span className="font-mono font-semibold">
                                                      Value: {String(r.valueUsed)}
                                                    </span>
                                                  )}
                                                  <span
                                                    className={`px-1.5 py-0.2 rounded font-mono text-[10px] ${
                                                      r.isExpired || r.verificationStatus === 'EXPIRED'
                                                        ? 'bg-rose-100 text-rose-800'
                                                        : r.verificationStatus === 'VERIFIED'
                                                          ? 'bg-emerald-100 text-emerald-800'
                                                          : 'bg-amber-100 text-amber-800'
                                                    }`}
                                                  >
                                                    {r.isExpired ? 'EXPIRED' : r.verificationStatus}
                                                  </span>
                                                  {r.validUpto && (
                                                    <span className="font-mono text-[10px] text-slate-500">
                                                      Valid up to: {r.validUpto}
                                                    </span>
                                                  )}
                                                </li>
                                              ))}
                                            </ul>
                                          )}
                                        </div>

                                        {/* D. Retrieval Completeness Ledger */}
                                        {ledger && (() => {
                                          const docSummary = classifyDocumentRetrievalStatus(ledger);
                                          return (
                                            <div className="p-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1426] space-y-1.5">
                                              <div className="font-bold text-[#1F3864] dark:text-blue-200">
                                                Retrieval Completeness Ledger ({ledger.companyId})
                                              </div>
                                              <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 font-mono text-[11px] text-slate-700 dark:text-slate-300">
                                                <div>Structured found: <strong>{ledger.relevantRecordsFound}</strong></div>
                                                <div>Verified: <strong>{ledger.verifiedRecordsFound}</strong></div>
                                                <div>Unverified: <strong>{ledger.unverifiedRecordsFound}</strong></div>
                                                <div>Conflicts: <strong>{ledger.conflictingRecordsFound}</strong></div>
                                                <div>Docs inventoried: <strong>{ledger.relevantDocumentsInventoried}</strong></div>
                                                <div>Docs inspected: <strong>{ledger.documentsActuallyInspected}</strong></div>
                                                <div>Not indexed: <strong>{ledger.documentsNotIndexed}</strong></div>
                                                <div>Extraction fails: <strong>{ledger.extractionFailures}</strong></div>
                                              </div>
                                              <p
                                                className={`text-[11px] px-2 py-1 rounded ${
                                                  docSummary.isWarning
                                                    ? 'text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40'
                                                    : 'text-emerald-800 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40'
                                                }`}
                                              >
                                                {docSummary.message}
                                              </p>
                                              {ledger.limitations && ledger.limitations.length > 0 && (
                                                <ul className="list-disc pl-4 text-[11px] text-slate-600 dark:text-slate-400 space-y-0.5">
                                                  {ledger.limitations.map((lim, lIdx) => (
                                                    <li key={lIdx}>{lim}</li>
                                                  ))}
                                                </ul>
                                              )}
                                            </div>
                                          );
                                        })()}
                                      </div>
                                    </td>
                                  </tr>
                                )}
                              </React.Fragment>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            );
          })}

          {/* ─── SECTION 7: JOINT VENTURE RULES & PARTNER GAPS ─── */}
          <section id="excel-sec-7" className="border border-slate-300 dark:border-slate-700 rounded-lg overflow-hidden">
            <button
              type="button"
              onClick={() => toggleSection('sec-7')}
              className="w-full flex items-center justify-between px-4 py-2.5 bg-[#D9E1F2] dark:bg-slate-800 text-[#1F3864] dark:text-slate-100 font-bold text-xs tracking-wide cursor-pointer"
            >
              <span className="flex items-center gap-2">
                {collapsed['sec-7'] ? <ChevronRight className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                7. Joint venture (Rules & Gaps a Partner Must Cover)
              </span>
              <span className="text-[11px] font-mono opacity-80">
                Policy: {viewModel.jointVenture.policyStatus} · {viewModel.jointVenture.partnerGaps.length} gap(s)
              </span>
            </button>
            {!collapsed['sec-7'] && (
              <div className="divide-y divide-slate-200 dark:divide-slate-700">
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-xs">
                    <thead>
                      <tr className="bg-[#1F3864] text-white">
                        <th className="px-3 py-2 text-left border-r border-slate-500/40">JV Rule</th>
                        <th className="px-3 py-2 text-left border-r border-slate-500/40">Tender Requirement</th>
                        <th className="px-3 py-2 text-left border-r border-slate-500/40">Actual / Company Position</th>
                        <th className="px-3 py-2 text-center w-28">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {viewModel.jointVenture.rules.map((r, idx) => (
                        <tr key={idx} className="border-t border-slate-200 dark:border-slate-700">
                          <td className="px-3 py-2 font-semibold border-r border-slate-200 dark:border-slate-700 align-top">
                            {r.rule}
                          </td>
                          <td className="px-3 py-2 border-r border-slate-200 dark:border-slate-700 align-top whitespace-normal break-words">
                            {r.requirement}
                          </td>
                          <td className="px-3 py-2 border-r border-slate-200 dark:border-slate-700 align-top whitespace-normal break-words">
                            {r.actual}
                          </td>
                          <td className={`px-3 py-2 text-center align-top ${getStatusCellClasses(r.status)}`}>
                            {r.status}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div>
                  <div className="px-3 py-2 bg-slate-100 dark:bg-slate-900/70 text-[11px] font-bold text-[#1F3864] dark:text-slate-200 uppercase tracking-wider">
                    Gaps a JV Partner Must Cover ({viewModel.jointVenture.partnerGaps.length})
                  </div>
                  {viewModel.jointVenture.partnerGaps.length === 0 ? (
                    <p className="px-3 py-3 text-xs italic text-slate-500 dark:text-slate-400">
                      No failed criteria requiring JV partner coverage.
                    </p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full border-collapse text-xs">
                        <thead>
                          <tr className="bg-[#1F3864] text-white">
                            <th className="px-3 py-2 text-left border-r border-slate-500/40 w-24">ID</th>
                            <th className="px-3 py-2 text-left border-r border-slate-500/40">Criterion</th>
                            <th className="px-3 py-2 text-left border-r border-slate-500/40">Clause / Page</th>
                            <th className="px-3 py-2 text-left border-r border-slate-500/40">Required</th>
                            <th className="px-3 py-2 text-left border-r border-slate-500/40">Company Has</th>
                            <th className="px-3 py-2 text-left">Gap / Notes</th>
                          </tr>
                        </thead>
                        <tbody>
                          {viewModel.jointVenture.partnerGaps.map((g, idx) => (
                            <tr key={idx} className="border-t border-slate-200 dark:border-slate-700">
                              <td className="px-3 py-2 font-mono font-bold text-[#1F3864] dark:text-blue-300 border-r border-slate-200 dark:border-slate-700 align-top">
                                {g.id}
                              </td>
                              <td className="px-3 py-2 font-semibold border-r border-slate-200 dark:border-slate-700 align-top">
                                {g.criterion}
                              </td>
                              <td className="px-3 py-2 font-mono text-[11px] border-r border-slate-200 dark:border-slate-700 align-top">
                                {g.clausePage}
                              </td>
                              <td className="px-3 py-2 border-r border-slate-200 dark:border-slate-700 align-top">
                                {g.required}
                              </td>
                              <td className="px-3 py-2 border-r border-slate-200 dark:border-slate-700 align-top">
                                {g.companyHas}
                              </td>
                              <td className="px-3 py-2 align-top whitespace-normal break-words">
                                <span className="font-semibold text-[#9C0006] dark:text-rose-300">{g.gapSummary}</span>
                                {g.notes && g.notes !== g.gapSummary ? ` — ${g.notes}` : ''}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            )}
          </section>

          {/* ─── SECTION 8: DOCUMENTS REQUIRED CHECKLIST ─── */}
          <section id="excel-sec-8" className="border border-slate-300 dark:border-slate-700 rounded-lg overflow-hidden">
            <button
              type="button"
              onClick={() => toggleSection('sec-8')}
              className="w-full flex items-center justify-between px-4 py-2.5 bg-[#D9E1F2] dark:bg-slate-800 text-[#1F3864] dark:text-slate-100 font-bold text-xs tracking-wide cursor-pointer"
            >
              <span className="flex items-center gap-2">
                {collapsed['sec-8'] ? <ChevronRight className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                8. Documents required by the tender
              </span>
              <span className="text-[11px] font-mono opacity-80">{viewModel.documentsChecklist.length} item(s)</span>
            </button>
            {!collapsed['sec-8'] && (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-xs">
                  <thead>
                    <tr className="bg-[#1F3864] text-white">
                      <th className="px-3 py-2 text-center border-r border-slate-500/40 w-12">#</th>
                      <th className="px-3 py-2 text-left border-r border-slate-500/40">Document</th>
                      <th className="px-3 py-2 text-left border-r border-slate-500/40">Clause / Page</th>
                      <th className="px-3 py-2 text-left border-r border-slate-500/40">Mandatory</th>
                      <th className="px-3 py-2 text-center border-r border-slate-500/40 w-24">Ready? (Y/N)</th>
                      <th className="px-3 py-2 text-left">Remarks</th>
                    </tr>
                  </thead>
                  <tbody>
                    {viewModel.documentsChecklist.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="px-4 py-3 text-center italic text-slate-500">
                          No explicit submission documents extracted.
                        </td>
                      </tr>
                    ) : (
                      viewModel.documentsChecklist.map((d) => (
                        <tr key={d.index} className="border-t border-slate-200 dark:border-slate-700">
                          <td className="px-3 py-2 text-center font-mono border-r border-slate-200 dark:border-slate-700 align-top">
                            {d.index}
                          </td>
                          <td className="px-3 py-2 font-semibold border-r border-slate-200 dark:border-slate-700 align-top whitespace-normal break-words">
                            {d.document}
                          </td>
                          <td className="px-3 py-2 font-mono text-[11px] border-r border-slate-200 dark:border-slate-700 align-top">
                            {d.clausePage}
                          </td>
                          <td className="px-3 py-2 border-r border-slate-200 dark:border-slate-700 align-top">
                            {d.mandatory}
                          </td>
                          <td className={`px-3 py-2 text-center border-r border-slate-200 dark:border-slate-700 align-top ${getStatusCellClasses(d.ready)}`}>
                            {d.ready}
                          </td>
                          <td className="px-3 py-2 align-top whitespace-normal break-words text-slate-700 dark:text-slate-300">
                            {d.remarks}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* ─── SECTION 9: UNCLEAR CLAUSES & AUDIT ─── */}
          <section id="excel-sec-9" className="border border-slate-300 dark:border-slate-700 rounded-lg overflow-hidden">
            <button
              type="button"
              onClick={() => toggleSection('sec-9')}
              className="w-full flex items-center justify-between px-4 py-2.5 bg-[#D9E1F2] dark:bg-slate-800 text-[#1F3864] dark:text-slate-100 font-bold text-xs tracking-wide cursor-pointer"
            >
              <span className="flex items-center gap-2">
                {collapsed['sec-9'] ? <ChevronRight className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                9. Unclear clauses & audit
              </span>
              <span className="text-[11px] font-mono opacity-80">{viewModel.unclearAndAudit.length} note(s)</span>
            </button>
            {!collapsed['sec-9'] && (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-xs">
                  <tbody>
                    {viewModel.unclearAndAudit.map((note, idx) => (
                      <tr key={idx} className="border-t border-slate-200 dark:border-slate-700">
                        <td
                          className={`w-36 px-3 py-2 text-center font-mono text-[11px] border-r border-slate-200 dark:border-slate-700 align-top ${getStatusCellClasses(
                            note.tag === 'CONFLICT' ? 'FAIL' : note.tag === 'COMPLETENESS' ? 'CANNOT CHECK' : 'INFO'
                          )}`}
                        >
                          {note.tag}
                        </td>
                        <td className="px-3 py-2 text-slate-800 dark:text-slate-200 whitespace-normal break-words align-top">
                          {note.detail}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* ─── SECTION 10: RUN INFORMATION ─── */}
          <section id="excel-sec-10" className="border border-slate-300 dark:border-slate-700 rounded-lg overflow-hidden">
            <button
              type="button"
              onClick={() => toggleSection('sec-10')}
              className="w-full flex items-center justify-between px-4 py-2.5 bg-[#D9E1F2] dark:bg-slate-800 text-[#1F3864] dark:text-slate-100 font-bold text-xs tracking-wide cursor-pointer"
            >
              <span className="flex items-center gap-2">
                {collapsed['sec-10'] ? <ChevronRight className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                10. Run information
              </span>
              <span className="text-[11px] font-mono opacity-80">{viewModel.header.assessedOn}</span>
            </button>
            {!collapsed['sec-10'] && (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-xs">
                  <tbody>
                    {viewModel.runInformation.map((kv, idx) => (
                      <tr key={idx} className="border-t border-slate-200 dark:border-slate-700">
                        <td className="w-56 sm:w-64 px-3 py-2 font-semibold bg-slate-50 dark:bg-slate-900/60 text-slate-800 dark:text-slate-200 border-r border-slate-200 dark:border-slate-700 align-top">
                          {kv.label}
                        </td>
                        <td className="px-3 py-2 font-mono text-[11px] text-slate-900 dark:text-slate-100 whitespace-normal break-words align-top">
                          {kv.value}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {/* ═══════════════════════════════════════════════════════════════════════ */}
      {/* SHEET 2: COMPANY DATA USED                                             */}
      {/* ═══════════════════════════════════════════════════════════════════════ */}
      {activeSheet === 'company_data' && (
        <div className="p-4 space-y-5">
          <div className="p-3 rounded-lg bg-[#D9E1F2] dark:bg-slate-800 text-[#1F3864] dark:text-slate-100 text-xs flex flex-wrap items-center justify-between gap-2">
            <span className="font-bold">{viewModel.companyDataUsed.companyName}</span>
            <span className="font-mono text-[11px]">
              CIN: {viewModel.companyDataUsed.cin} · PAN: {viewModel.companyDataUsed.pan} · GST: {viewModel.companyDataUsed.gst}
            </span>
          </div>

          {/* Financials */}
          <div className="border border-slate-300 dark:border-slate-700 rounded-lg overflow-hidden">
            <div className="px-4 py-2 bg-[#D9E1F2] dark:bg-slate-800 text-[#1F3864] dark:text-slate-100 font-bold text-xs">
              1. Audited Year-Wise Financials (Rs Cr)
            </div>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="bg-[#1F3864] text-white">
                    <th className="px-3 py-2 text-left border-r border-slate-500/40">Financial Year</th>
                    <th className="px-3 py-2 text-right border-r border-slate-500/40">Turnover (Rs Cr)</th>
                    <th className="px-3 py-2 text-right border-r border-slate-500/40">Escalation Factor</th>
                    <th className="px-3 py-2 text-right border-r border-slate-500/40">Escalated Turnover (Rs Cr)</th>
                    <th className="px-3 py-2 text-right border-r border-slate-500/40">Net Worth (Rs Cr)</th>
                    <th className="px-3 py-2 text-left">Source / Verification</th>
                  </tr>
                </thead>
                <tbody>
                  {viewModel.companyDataUsed.financialYears.map((fy) => (
                    <tr key={fy.financialYear} className="border-t border-slate-200 dark:border-slate-700">
                      <td className="px-3 py-2 font-mono font-semibold border-r border-slate-200 dark:border-slate-700">
                        {fy.financialYear}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums border-r border-slate-200 dark:border-slate-700">
                        {formatNum(fy.turnoverCr)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums border-r border-slate-200 dark:border-slate-700">
                        {fy.escalationFactor.toFixed(2)}x
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums font-semibold border-r border-slate-200 dark:border-slate-700">
                        {formatNum(fy.escalatedTurnoverCr)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums border-r border-slate-200 dark:border-slate-700">
                        {formatNum(fy.netWorthCr)}
                      </td>
                      <td className="px-3 py-2 text-slate-700 dark:text-slate-300">{fy.source}</td>
                    </tr>
                  ))}
                  {viewModel.companyDataUsed.financialHighlights.map((hl, idx) => (
                    <tr key={idx} className="border-t border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/50">
                      <td colSpan={2} className="px-3 py-2 font-semibold border-r border-slate-200 dark:border-slate-700">
                        {hl.label}
                      </td>
                      <td colSpan={4} className="px-3 py-2 text-slate-900 dark:text-slate-100">
                        {hl.value}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Work Certificates / Project Register */}
          <div className="border border-slate-300 dark:border-slate-700 rounded-lg overflow-hidden">
            <div className="px-4 py-2 bg-[#D9E1F2] dark:bg-slate-800 text-[#1F3864] dark:text-slate-100 font-bold text-xs">
              2. Verified Work Certificates & Project Register ({viewModel.companyDataUsed.projects.length})
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[1100px] border-collapse text-xs">
                <thead>
                  <tr className="bg-[#1F3864] text-white">
                    <th className="px-2.5 py-2 text-left border-r border-slate-500/40">Project ID</th>
                    <th className="px-2.5 py-2 text-left border-r border-slate-500/40">Project Name</th>
                    <th className="px-2.5 py-2 text-left border-r border-slate-500/40">Client</th>
                    <th className="px-2.5 py-2 text-left border-r border-slate-500/40">Role / Share</th>
                    <th className="px-2.5 py-2 text-right border-r border-slate-500/40">Contract (Cr)</th>
                    <th className="px-2.5 py-2 text-right border-r border-slate-500/40">Desire (Cr)</th>
                    <th className="px-2.5 py-2 text-right border-r border-slate-500/40">Exec (Cr)</th>
                    <th className="px-2.5 py-2 text-left border-r border-slate-500/40">Completed</th>
                    <th className="px-2.5 py-2 text-left">Certificate & Source</th>
                  </tr>
                </thead>
                <tbody>
                  {viewModel.companyDataUsed.projects.map((p) => (
                    <tr key={p.projectId} className="border-t border-slate-200 dark:border-slate-700">
                      <td className="px-2.5 py-2 font-mono font-bold text-[#1F3864] dark:text-blue-300 border-r border-slate-200 dark:border-slate-700 align-top whitespace-nowrap">
                        {p.projectId}
                      </td>
                      <td className="px-2.5 py-2 font-semibold border-r border-slate-200 dark:border-slate-700 align-top whitespace-normal break-words">
                        {p.projectName}
                      </td>
                      <td className="px-2.5 py-2 border-r border-slate-200 dark:border-slate-700 align-top">
                        {p.client}
                      </td>
                      <td className="px-2.5 py-2 border-r border-slate-200 dark:border-slate-700 align-top whitespace-nowrap">
                        {p.roleAndShare}
                      </td>
                      <td className="px-2.5 py-2 text-right font-mono tabular-nums border-r border-slate-200 dark:border-slate-700 align-top">
                        {formatNum(p.contractValueCr)}
                      </td>
                      <td className="px-2.5 py-2 text-right font-mono tabular-nums font-semibold border-r border-slate-200 dark:border-slate-700 align-top">
                        {formatNum(p.desireValueCr)}
                      </td>
                      <td className="px-2.5 py-2 text-right font-mono tabular-nums border-r border-slate-200 dark:border-slate-700 align-top">
                        {formatNum(p.executionValueCr)}
                      </td>
                      <td className="px-2.5 py-2 font-mono text-[11px] border-r border-slate-200 dark:border-slate-700 align-top whitespace-nowrap">
                        {p.completionDate}
                      </td>
                      <td className="px-2.5 py-2 text-slate-600 dark:text-slate-400 align-top whitespace-normal break-words">
                        {p.certificateAndSource}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Cited Evidence */}
          {viewModel.companyDataUsed.citedEvidence.length > 0 && (
            <div className="border border-slate-300 dark:border-slate-700 rounded-lg overflow-hidden">
              <div className="px-4 py-2 bg-[#D9E1F2] dark:bg-slate-800 text-[#1F3864] dark:text-slate-100 font-bold text-xs">
                3. Company Evidence Records Cited in This Assessment ({viewModel.companyDataUsed.citedEvidence.length})
              </div>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-xs">
                  <thead>
                    <tr className="bg-[#1F3864] text-white">
                      <th className="px-3 py-2 text-left border-r border-slate-500/40">Record ID</th>
                      <th className="px-3 py-2 text-left border-r border-slate-500/40">Label</th>
                      <th className="px-3 py-2 text-left border-r border-slate-500/40">Source Document</th>
                      <th className="px-3 py-2 text-left border-r border-slate-500/40">Page / Ref</th>
                      <th className="px-3 py-2 text-left border-r border-slate-500/40">Value Used</th>
                      <th className="px-3 py-2 text-left">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {viewModel.companyDataUsed.citedEvidence.map((ev) => (
                      <tr key={ev.recordId} className="border-t border-slate-200 dark:border-slate-700">
                        <td className="px-3 py-2 font-mono font-semibold border-r border-slate-200 dark:border-slate-700">
                          {ev.recordId}
                        </td>
                        <td className="px-3 py-2 border-r border-slate-200 dark:border-slate-700">{ev.label}</td>
                        <td className="px-3 py-2 border-r border-slate-200 dark:border-slate-700">{ev.sourceDocument}</td>
                        <td className="px-3 py-2 font-mono text-[11px] border-r border-slate-200 dark:border-slate-700">
                          {ev.sourcePageOrRef}
                        </td>
                        <td className="px-3 py-2 font-mono border-r border-slate-200 dark:border-slate-700">
                          {ev.valueUsed}
                        </td>
                        <td className="px-3 py-2 font-semibold">{ev.verificationStatus}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
