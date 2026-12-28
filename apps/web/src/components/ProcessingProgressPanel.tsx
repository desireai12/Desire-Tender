'use client';

import React from 'react';
import {
  CheckCircle2,
  Clock,
  Loader2,
  AlertTriangle,
  XCircle,
  PauseCircle,
  FileText,
  Layers,
  RefreshCw,
} from 'lucide-react';
import type {
  TenderProcessingProgressSnapshot,
  ProcessingStageState,
} from '@/lib/new-eligibility/processingProgressTracker';

export interface ProcessingProgressPanelProps {
  progress: TenderProcessingProgressSnapshot | null;
}

export const ProcessingProgressPanel: React.FC<ProcessingProgressPanelProps> = ({ progress }) => {
  if (!progress) return null;

  const isFailed = progress.overallStatus === 'FAILED';
  const isPaused = progress.overallStatus === 'PAUSED';
  const isIncomplete = progress.overallStatus === 'INCOMPLETE';
  const isCompleted = progress.overallStatus === 'COMPLETED';
  const isCompletedWithErrors = progress.overallStatus === 'COMPLETED_WITH_ERRORS';
  const isRunning = progress.overallStatus === 'RUNNING';
  const failedPagesCount = Number(progress.pagesFailed ?? progress.pagesPermanentlyUnreadable ?? 0);

  const statusPillClass = isCompleted
    ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300 border-emerald-300 dark:border-emerald-700'
    : isFailed
      ? 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300 border-rose-300 dark:border-rose-700'
      : isPaused || isIncomplete || isCompletedWithErrors
        ? 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300 border-amber-300 dark:border-amber-700'
        : 'bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-300 border-sky-300 dark:border-sky-700';

  const renderStageIcon = (st: ProcessingStageState['status']) => {
    if (st === 'COMPLETED') return <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />;
    if (st === 'RUNNING') return <Loader2 className="w-3.5 h-3.5 text-sky-600 animate-spin shrink-0" />;
    if (st === 'FAILED') return <XCircle className="w-3.5 h-3.5 text-rose-600 shrink-0" />;
    if (st === 'PAUSED') return <PauseCircle className="w-3.5 h-3.5 text-amber-600 shrink-0" />;
    return <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />;
  };

  return (
    <div
      data-testid="tender-processing-progress"
      className="glass-card p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0b1426] shadow-sm space-y-4"
    >
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-3">
        <div className="flex items-center gap-2.5">
          <div className="p-2 rounded-xl bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-400">
            <FileText className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-white tracking-wide">
              Tender Document Processing
            </h3>
            <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate max-w-xl">
              {progress.filename}
              {progress.resumedFromCheckpoint ? ' • Resumed from checkpoint' : ''}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {progress.retryCount > 0 && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-mono font-bold bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-700">
              <RefreshCw className="w-3 h-3" />
              Retries / Bisections: {progress.retryCount}
            </span>
          )}
          <span
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-mono font-bold uppercase border ${statusPillClass}`}
          >
            {isRunning && <Loader2 className="w-3 h-3 animate-spin" />}
            {progress.overallStatus}
          </span>
        </div>
      </div>

      {/* Live Page & Progress Metrics */}
      <div className="grid grid-cols-2 sm:grid-cols-6 gap-3">
        <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#111c33] border border-slate-200 dark:border-slate-800">
          <span className="text-[10px] font-mono text-slate-500 uppercase font-bold block">Total Pages</span>
          <span data-testid="progress-total-pages" className="text-base font-mono font-bold text-slate-900 dark:text-white">
            {progress.totalPages}
          </span>
        </div>
        <div className="p-3 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60">
          <span className="text-[10px] font-mono text-emerald-700 dark:text-emerald-400 uppercase font-bold block">Successfully Processed</span>
          <span data-testid="progress-pages-processed" className="text-base font-mono font-bold text-emerald-800 dark:text-emerald-300">
            {progress.pagesProcessed}
          </span>
        </div>
        <div className="p-3 rounded-xl bg-rose-50/70 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/60">
          <span className="text-[10px] font-mono text-rose-700 dark:text-rose-400 uppercase font-bold block">Failed / Unreadable</span>
          <span data-testid="progress-pages-failed" className="text-base font-mono font-bold text-rose-800 dark:text-rose-300">
            {failedPagesCount}
          </span>
        </div>
        <div className="p-3 rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60">
          <span className="text-[10px] font-mono text-amber-800 dark:text-amber-400 uppercase font-bold block">Pages Pending</span>
          <span data-testid="progress-pages-pending" className="text-base font-mono font-bold text-amber-900 dark:text-amber-300">
            {progress.pagesPending}
          </span>
        </div>
        <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#111c33] border border-slate-200 dark:border-slate-800">
          <span className="text-[10px] font-mono text-slate-500 uppercase font-bold block">Extraction Completion</span>
          <span data-testid="progress-reading-pct" className="text-base font-mono font-bold text-slate-900 dark:text-white">
            {progress.documentReadingPercent}%
          </span>
        </div>
        <div className="p-3 rounded-xl bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800/60">
          <span className="text-[10px] font-mono text-indigo-700 dark:text-indigo-300 uppercase font-bold block">Assessment Status</span>
          {progress.pagesPending > 0 || progress.totalPages === 0 ? (
            <>
              <span data-testid="progress-overall-pct" className="text-sm font-mono font-bold text-amber-800 dark:text-amber-300 block">
                Pending extraction
              </span>
              <span data-testid="progress-verdict-availability" className="text-[10px] font-mono text-slate-600 dark:text-slate-400 block">
                Eligibility Verdict: Not available yet
              </span>
            </>
          ) : isCompletedWithErrors ? (
            <span data-testid="progress-overall-pct" className="text-xs font-mono font-bold text-amber-800 dark:text-amber-300 block">
              Completed (Partial)
            </span>
          ) : (
            <span data-testid="progress-overall-pct" className="text-base font-mono font-bold text-indigo-900 dark:text-indigo-200">
              {progress.overallAssessmentPercent}%
            </span>
          )}
        </div>
      </div>

      {/* Dual Progress Bars (Document Reading vs Full Eligibility Verification) */}
      <div className="space-y-2">
        <div className="flex items-center justify-between text-[11px] font-mono">
          <span className="text-slate-700 dark:text-slate-300 font-semibold">
            PDF Page Reading: {progress.pagesProcessed}/{progress.totalPages} pages ({progress.documentReadingPercent}%)
          </span>
          <span className="text-indigo-700 dark:text-indigo-300 font-semibold">
            {progress.pagesPending > 0 || progress.totalPages === 0
              ? 'Assessment: Pending extraction (Verdict not available yet)'
              : `Full AI Eligibility Assessment: ${progress.overallAssessmentPercent}%`}
          </span>
        </div>
        <div className="w-full h-2.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
          <div
            role="progressbar"
            aria-valuenow={
              progress.pagesPending > 0 || progress.totalPages === 0
                ? progress.documentReadingPercent
                : progress.overallAssessmentPercent
            }
            aria-valuemin={0}
            aria-valuemax={100}
            className={`h-full transition-all duration-300 ${isFailed
                ? 'bg-rose-600'
                : isPaused || isIncomplete
                  ? 'bg-amber-500'
                  : 'bg-emerald-600'
              }`}
            style={{
              width: `${Math.min(
                100,
                Math.max(
                  0,
                  progress.pagesPending > 0 || progress.totalPages === 0
                    ? progress.documentReadingPercent
                    : progress.overallAssessmentPercent
                )
              )}%`,
            }}
          />
        </div>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-xs">
          <div className="flex items-center gap-2 text-slate-800 dark:text-slate-200">
            <Layers className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            <span>
              <strong>Current stage:</strong> {progress.currentStageLabel}
            </span>
          </div>
          {(progress.currentPageRange || progress.totalBatches > 0) && (
            <span className="font-mono text-[11px] text-slate-600 dark:text-slate-400">
              {progress.totalBatches > 0
                ? `Batches: ${progress.completedBatches}/${progress.totalBatches}${progress.failedBatches > 0 ? ` (${progress.failedBatches} failed)` : ''}`
                : ''}
              {progress.currentPageRange ? ` • Active slice: ${progress.currentPageRange}` : ''}
            </span>
          )}
        </div>
        {progress.statusMessage && (
          <p className="text-[11px] font-mono text-slate-600 dark:text-slate-400">
            {progress.statusMessage}
          </p>
        )}
      </div>

      {/* Three-Dimension Coverage Breakdown (Phase GA-Infra-09) */}
      {progress.coverageDimensions && (
        <div
          data-testid="coverage-dimensions-summary"
          className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px] font-mono"
        >
          <div className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#111c33]/70">
            <span className="text-[10px] uppercase font-bold text-slate-500 block">
              Document Reading Coverage
            </span>
            <span className="font-bold text-slate-900 dark:text-white">
              {progress.coverageDimensions.documentReading.percent}% ({progress.coverageDimensions.documentReading.pagesProcessed}/{progress.coverageDimensions.documentReading.totalPages} pages)
            </span>
          </div>
          <div className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#111c33]/70">
            <span className="text-[10px] uppercase font-bold text-slate-500 block">
              Qualification Extraction
            </span>
            <span className="font-bold text-slate-900 dark:text-white">
              {typeof progress.coverageDimensions.qualificationExtraction.percent === 'number'
                ? `${progress.coverageDimensions.qualificationExtraction.percent}% (${progress.coverageDimensions.qualificationExtraction.resolvedUnits ?? 0}/${progress.coverageDimensions.qualificationExtraction.totalUnits ?? 0})`
                : progress.coverageDimensions.qualificationExtraction.isComplete
                  ? 'Complete'
                  : 'Incomplete'}
              {progress.coverageDimensions.qualificationExtraction.unresolvedConflictsCount > 0
                ? ` • ${progress.coverageDimensions.qualificationExtraction.unresolvedConflictsCount} conflict`
                : ''}
            </span>
          </div>
          <div className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#111c33]/70">
            <span className="text-[10px] uppercase font-bold text-slate-500 block">
              Evidence Verification
            </span>
            <span className="font-bold text-slate-900 dark:text-white">
              {progress.coverageDimensions.evidenceVerification.percentEvaluated}% ({progress.coverageDimensions.evidenceVerification.evaluatedCount}/{progress.coverageDimensions.evidenceVerification.totalQualificationCriteria} • {progress.coverageDimensions.evidenceVerification.cannotCheckCount} CANNOT CHECK)
            </span>
          </div>
        </div>
      )}

      {/* Explicit Paused / Failed / Incomplete / Completed-with-Errors Notice */}
      {(isFailed || isPaused || isIncomplete || isCompletedWithErrors) && (() => {
        const isConflictReviewOnly =
          isIncomplete &&
          progress.pagesPending === 0 &&
          progress.failedBatches === 0 &&
          (progress.unresolvedConflictsCount ?? 0) > 0 &&
          progress.coverageDimensions?.qualificationExtraction?.isComplete !== false;
        return (
          <div
            className={`p-3 rounded-xl border text-xs flex items-start gap-2.5 ${isFailed
                ? 'bg-rose-50 dark:bg-rose-950/50 border-rose-300 dark:border-rose-800 text-rose-900 dark:text-rose-200'
                : 'bg-amber-50 dark:bg-amber-950/50 border-amber-300 dark:border-amber-800 text-amber-950 dark:text-amber-200'
              }`}
          >
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <strong className="uppercase font-mono">
                {isFailed
                  ? 'Processing Failed'
                  : isCompletedWithErrors
                    ? 'Completed With Errors — Partial Assessment Ready (Manual Verification Recommended)'
                    : isPaused
                      ? 'Processing Paused'
                      : isConflictReviewOnly
                        ? 'Unresolved Tender Conflict — Review Required'
                        : 'Incomplete Coverage'}
              </strong>
              <p className="mt-0.5">
                {progress.errorMessage ||
                  (isCompletedWithErrors
                    ? `Processed ${progress.pagesProcessed}/${progress.totalPages} pages (${progress.documentReadingPercent}%). ${failedPagesCount} page(s) could not be extracted after maximum retries; the partial assessment report is available below.`
                    : isConflictReviewOnly
                      ? 'All tender pages were read and classified, but one or more conflicting tender clauses require human review before a definitive eligibility verdict can be confirmed.'
                      : 'Document extraction or verification did not cover 100% of tender pages. Overall progress is held below 100% and definitive eligibility cannot be confirmed.')}
              </p>
              {Array.isArray(progress.failedPageDetails) && progress.failedPageDetails.length > 0 && (
                <div className="text-[11px] font-mono opacity-90">
                  Failed pages:{' '}
                  {progress.failedPageDetails
                    .map((fp) => `p.${fp.pageNumber} (${fp.attempts}/${fp.maxAttempts} attempts — ${fp.status})`)
                    .join(', ')}
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {/* 9-Stage Pipeline Checklist */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
        {progress.stages.map((st) => (
          <div
            key={st.key}
            className={`px-3 py-2 rounded-xl border text-[11px] flex items-start gap-2 ${st.status === 'COMPLETED'
                ? 'bg-emerald-50/50 dark:bg-emerald-950/20 border-emerald-200 dark:border-emerald-900/60 text-emerald-950 dark:text-emerald-200'
                : st.status === 'RUNNING'
                  ? 'bg-sky-50/70 dark:bg-sky-950/30 border-sky-300 dark:border-sky-800 text-sky-950 dark:text-sky-200'
                  : st.status === 'FAILED'
                    ? 'bg-rose-50/70 dark:bg-rose-950/30 border-rose-300 dark:border-rose-800 text-rose-950 dark:text-rose-200'
                    : st.status === 'PAUSED'
                      ? 'bg-amber-50/70 dark:bg-amber-950/30 border-amber-300 dark:border-amber-800 text-amber-950 dark:text-amber-200'
                      : 'bg-slate-50/60 dark:bg-[#111c33]/60 border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400'
              }`}
          >
            <div className="mt-0.5">{renderStageIcon(st.status)}</div>
            <div className="min-w-0">
              <div className="font-semibold truncate">
                {st.order}. {st.label}
              </div>
              {st.detail && (
                <div className="text-[10px] font-mono opacity-80 truncate" title={st.detail}>
                  {st.detail}
                </div>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

