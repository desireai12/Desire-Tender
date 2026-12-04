'use client';

import React, { useState } from 'react';
import {
  Scale,
  Upload,
  Layers,
  GitCompare,
  BarChart3,
  Sparkles,
  Download,
  Building,
  Info,
  CheckCircle2,
  Plus,
  Archive,
  Lock,
  RotateCcw,
  FolderKanban,
} from 'lucide-react';
import { FileUploadSection } from './FileUploadSection';
import { ItemMatchingReview } from './ItemMatchingReview';
import { ComparisonDashboard } from './ComparisonDashboard';
import { SkippedRowsModal } from './SkippedRowsModal';
import type {
  DocumentDiscipline,
  GstBasis,
  SheetScoreResult,
  SkippedRowRecord,
  SorComparisonRecord,
  SorFileRecord,
} from '@/lib/boq-sor-comparison/types';

export const BoqSorComparisonView: React.FC = () => {
  const [activeSubTab, setActiveSubTab] = useState<
    'upload' | 'state_compare' | 'matching' | 'rate_analysis' | 'insights' | 'export'
  >(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const sub = params.get('subtab') || params.get('tab');
      if (sub && ['upload', 'state_compare', 'matching', 'rate_analysis', 'insights', 'export'].includes(sub)) {
        return sub as any;
      }
    }
    return 'upload';
  });

  const [comparisons, setComparisons] = useState<SorComparisonRecord[]>([]);
  const [activeComparison, setActiveComparison] = useState<SorComparisonRecord | null>(null);
  const [showNewCompModal, setShowNewCompModal] = useState(false);
  const [newCompName, setNewCompName] = useState('');
  const [newCompRef, setNewCompRef] = useState('');
  const [isWorkspaceBusy, setIsWorkspaceBusy] = useState(false);

  const [files, setFiles] = useState<SorFileRecord[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [datasetRefreshKey, setDatasetRefreshKey] = useState(0);
  const [analyticsRefreshKey, setAnalyticsRefreshKey] = useState(0);

  const activeComparisonId = activeComparison?.id || '';
  const isReadOnly = Boolean(
    activeComparison &&
      (activeComparison.is_legacy_baseline ||
        activeComparison.status === 'completed' ||
        activeComparison.status === 'archived' ||
        activeComparison.status === 'historical'),
  );

  const syncComparisonUrlAndStorage = (comparisonId: string) => {
    if (typeof window === 'undefined') return;
    try {
      sessionStorage.setItem('sor_active_comparison_id', comparisonId);
      const url = new URL(window.location.href);
      url.searchParams.set('comparison_id', comparisonId);
      window.history.replaceState({}, '', url.toString());
    } catch {
      // Ignore storage/history failures
    }
  };

  const refreshComparisons = async (): Promise<SorComparisonRecord[]> => {
    try {
      const r = await fetch('/api/v1/sor-comparison/comparisons');
      const data = await r.json();
      if (data && Array.isArray(data.comparisons)) {
        setComparisons(data.comparisons);
        return data.comparisons;
      }
    } catch (err) {
      console.error('Failed to load comparisons:', err);
    }
    return [];
  };

  const refreshFiles = async (targetCompId = activeComparisonId) => {
    if (!targetCompId) {
      setFiles([]);
      return;
    }
    try {
      const r = await fetch(`/api/v1/sor-comparison/files?comparison_id=${encodeURIComponent(targetCompId)}`);
      const data = await r.json();
      if (data && Array.isArray(data.files)) {
        setFiles(data.files);
      } else {
        setFiles([]);
      }
    } catch (err) {
      console.error('Failed to load files:', err);
      setFiles([]);
    }
  };

  const selectComparison = async (comp: SorComparisonRecord) => {
    setActiveComparison(comp);
    setFiles([]);
    setError(null);
    syncComparisonUrlAndStorage(comp.id);
    await refreshFiles(comp.id);
    setDatasetRefreshKey((prev) => prev + 1);
  };

  const createFreshComparison = async (customName?: string, customRef?: string) => {
    setIsWorkspaceBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/v1/sor-comparison/comparisons', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: customName?.trim() || undefined,
          reference_code: customRef?.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.comparison) {
        throw new Error(data.error || 'Failed to create new comparison workspace');
      }
      const created: SorComparisonRecord = data.comparison;
      setComparisons((prev) => [created, ...prev.filter((c) => c.id !== created.id)]);
      setActiveComparison(created);
      setFiles([]);
      syncComparisonUrlAndStorage(created.id);
      setActiveSubTab('upload');
      setShowNewCompModal(false);
      setNewCompName('');
      setNewCompRef('');
      setDatasetRefreshKey((prev) => prev + 1);
      return created;
    } catch (err: any) {
      setError(err.message || 'Failed to create comparison workspace');
      return null;
    } finally {
      setIsWorkspaceBusy(false);
    }
  };

  const handleUpdateComparisonStatus = async (status: 'active' | 'completed' | 'archived') => {
    if (!activeComparison || activeComparison.is_legacy_baseline) return;
    setIsWorkspaceBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/v1/sor-comparison/comparisons/${encodeURIComponent(activeComparison.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.comparison) {
        throw new Error(data.error || 'Failed to update comparison status');
      }
      setActiveComparison(data.comparison);
      setComparisons((prev) => prev.map((c) => (c.id === data.comparison.id ? data.comparison : c)));
      setDatasetRefreshKey((prev) => prev + 1);
    } catch (err: any) {
      setError(err.message || 'Failed to update comparison lifecycle');
    } finally {
      setIsWorkspaceBusy(false);
    }
  };

  React.useEffect(() => {
    let cancelled = false;
    (async () => {
      const list = await refreshComparisons();
      if (cancelled) return;
      let targetId = '';
      if (typeof window !== 'undefined') {
        const params = new URLSearchParams(window.location.search);
        targetId = params.get('comparison_id') || sessionStorage.getItem('sor_active_comparison_id') || '';
      }
      const matched = targetId ? list.find((c) => c.id === targetId) : undefined;
      if (matched) {
        await selectComparison(matched);
        return;
      }
      // Fresh entry without an active URL/session comparison MUST start empty — reuse an empty draft or create a brand-new empty workspace (never auto-load historical files)
      const existingEmptyDraft = list.find(
        (c) => !c.is_legacy_baseline && c.status === 'draft' && (c.active_file_count || 0) === 0,
      );
      if (existingEmptyDraft) {
        await selectComparison(existingEmptyDraft);
      } else {
        await createFreshComparison();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Skipped rows modal state
  const [skippedModalFile, setSkippedModalFile] = useState<SorFileRecord | null>(null);
  const [modalSkippedRows, setModalSkippedRows] = useState<SkippedRowRecord[]>([]);
  const [isModalOpen, setIsModalOpen] = useState(false);

  const handleUploadFile = async (file: File) => {
    if (!activeComparisonId) {
      throw new Error('No active comparison workspace selected.');
    }
    setIsLoading(true);
    setError(null);
    try {
      const formData = new FormData();
      formData.append('comparison_id', activeComparisonId);
      formData.append('file', file);

      const res = await fetch('/api/v1/sor-comparison/upload', {
        method: 'POST',
        body: formData,
      });

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error || `Upload failed with status ${res.status}`);
      }

      const data = await res.json();
      if (data.is_duplicate) {
        return {
          file: data.existing_file || data.file,
          sheets: [],
          is_duplicate: true,
          duplicate_scope: data.duplicate_scope,
          can_attach_existing: Boolean(data.can_attach_existing),
          source_comparison_id: data.source_comparison_id || null,
          source_comparison_name: data.source_comparison_name || null,
          is_archived_duplicate: Boolean(data.is_archived_duplicate),
          message: data.message,
        };
      }
      return {
        file: data.file,
        sheets: data.sheets as SheetScoreResult[],
        candidate_revisions: data.candidate_revisions,
      };
    } catch (err: any) {
      console.error('[SOR_UPLOAD_ERROR]', err);
      setError(err.message || 'Failed to upload and analyze file');
      throw err;
    } finally {
      setIsLoading(false);
    }
  };

  const handleConfirmFile = async (params: {
    file_id: string;
    state_name: string;
    authority_code?: string;
    sor_year?: string;
    discipline?: DocumentDiscipline;
    document_title?: string;
    tender_reference?: string;
    upload_type: 'new_document' | 'revision';
    target_revision_doc_key?: string;
    confirm_independent?: boolean;
    gst_basis: GstBasis;
    selected_sheet: string;
    set_active?: boolean;
  }) => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/v1/sor-comparison/confirm-and-extract', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...params, comparison_id: activeComparisonId }),
      });

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        const errMsg = errJson.correlation_id
          ? `${errJson.error} [Ref: ${errJson.correlation_id}]`
          : (errJson.error || `Extraction and persistence failed with status ${res.status}`);
        const err: any = new Error(errMsg);
        err.status = res.status;
        err.code = errJson.code;
        err.conflicting_file = errJson.conflicting_file;
        err.document_key = errJson.document_key;
        throw err;
      }

      const data = await res.json();
      setFiles((prev) => {
        const exists = prev.some((f) => f.id === params.file_id);
        if (exists) {
          return prev.map((f) => (f.id === params.file_id ? data.file : f));
        } else {
          return [data.file, ...prev];
        }
      });
      await refreshFiles(activeComparisonId);
      await refreshComparisons();
      setDatasetRefreshKey((prev) => prev + 1);
    } catch (err: any) {
      console.error('[SOR_EXTRACT_ERROR]', err);
      setError(err.message || 'Failed to extract items from sheet');
      throw err;
    } finally {
      setIsLoading(false);
    }
  };

  const handleOpenSkippedRows = async (file: SorFileRecord) => {
    try {
      const res = await fetch(`/api/v1/sor-comparison/skipped-rows?file_id=${file.id}`);
      if (res.ok) {
        const data = await res.json();
        setModalSkippedRows(data.skipped || []);
        setSkippedModalFile(file);
        setIsModalOpen(true);
      }
    } catch (err) {
      console.error('Failed to load skipped rows:', err);
    }
  };

  const handleSetActiveVersion = async (file_id: string) => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/v1/sor-comparison/set-active-version', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ file_id, comparison_id: activeComparisonId }),
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error || 'Failed to update active version');
      }
      const data = await res.json();
      if (data.files) {
        setFiles(data.files);
      }
      // Increment refresh key to trigger reactive refetching in downstream dashboards and matching reviews
      setDatasetRefreshKey((prev) => prev + 1);
    } catch (err: any) {
      console.error('[SOR_SET_ACTIVE_ERROR]', err);
      setError(err.message || 'Failed to update active version');
    } finally {
      setIsLoading(false);
    }
  };

  const handleArchiveFile = async (file_id: string, reason?: string) => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/v1/sor-comparison/files/archive', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ file_id, reason, comparison_id: activeComparisonId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || `Archive failed with status ${res.status}`);
      }
      if (Array.isArray(data.files)) {
        setFiles(data.files);
      } else {
        await refreshFiles(activeComparisonId);
      }
      await refreshComparisons();
      setDatasetRefreshKey((prev) => prev + 1);
    } catch (err: any) {
      console.error('[SOR_ARCHIVE_ERROR]', err);
      setError(err.message || 'Failed to archive file');
      throw err;
    } finally {
      setIsLoading(false);
    }
  };

  const handleRestoreFile = async (file_id: string, replace_active = false) => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/v1/sor-comparison/files/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ file_id, replace_active, comparison_id: activeComparisonId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const err: any = new Error(data.error || `Restore failed with status ${res.status}`);
        err.code = data.code;
        err.status = res.status;
        throw err;
      }
      if (Array.isArray(data.files)) {
        setFiles(data.files);
      } else {
        await refreshFiles(activeComparisonId);
      }
      await refreshComparisons();
      setDatasetRefreshKey((prev) => prev + 1);
    } catch (err: any) {
      console.error('[SOR_RESTORE_ERROR]', err);
      if (err?.code !== 'ACTIVE_VERSION_EXISTS') {
        setError(err.message || 'Failed to restore file');
      }
      throw err;
    } finally {
      setIsLoading(false);
    }
  };

  const handleAttachHistoricalFile = async (fileId: string, sourceComparisonId?: string | null) => {
    if (!activeComparisonId) return;
    setIsLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/v1/sor-comparison/comparisons/${encodeURIComponent(activeComparisonId)}/attach-file`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ file_id: fileId, source_comparison_id: sourceComparisonId || null }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Failed to attach historical workbook');
      }
      if (Array.isArray(data.files)) {
        setFiles(data.files);
      } else {
        await refreshFiles(activeComparisonId);
      }
      await refreshComparisons();
      setDatasetRefreshKey((prev) => prev + 1);
    } catch (err: any) {
      setError(err.message || 'Failed to attach historical file');
      throw err;
    } finally {
      setIsLoading(false);
    }
  };

  // Group active confirmed files by state (excludes archived / inactive versions)
  const activeFiles = React.useMemo(
    () => files.filter((f) => f.is_active !== false && f.is_test !== true && f.status !== 'pending_confirmation'),
    [files],
  );
  const stateGroups = React.useMemo(() => {
    const groups: Record<string, SorFileRecord[]> = {};
    for (const f of activeFiles) {
      if (f.state_confirmed && f.state_name) {
        groups[f.state_name] = groups[f.state_name] || [];
        groups[f.state_name].push(f);
      }
    }
    return groups;
  }, [activeFiles]);

  return (
    <div className="space-y-6">
      {/* Top Banner */}
      <div className="glass-card bg-white/95 dark:bg-[#0b1426] p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-center space-x-4">
            <div className="w-12 h-12 rounded-xl bg-indigo-100 dark:bg-indigo-950/50 flex items-center justify-center text-indigo-600 dark:text-indigo-400 border border-indigo-200 dark:border-indigo-800 shrink-0">
              <Scale className="w-6 h-6" />
            </div>
            <div>
              <div className="flex items-center space-x-2">
                <h1 className="text-xl font-bold text-slate-900 dark:text-white">BOQ SOR Comparison</h1>
                <span className="text-[11px] font-mono font-semibold px-2.5 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-400 border border-indigo-200 dark:border-indigo-800">
                  Cross-State Benchmark
                </span>
              </div>
              <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
                Multi-state Government BOQ / SOR rate comparator with hierarchical item matching, GST normalization, and state-level consolidation.
              </p>
            </div>
          </div>

          <div className="flex items-center space-x-3 text-xs font-mono bg-slate-50 dark:bg-slate-900/60 p-2.5 rounded-xl border border-slate-200 dark:border-slate-800">
            <Building className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
            <span className="text-slate-600 dark:text-slate-400">
              {Object.keys(stateGroups).length} State Groups • {activeFiles.length} Active Files
              {files.length > activeFiles.length ? ` (${files.length - activeFiles.length} Archived)` : ''}
            </span>
          </div>
        </div>

        {/* Comparison Workspace Selector & Lifecycle Bar */}
        <div className="mt-4 p-3.5 rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5 text-xs">
            <div className="flex items-center space-x-1.5 font-semibold text-slate-700 dark:text-slate-200">
              <FolderKanban className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
              <span>Workspace:</span>
            </div>
            <select
              aria-label="Active Comparison Workspace"
              value={activeComparisonId}
              disabled={isWorkspaceBusy || comparisons.length === 0}
              onChange={(e) => {
                const chosen = comparisons.find((c) => c.id === e.target.value);
                if (chosen) selectComparison(chosen);
              }}
              className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white font-semibold max-w-[340px]"
            >
              {comparisons.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} [{c.status.toUpperCase()}] ({c.active_file_count ?? 0} files)
                </option>
              ))}
            </select>
            {activeComparison && (
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-bold uppercase border ${
                  activeComparison.status === 'active'
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : activeComparison.status === 'draft'
                      ? 'bg-sky-50 text-sky-700 border-sky-200'
                      : activeComparison.status === 'completed'
                        ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                        : 'bg-amber-50 text-amber-700 border-amber-200'
                }`}
              >
                {activeComparison.is_legacy_baseline ? 'Historical Baseline' : activeComparison.status}
              </span>
            )}
            {activeComparison && (
              <span className="text-[11px] font-mono text-slate-400" title={activeComparison.id}>
                ID: {activeComparison.id.slice(0, 8)}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <button
              type="button"
              disabled={isWorkspaceBusy}
              onClick={() => setShowNewCompModal(true)}
              className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold shadow-sm cursor-pointer disabled:opacity-50"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New Comparison</span>
            </button>
            {activeComparison && !activeComparison.is_legacy_baseline && (
              <>
                {(activeComparison.status === 'draft' || activeComparison.status === 'active') && (
                  <button
                    type="button"
                    disabled={isWorkspaceBusy}
                    onClick={() => handleUpdateComparisonStatus('completed')}
                    className="inline-flex items-center space-x-1 px-2.5 py-1.5 rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 font-semibold"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>Complete</span>
                  </button>
                )}
                {activeComparison.status !== 'archived' && (
                  <button
                    type="button"
                    disabled={isWorkspaceBusy}
                    onClick={() => handleUpdateComparisonStatus('archived')}
                    className="inline-flex items-center space-x-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 font-semibold"
                  >
                    <Archive className="w-3.5 h-3.5" />
                    <span>Archive</span>
                  </button>
                )}
                {(activeComparison.status === 'completed' || activeComparison.status === 'archived') && (
                  <button
                    type="button"
                    disabled={isWorkspaceBusy}
                    onClick={() => handleUpdateComparisonStatus('active')}
                    className="inline-flex items-center space-x-1 px-2.5 py-1.5 rounded-lg border border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 font-semibold"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Reopen</span>
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        {isReadOnly && activeComparison && (
          <div className="mt-3 p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 flex items-center space-x-2 text-xs text-amber-800 dark:text-amber-200">
            <Lock className="w-4 h-4 shrink-0" />
            <span>
              Viewing <span className="font-bold">{activeComparison.name}</span> ({activeComparison.status}) in read-only reproducibility mode. Click <span className="font-bold">New Comparison</span> to start a fresh workspace.
            </span>
          </div>
        )}

        {/* Tab Navigation */}
        <div className="flex items-center space-x-1 mt-6 border-b border-slate-100 dark:border-slate-800 pb-1 overflow-x-auto text-xs font-medium">
          <button
            onClick={() => setActiveSubTab('upload')}
            className={`px-4 py-2 rounded-xl flex items-center space-x-2 transition-all cursor-pointer ${
              activeSubTab === 'upload'
                ? 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 font-bold border border-indigo-200 dark:border-indigo-800'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Upload className="w-4 h-4" />
            <span>Upload & Files</span>
          </button>

          <button
            onClick={() => setActiveSubTab('state_compare')}
            className={`px-4 py-2 rounded-xl flex items-center space-x-2 transition-all cursor-pointer ${
              activeSubTab === 'state_compare'
                ? 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 font-bold border border-indigo-200 dark:border-indigo-800'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Layers className="w-4 h-4" />
            <span>State Groups ({Object.keys(stateGroups).length})</span>
          </button>

          <button
            onClick={() => setActiveSubTab('matching')}
            className={`px-4 py-2 rounded-xl flex items-center space-x-2 transition-all cursor-pointer ${
              activeSubTab === 'matching'
                ? 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 font-bold border border-indigo-200 dark:border-indigo-800'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <GitCompare className="w-4 h-4" />
            <span>Item Matching</span>
          </button>

          <button
            onClick={() => setActiveSubTab('rate_analysis')}
            className={`px-4 py-2 rounded-xl flex items-center space-x-2 transition-all cursor-pointer ${
              activeSubTab === 'rate_analysis'
                ? 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 font-bold border border-indigo-200 dark:border-indigo-800'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <BarChart3 className="w-4 h-4" />
            <span>Rate Analysis & Charts</span>
          </button>

          <button
            onClick={() => setActiveSubTab('insights')}
            className={`px-4 py-2 rounded-xl flex items-center space-x-2 transition-all cursor-pointer ${
              activeSubTab === 'insights'
                ? 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 font-bold border border-indigo-200 dark:border-indigo-800'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Sparkles className="w-4 h-4" />
            <span>AI Insights</span>
          </button>

          <button
            onClick={() => setActiveSubTab('export')}
            className={`px-4 py-2 rounded-xl flex items-center space-x-2 transition-all cursor-pointer ${
              activeSubTab === 'export'
                ? 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 font-bold border border-indigo-200 dark:border-indigo-800'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Download className="w-4 h-4" />
            <span>Export</span>
          </button>
        </div>
      </div>

      {/* Error Message */}
      {error && (
        <div className="p-4 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 flex items-start space-x-3 text-rose-800 dark:text-rose-300 text-xs">
          <Info className="w-5 h-5 shrink-0 mt-0.5" />
          <div>
            <p className="font-bold">Error</p>
            <p className="mt-0.5">{error}</p>
          </div>
        </div>
      )}

      {/* Tab 1: Upload & Files */}
      {activeSubTab === 'upload' && (
        <FileUploadSection
          comparisonId={activeComparisonId}
          isReadOnly={isReadOnly}
          files={files}
          onUploadFile={handleUploadFile}
          onConfirmFile={handleConfirmFile}
          onAttachHistoricalFile={handleAttachHistoricalFile}
          onSetActiveVersion={handleSetActiveVersion}
          onArchiveFile={handleArchiveFile}
          onRestoreFile={handleRestoreFile}
          onViewSkipped={handleOpenSkippedRows}
          isLoading={isLoading}
        />
      )}

      {/* Tab 2: State Comparison (State-Level Consolidation Overview) */}
      {activeSubTab === 'state_compare' && (
        <div className="space-y-4">
          <div className="border border-slate-200 dark:border-slate-800 rounded-2xl p-6 bg-white dark:bg-[#0b1426] shadow-sm">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white mb-1">
              Active State Comparison Groups ({Object.keys(stateGroups).length})
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mb-4">
              All files belonging to the same state are consolidated into one group. Adding multiple files from the same state enriches that state's rate master without creating duplicate columns.
            </p>

            {Object.keys(stateGroups).length === 0 ? (
              <div className="py-12 text-center text-xs text-slate-400">
                No state files confirmed yet. Please upload and confirm BOQ files in the &ldquo;Upload &amp; Files&rdquo; tab.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {Object.entries(stateGroups).map(([state, stateFiles]) => (
                  <div
                    key={state}
                    className="p-5 rounded-2xl border border-indigo-100 dark:border-indigo-900/40 bg-indigo-50/30 dark:bg-indigo-950/20 space-y-3"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-base font-bold text-slate-900 dark:text-white flex items-center space-x-2">
                        <Building className="w-4 h-4 text-indigo-600" />
                        <span>{state}</span>
                      </span>
                      <span className="px-2.5 py-1 rounded-full text-xs font-mono font-bold bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300">
                        {stateFiles.length} {stateFiles.length === 1 ? 'Source' : 'Sources'}
                      </span>
                    </div>

                    <div className="space-y-1.5 pt-2 border-t border-indigo-100 dark:border-indigo-900/30 text-xs">
                      <p className="font-semibold text-slate-700 dark:text-slate-300">Source Workbooks:</p>
                      <ul className="space-y-1 font-mono text-[11px] text-slate-600 dark:text-slate-400">
                        {stateFiles.map((sf) => (
                          <li key={sf.id} className="flex items-center justify-between">
                            <span className="truncate max-w-[280px]">• {sf.filename}</span>
                            <span className="text-emerald-600 font-bold">{sf.extracted_items_count} items</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Tab 3: Item Matching & Review (Phase 2 Step B) */}
      {activeSubTab === 'matching' && (
        <ItemMatchingReview
          key={`matching-${activeComparisonId}-${datasetRefreshKey}`}
          comparisonId={activeComparisonId}
          isReadOnly={isReadOnly}
          onRefreshSummary={() => setAnalyticsRefreshKey((prev) => prev + 1)}
        />
      )}

      {/* Phase 3: Analytics, Dashboard, Charts, Insights & Export */}
      {(activeSubTab === 'rate_analysis' || activeSubTab === 'insights' || activeSubTab === 'export') && (
        <ComparisonDashboard
          key={`dashboard-${activeComparisonId}-${datasetRefreshKey}-${analyticsRefreshKey}-${activeSubTab}`}
          comparisonId={activeComparisonId}
          comparisonName={activeComparison?.name}
          isReadOnly={isReadOnly}
          files={files}
          activeTab={activeSubTab}
          onBackToMatching={() => setActiveSubTab('matching')}
          onRefresh={() => {
            refreshFiles(activeComparisonId);
            setDatasetRefreshKey((prev) => prev + 1);
          }}
        />
      )}

      {/* New Comparison Creation Modal */}
      {showNewCompModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#0b1426] rounded-2xl border border-slate-200 dark:border-slate-800 max-w-md w-full p-6 shadow-xl space-y-4">
            <h3 className="text-base font-bold text-slate-900 dark:text-white">Start New Fresh Comparison</h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Creates an isolated workspace starting with zero files, zero canonical groups, and zero historical metrics.
            </p>
            <div className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Comparison Name</label>
                <input
                  type="text"
                  value={newCompName}
                  onChange={(e) => setNewCompName(e.target.value)}
                  placeholder="e.g., Rajasthan vs MP Water Supply Tender 2026"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">Tender / Reference Code (optional)</label>
                <input
                  type="text"
                  value={newCompRef}
                  onChange={(e) => setNewCompRef(e.target.value)}
                  placeholder="e.g., NIT-2026-RJ-04"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                />
              </div>
            </div>
            <div className="flex justify-end space-x-2 pt-2 text-xs">
              <button
                type="button"
                onClick={() => setShowNewCompModal(false)}
                className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isWorkspaceBusy}
                onClick={() => createFreshComparison(newCompName, newCompRef)}
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold disabled:opacity-50"
              >
                {isWorkspaceBusy ? 'Creating...' : 'Create Empty Workspace'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Skipped Rows Modal */}
      {skippedModalFile && (
        <SkippedRowsModal
          isOpen={isModalOpen}
          filename={skippedModalFile.filename}
          skippedRows={modalSkippedRows}
          onClose={() => setIsModalOpen(false)}
        />
      )}
    </div>
  );
};

