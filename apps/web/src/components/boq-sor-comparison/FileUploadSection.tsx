'use client';

import React, { useState, useRef, useMemo } from 'react';
import {
  Upload,
  FileSpreadsheet,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Trash2,
  Eye,
  RefreshCw,
  HelpCircle,
  Building,
  Check,
  GitBranch,
  Copy,
  Layers,
  X,
  Archive,
  RotateCcw,
} from 'lucide-react';
import type { DocumentDiscipline, GstBasis, HistoricalFileReuseCandidate, SheetScoreResult, SorFileRecord } from '@/lib/boq-sor-comparison/types';
import {
  ALL_INDIAN_STATES_AND_UTS,
  getAuthoritiesByState,
} from '@/lib/boq-sor-comparison/stateAuthorityRegistry';

interface FileUploadSectionProps {
  comparisonId: string;
  isReadOnly?: boolean;
  files: SorFileRecord[];
  onUploadFile: (
    file: File,
  ) => Promise<
    | {
        file: SorFileRecord;
        sheets: SheetScoreResult[];
        is_duplicate?: boolean;
        duplicate_scope?: 'current_comparison' | 'historical_library';
        can_attach_existing?: boolean;
        source_comparison_id?: string | null;
        source_comparison_name?: string | null;
        is_archived_duplicate?: boolean;
        message?: string;
        candidate_revisions?: any[];
      }
    | void
  >;
  onConfirmFile: (params: {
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
  }) => Promise<void>;
  onAttachHistoricalFile?: (fileId: string, sourceComparisonId?: string | null) => Promise<void>;
  onSetActiveVersion?: (file_id: string) => Promise<void>;
  onArchiveFile?: (file_id: string, reason?: string) => Promise<void>;
  onRestoreFile?: (file_id: string, replace_active?: boolean) => Promise<void>;
  onViewSkipped: (file: SorFileRecord) => void;
  isLoading: boolean;
}

export const FileUploadSection: React.FC<FileUploadSectionProps> = ({
  comparisonId,
  isReadOnly = false,
  files,
  onUploadFile,
  onConfirmFile,
  onAttachHistoricalFile,
  onSetActiveVersion,
  onArchiveFile,
  onRestoreFile,
  onViewSkipped,
  isLoading,
}) => {
  const [isDragging, setIsDragging] = useState(false);
  const [duplicateNotice, setDuplicateNotice] = useState<{
    message: string;
    filename: string;
    fingerprint?: string;
    duplicateScope?: 'current_comparison' | 'historical_library';
    canAttachExisting?: boolean;
    sourceComparisonId?: string | null;
    sourceComparisonName?: string | null;
    isArchivedDuplicate?: boolean;
    existingFileId?: string;
  } | null>(null);
  const [showHistoricalModal, setShowHistoricalModal] = useState(false);
  const [historicalCandidates, setHistoricalCandidates] = useState<HistoricalFileReuseCandidate[]>([]);
  const [isLoadingHistorical, setIsLoadingHistorical] = useState(false);
  const [attachingFileId, setAttachingFileId] = useState<string | null>(null);
  const [originFilter, setOriginFilter] = useState<'all' | 'uploaded' | 'sample' | 'archived'>('all');
  const [fileToArchive, setFileToArchive] = useState<SorFileRecord | null>(null);
  const [archiveReason, setArchiveReason] = useState('');
  const [isArchiving, setIsArchiving] = useState(false);
  const [fileActionError, setFileActionError] = useState<string | null>(null);
  const [restoringFileId, setRestoringFileId] = useState<string | null>(null);

  const [extractError, setExtractError] = useState<string | null>(null);
  const [identityConflict, setIdentityConflict] = useState<{
    message: string;
    documentKey?: string;
    conflictingFile?: {
      id: string;
      filename: string;
      document_title: string | null;
      tender_reference: string | null;
      version_number: number;
    };
  } | null>(null);
  const [isConfirming, setIsConfirming] = useState<boolean>(false);

  const [selectedFileForModal, setSelectedFileForModal] = useState<{
    file: SorFileRecord;
    sheets: SheetScoreResult[];
    candidate_revisions?: any[];
  } | null>(null);

  // Modal editing states
  const [confirmedState, setConfirmedState] = useState('');
  const [confirmedAuthority, setConfirmedAuthority] = useState('');
  const [confirmedYear, setConfirmedYear] = useState('');
  const [confirmedDiscipline, setConfirmedDiscipline] = useState<DocumentDiscipline>('Civil');
  const [confirmedDocTitle, setConfirmedDocTitle] = useState('');
  const [confirmedTenderRef, setConfirmedTenderRef] = useState('');
  const [uploadType, setUploadType] = useState<'new_document' | 'revision'>('new_document');
  const [targetRevisionDocKey, setTargetRevisionDocKey] = useState('');
  const [resolvedRevisionTargets, setResolvedRevisionTargets] = useState<
    Record<
      string,
      {
        filename: string;
        document_title?: string | null;
        version_number?: number;
      }
    >
  >({});
  const [isCustomAuth, setIsCustomAuth] = useState(false);

  // Server-side file table pagination (DEF-03)
  const [filesPage, setFilesPage] = useState<number>(1);
  const [filesPageSize, setFilesPageSize] = useState<number>(10);
  const [serverFiles, setServerFiles] = useState<SorFileRecord[] | null>(null);
  const [serverTotal, setServerTotal] = useState<number | null>(null);
  const [serverTotalPages, setServerTotalPages] = useState<number | null>(null);
  const [isFilesLoading, setIsFilesLoading] = useState<boolean>(false);

  const fetchPaginatedFiles = React.useCallback(
    async (page: number, pageSize: number, origin: 'all' | 'uploaded' | 'sample' | 'archived' = 'all') => {
      if (!comparisonId) {
        setServerFiles([]);
        setServerTotal(0);
        setServerTotalPages(1);
        return;
      }
      setIsFilesLoading(true);
      try {
        const originParam = origin !== 'all' ? `&origin=${origin}` : '';
        const res = await fetch(
          `/api/v1/sor-comparison/files?comparison_id=${encodeURIComponent(comparisonId)}&page=${page}&pageSize=${pageSize}${originParam}`,
        );
        if (res.ok) {
          const json = await res.json();
          if (json && Array.isArray(json.data) && json.pagination) {
            setServerFiles(json.data);
            setServerTotal(json.pagination.total);
            setServerTotalPages(json.pagination.totalPages);
            return;
          }
        }
      } catch (err) {
        console.warn('Failed to fetch paginated files from server, using fallback:', err);
      } finally {
        setIsFilesLoading(false);
      }
    },
    [comparisonId],
  );

  React.useEffect(() => {
    setFilesPage(1);
    setDuplicateNotice(null);
  }, [comparisonId]);

  React.useEffect(() => {
    fetchPaginatedFiles(filesPage, filesPageSize, originFilter);
  }, [fetchPaginatedFiles, filesPage, filesPageSize, originFilter, files]);

  const loadHistoricalCandidates = async () => {
    if (!comparisonId) return;
    setShowHistoricalModal(true);
    setIsLoadingHistorical(true);
    try {
      const res = await fetch(
        `/api/v1/sor-comparison/comparisons/historical-files?exclude_comparison_id=${encodeURIComponent(comparisonId)}`,
      );
      if (res.ok) {
        const json = await res.json();
        setHistoricalCandidates(Array.isArray(json.candidates) ? json.candidates : []);
      }
    } catch (err) {
      console.warn('Failed to load historical workbooks:', err);
    } finally {
      setIsLoadingHistorical(false);
    }
  };

  const uploadedCount = files.filter((f) => f.file_origin !== 'sample' && f.is_active !== false).length;
  const sampleCount = files.filter((f) => f.file_origin === 'sample' && f.is_active !== false).length;
  const archivedCount = files.filter((f) => f.is_active === false).length;

  const filteredLocalFiles = useMemo(() => {
    if (originFilter === 'uploaded') return files.filter((f) => f.file_origin !== 'sample' && f.is_active !== false);
    if (originFilter === 'sample') return files.filter((f) => f.file_origin === 'sample' && f.is_active !== false);
    if (originFilter === 'archived') return files.filter((f) => f.is_active === false);
    return files;
  }, [files, originFilter]);

  const totalFiles = serverTotal !== null ? serverTotal : filteredLocalFiles.length;
  const filesTotalPages = serverTotalPages !== null ? serverTotalPages : Math.max(1, Math.ceil(totalFiles / filesPageSize));
  const displayedFiles =
    serverFiles !== null
      ? serverFiles
      : filteredLocalFiles.slice((filesPage - 1) * filesPageSize, filesPage * filesPageSize);
  const [confirmedGst, setConfirmedGst] = useState<GstBasis>('unknown');
  const [selectedSheet, setSelectedSheet] = useState('');
  const [setActiveOnConfirm, setSetActiveOnConfirm] = useState(true);

  const fileInputRef = useRef<HTMLInputElement>(null);

  // Dynamic authorities for currently selected state
  const stateAuthorities = useMemo(() => {
    if (!confirmedState) return [];
    return getAuthoritiesByState(confirmedState);
  }, [confirmedState]);

  const handleFileProcess = async (fileObj: File) => {
    setDuplicateNotice(null);
    setExtractError(null);
    setIdentityConflict(null);
    setResolvedRevisionTargets({});
    const res = await onUploadFile(fileObj);
    if (!res) return;

    if (res.is_duplicate) {
      setDuplicateNotice({
        message: res.message || 'Identical file content already uploaded. Duplicate extraction skipped.',
        filename: res.file.filename,
        fingerprint: res.file.content_fingerprint,
        duplicateScope: res.duplicate_scope,
        canAttachExisting: Boolean(res.can_attach_existing),
        sourceComparisonId: res.source_comparison_id || null,
        sourceComparisonName: res.source_comparison_name || null,
        isArchivedDuplicate: Boolean(res.is_archived_duplicate),
        existingFileId: res.file.id,
      });
      return;
    }

    setSelectedFileForModal(res);
    setConfirmedState(res.file.detected_state || '');
    setConfirmedAuthority(res.file.authority_code || '');
    setConfirmedYear(res.file.sor_year || '');
    setConfirmedDiscipline(res.file.discipline || 'Civil');
    setConfirmedDocTitle(res.file.document_title || res.file.filename.replace(/\.[^/.]+$/, ''));
    setConfirmedTenderRef(res.file.tender_reference || '');
    setUploadType('new_document');
    setTargetRevisionDocKey(res.candidate_revisions && res.candidate_revisions[0]?.document_key || '');
    setConfirmedGst(res.file.gst_basis);
    setSelectedSheet(res.file.selected_sheet || '');
    setSetActiveOnConfirm(true);

    const matchesKnownAuth = stateAuthorities.some(
      (a) => a.authority_code === res.file.authority_code
    );
    setIsCustomAuth(!matchesKnownAuth && Boolean(res.file.authority_code));
  };

  const handleFileDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      await handleFileProcess(e.dataTransfer.files[0]);
    }
  };

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      await handleFileProcess(e.target.files[0]);
    }
  };

  const handleConfirmExtraction = async (options?: { confirmIndependent?: boolean }) => {
    if (!selectedFileForModal || !confirmedState.trim() || isConfirming) return;
    setIsConfirming(true);
    setExtractError(null);
    try {
      await onConfirmFile({
        file_id: selectedFileForModal.file.id,
        state_name: confirmedState.trim(),
        authority_code: confirmedAuthority.trim() || undefined,
        sor_year: confirmedYear.trim() || undefined,
        discipline: confirmedDiscipline,
        document_title: confirmedDocTitle.trim() || undefined,
        tender_reference: confirmedTenderRef.trim() || undefined,
        upload_type: uploadType,
        target_revision_doc_key: uploadType === 'revision' ? targetRevisionDocKey : undefined,
        confirm_independent: Boolean(options?.confirmIndependent),
        gst_basis: confirmedGst,
        selected_sheet: selectedSheet || selectedFileForModal.file.selected_sheet || '',
        set_active: setActiveOnConfirm,
      });
      setIdentityConflict(null);
      setResolvedRevisionTargets({});
      setSelectedFileForModal(null);
      await fetchPaginatedFiles(filesPage, filesPageSize);
    } catch (err: any) {
      if (err?.code === 'DOCUMENT_IDENTITY_CONFLICT') {
        setIdentityConflict({
          message: err.message,
          documentKey: err.document_key,
          conflictingFile: err.conflicting_file,
        });
        setExtractError(null);
      } else {
        setIdentityConflict(null);
        setExtractError(err.message || 'Database persistence failed. Please retry.');
      }
    } finally {
      setIsConfirming(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Duplicate Notice Banner */}
      {duplicateNotice && (
        <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 flex items-start justify-between space-x-3 text-amber-900 dark:text-amber-200 text-xs shadow-sm animate-in fade-in">
          <div className="flex items-start space-x-2.5">
            <AlertCircle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">
                {duplicateNotice.isArchivedDuplicate ? 'Archived Workbook Detected' : 'Duplicate Upload Prevented'}
              </p>
              <p className="mt-0.5">{duplicateNotice.message}</p>
              {duplicateNotice.fingerprint && (
                <p className="font-mono text-[10px] text-amber-700 dark:text-amber-300 mt-1">
                  SHA-256: {duplicateNotice.fingerprint}
                </p>
              )}
              {duplicateNotice.canAttachExisting && duplicateNotice.existingFileId && onAttachHistoricalFile && !isReadOnly && (
                <button
                  type="button"
                  disabled={attachingFileId === duplicateNotice.existingFileId}
                  onClick={async () => {
                    if (!duplicateNotice.existingFileId) return;
                    setAttachingFileId(duplicateNotice.existingFileId);
                    setFileActionError(null);
                    try {
                      await onAttachHistoricalFile(
                        duplicateNotice.existingFileId,
                        duplicateNotice.sourceComparisonId,
                      );
                      setDuplicateNotice(null);
                      await fetchPaginatedFiles(filesPage, filesPageSize, originFilter);
                    } catch (err: any) {
                      setFileActionError(err?.message || 'Failed to reuse workbook in comparison');
                    } finally {
                      setAttachingFileId(null);
                    }
                  }}
                  className="mt-2 mr-2 inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold shadow-sm"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>
                    {attachingFileId === duplicateNotice.existingFileId
                      ? 'Attaching...'
                      : 'Attach Historical File to This Comparison'}
                  </span>
                </button>
              )}
              {duplicateNotice.isArchivedDuplicate && duplicateNotice.existingFileId && onRestoreFile && !isReadOnly && (
                <button
                  type="button"
                  disabled={restoringFileId === duplicateNotice.existingFileId}
                  onClick={async () => {
                    if (!duplicateNotice.existingFileId) return;
                    setRestoringFileId(duplicateNotice.existingFileId);
                    setFileActionError(null);
                    try {
                      await onRestoreFile(duplicateNotice.existingFileId);
                      setDuplicateNotice(null);
                      await fetchPaginatedFiles(filesPage, filesPageSize, originFilter);
                    } catch (err: any) {
                      setFileActionError(err?.message || 'Failed to restore archived file');
                    } finally {
                      setRestoringFileId(null);
                    }
                  }}
                  className="mt-2 inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold shadow-sm"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Restore Archived File</span>
                </button>
              )}
            </div>
          </div>
          <button
            onClick={() => setDuplicateNotice(null)}
            className="text-amber-600 dark:text-amber-400 hover:text-amber-900 dark:hover:text-amber-100 p-1"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {fileActionError && (
        <div className="p-3.5 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 flex items-center justify-between text-rose-800 dark:text-rose-200 text-xs">
          <div className="flex items-center space-x-2">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{fileActionError}</span>
          </div>
          <button onClick={() => setFileActionError(null)} className="p-1 hover:text-rose-950">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Upload Drop Zone & Historical Reuse Controls */}
      <div className="space-y-3">
        <div
          onDragOver={(e) => {
            if (isReadOnly) return;
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => {
            if (isReadOnly) {
              e.preventDefault();
              return;
            }
            handleFileDrop(e);
          }}
          onClick={() => {
            if (!isReadOnly) fileInputRef.current?.click();
          }}
          className={`border-2 border-dashed rounded-2xl p-8 text-center transition-all duration-200 ${
            isReadOnly
              ? 'border-slate-200 dark:border-slate-800 bg-slate-100/60 dark:bg-slate-900/20 opacity-60 cursor-not-allowed'
              : isDragging
                ? 'border-indigo-500 bg-indigo-50/50 dark:bg-indigo-950/20 cursor-pointer'
                : 'border-slate-300 dark:border-slate-700 hover:border-indigo-400 dark:hover:border-indigo-600 bg-slate-50/50 dark:bg-slate-900/40 cursor-pointer'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept=".xlsx,.xls"
            disabled={isReadOnly}
            onChange={handleFileSelect}
            className="hidden"
          />

          <div className="flex flex-col items-center justify-center space-y-3">
            <div className="w-14 h-14 rounded-2xl bg-white dark:bg-slate-800 shadow-sm flex items-center justify-center text-indigo-600 dark:text-indigo-400 border border-slate-200 dark:border-slate-700">
              {isLoading ? <Loader2 className="w-7 h-7 animate-spin" /> : <Upload className="w-7 h-7" />}
            </div>
            <div>
              <p className="text-sm font-semibold text-slate-800 dark:text-slate-200">
                {isReadOnly
                  ? 'Workspace is read-only. Reopen it or create a New Comparison to upload workbooks.'
                  : 'Click to select or drag & drop Government BOQ / SOR Excel file (.xlsx, .xls)'}
              </p>
              <p className="text-xs text-slate-400 dark:text-slate-500 mt-0.5">
                Features binary SHA-256 fingerprinting, comparison-isolated extraction, and multi-state department detection.
              </p>
            </div>
          </div>
        </div>

        {onAttachHistoricalFile && !isReadOnly && (
          <div className="flex items-center justify-between px-4 py-2.5 rounded-xl bg-indigo-50/50 dark:bg-indigo-950/20 border border-indigo-200/70 dark:border-indigo-900/50 text-xs">
            <span className="text-slate-600 dark:text-slate-300">
              Need an already-uploaded historical SOR workbook? Historical files stay isolated unless you explicitly select one.
            </span>
            <button
              type="button"
              onClick={loadHistoricalCandidates}
              className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-lg bg-white dark:bg-slate-800 border border-indigo-200 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300 font-semibold hover:bg-indigo-50 cursor-pointer shrink-0 ml-3"
            >
              <Layers className="w-3.5 h-3.5" />
              <span>Reuse Historical Workbook</span>
            </button>
          </div>
        )}
      </div>

      {/* Empty Comparison State */}
      {files.length === 0 && totalFiles === 0 && (
        <div className="border border-slate-200 dark:border-slate-800 rounded-2xl p-10 text-center bg-white dark:bg-[#0b1426] space-y-2">
          <FileSpreadsheet className="w-8 h-8 text-slate-300 mx-auto" />
          <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">Fresh Empty Comparison Workspace</p>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
            0 workbooks are attached to this comparison. Upload two or more state SOR workbooks above, or explicitly select a historical workbook to begin.
          </p>
        </div>
      )}

      {/* Historical Workbook Reuse Selection Modal */}
      {showHistoricalModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#0b1426] rounded-2xl border border-slate-200 dark:border-slate-800 max-w-2xl w-full p-6 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">Select Historical Workbook to Reuse</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Associates existing extracted items with this comparison without duplicating physical extraction records or leaking prior matching decisions.
                </p>
              </div>
              <button onClick={() => setShowHistoricalModal(false)} className="p-1 text-slate-400 hover:text-slate-600">
                <X className="w-4 h-4" />
              </button>
            </div>
            {isLoadingHistorical ? (
              <div className="py-8 text-center text-xs text-slate-400">Loading historical workbooks...</div>
            ) : historicalCandidates.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-400">No unattached historical workbooks available to reuse.</div>
            ) : (
              <div className="max-h-80 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl">
                {historicalCandidates.map((cand) => (
                  <div key={cand.file.id} className="p-3.5 flex items-center justify-between gap-3 text-xs">
                    <div className="min-w-0">
                      <p className="font-bold text-slate-900 dark:text-white truncate">{cand.file.filename}</p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        State: <span className="font-semibold">{cand.file.state_name || '—'}</span> • Authority:{' '}
                        <span className="font-semibold">{cand.file.authority_code || '—'}</span> •{' '}
                        {cand.file.extracted_items_count} items
                      </p>
                      <p className="text-[11px] text-indigo-600 dark:text-indigo-400 mt-0.5">
                        Source: {cand.source_comparison_name || 'Historical Library'} • Uploaded{' '}
                        {new Date(cand.added_at || cand.file.created_at).toLocaleDateString()}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={attachingFileId === cand.file.id}
                      onClick={async () => {
                        if (!onAttachHistoricalFile) return;
                        setAttachingFileId(cand.file.id);
                        try {
                          await onAttachHistoricalFile(cand.file.id, cand.source_comparison_id);
                          setHistoricalCandidates((prev) => prev.filter((x) => x.file.id !== cand.file.id));
                          await fetchPaginatedFiles(filesPage, filesPageSize, originFilter);
                        } finally {
                          setAttachingFileId(null);
                        }
                      }}
                      className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold shrink-0 disabled:opacity-50"
                    >
                      {attachingFileId === cand.file.id ? 'Attaching...' : 'Select & Attach'}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Uploaded Files Table */}
      {(files.length > 0 || totalFiles > 0) && (
        <div className="border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden bg-white dark:bg-[#0b1426] shadow-sm">
          <div className="p-4 border-b border-slate-100 dark:border-slate-800 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center space-x-2">
                  <FileSpreadsheet className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                  <span>BOQ &amp; SOR Workbooks ({totalFiles})</span>
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Business uploads, seeded reference samples, and archived versions are tracked separately with reversible archive controls.
                </p>
              </div>
              {totalFiles > 10 && (
                <div className="flex items-center space-x-3 text-xs text-slate-600 dark:text-slate-400">
                  <div className="flex items-center space-x-1">
                    <span>Page size:</span>
                    <select
                      value={filesPageSize}
                      onChange={(e) => {
                        setFilesPageSize(Number(e.target.value));
                        setFilesPage(1);
                      }}
                      className="px-2 py-0.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 font-medium"
                    >
                      <option value={10}>10</option>
                      <option value={25}>25</option>
                      <option value={50}>50</option>
                    </select>
                  </div>
                  <div className="flex items-center space-x-1">
                    <button
                      onClick={() => setFilesPage((p) => Math.max(1, p - 1))}
                      disabled={filesPage <= 1}
                      className="px-2 py-0.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 disabled:opacity-40"
                    >
                      Prev
                    </button>
                    <span className="font-semibold text-slate-800 dark:text-slate-200">
                      {filesPage} / {filesTotalPages}
                    </span>
                    <button
                      onClick={() => setFilesPage((p) => Math.min(filesTotalPages, p + 1))}
                      disabled={filesPage >= filesTotalPages}
                      className="px-2 py-0.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 disabled:opacity-40"
                    >
                      Next
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Origin & Lifecycle Filter Pills */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {[
                  { id: 'all' as const, label: `All Files (${files.length})` },
                  { id: 'uploaded' as const, label: `Business Uploads (${uploadedCount})` },
                  { id: 'sample' as const, label: `Sample / Baseline (${sampleCount})` },
                  { id: 'archived' as const, label: `Archived & Inactive (${archivedCount})` },
                ].map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => {
                      setOriginFilter(tab.id);
                      setFilesPage(1);
                    }}
                    className={`px-3 py-1 rounded-lg text-[11px] font-semibold transition-all border ${
                      originFilter === tab.id
                        ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                        : 'bg-slate-50 dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
              {sampleCount > 0 && (
                <span className="text-[11px] text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 px-2.5 py-1 rounded-lg">
                  {sampleCount} Sample / Baseline file(s) active — archive any sample if you only want your own uploads compared.
                </span>
              )}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-900/70 border-b border-slate-200 dark:border-slate-800 text-[11px] uppercase tracking-wider text-slate-400 font-mono">
                <tr>
                  <th className="p-3.5">File & Fingerprint</th>
                  <th className="p-3.5">State Group</th>
                  <th className="p-3.5">Authority / Year</th>
                  <th className="p-3.5">Version & Role</th>
                  <th className="p-3.5">Active Sheet</th>
                  <th className="p-3.5">GST</th>
                  <th className="p-3.5">Items</th>
                  <th className="p-3.5">Skipped</th>
                  <th className="p-3.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60 text-slate-700 dark:text-slate-300">
                {displayedFiles.map((f) => (
                  <tr key={f.id} className="hover:bg-slate-50/50 dark:hover:bg-slate-900/30">
                    <td className="p-3.5">
                      <div className="font-medium text-slate-900 dark:text-white flex items-center space-x-2">
                        <FileSpreadsheet className="w-4 h-4 text-indigo-500 shrink-0" />
                        <span className="truncate max-w-[200px]" title={f.filename}>
                          {f.filename}
                        </span>
                        {f.file_origin === 'sample' ? (
                          <span
                            className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800 shrink-0"
                            title="Seeded baseline reference file"
                          >
                            Sample / Demo
                          </span>
                        ) : (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 border border-sky-200 dark:border-sky-800 shrink-0">
                            Uploaded
                          </span>
                        )}
                      </div>
                      {f.content_fingerprint && (
                        <div
                          className="text-[10px] font-mono text-slate-400 mt-0.5"
                          title={`SHA-256: ${f.content_fingerprint}`}
                        >
                          SHA: {f.content_fingerprint.slice(0, 10)}...
                        </div>
                      )}
                    </td>
                    <td className="p-3.5">
                      {f.state_confirmed && f.state_name ? (
                        <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
                          {f.state_name}
                        </span>
                      ) : (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-400 border border-amber-200 dark:border-amber-800">
                          Pending: {f.detected_state || 'Unidentified'}
                        </span>
                      )}
                    </td>
                    <td className="p-3.5 font-mono text-[11px]">
                      {f.authority_code || '—'} {f.sor_year ? `(${f.sor_year})` : ''}
                    </td>
                    <td className="p-3.5">
                      <div className="flex items-center space-x-1.5">
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                          v{f.version_number || 1}
                        </span>
                        {f.is_active !== false ? (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                            Active
                          </span>
                        ) : f.archive_state === 'superseded_version' ? (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400">
                            Superseded
                          </span>
                        ) : (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800">
                            Archived
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="p-3.5 font-mono text-[11px] text-slate-600 dark:text-slate-400">
                      {f.selected_sheet || '—'}
                    </td>
                    <td className="p-3.5">
                      <span className="px-2 py-0.5 rounded text-[10px] font-mono uppercase bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                        {f.gst_basis}
                      </span>
                    </td>
                    <td className="p-3.5 font-bold font-mono text-emerald-600 dark:text-emerald-400">
                      {f.status === 'extracted' ? f.extracted_items_count : '—'}
                    </td>
                    <td className="p-3.5">
                      {f.status === 'extracted' ? (
                        <button
                          onClick={() => onViewSkipped(f)}
                          className="inline-flex items-center space-x-1 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 font-mono underline cursor-pointer"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>{f.skipped_rows_count}</span>
                        </button>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="p-3.5 text-right space-x-1.5 whitespace-nowrap">
                      {f.status === 'pending_confirmation' ? (
                        <button
                          onClick={() => {
                            setSelectedFileForModal({ file: f, sheets: [] });
                            setConfirmedState(f.detected_state || '');
                            setConfirmedAuthority(f.authority_code || '');
                            setConfirmedYear(f.sor_year || '');
                            setConfirmedGst(f.gst_basis);
                            setSelectedSheet(f.selected_sheet || '');
                            setSetActiveOnConfirm(true);
                          }}
                          className="px-3 py-1.5 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-500 text-white transition-all shadow-sm"
                        >
                          Confirm &amp; Extract
                        </button>
                      ) : f.is_active === false ? (
                        <div className="inline-flex items-center space-x-1.5">
                          {f.archive_state === 'superseded_version' && onSetActiveVersion ? (
                            <button
                              type="button"
                              onClick={() => onSetActiveVersion(f.id)}
                              className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 border border-indigo-200 dark:border-indigo-800"
                              title="Designate this version as active for comparison"
                            >
                              Set Active
                            </button>
                          ) : onRestoreFile ? (
                            <button
                              type="button"
                              disabled={restoringFileId === f.id}
                              onClick={async () => {
                                setRestoringFileId(f.id);
                                setFileActionError(null);
                                try {
                                  await onRestoreFile(f.id);
                                  await fetchPaginatedFiles(filesPage, filesPageSize, originFilter);
                                } catch (err: any) {
                                  if (err?.code === 'ACTIVE_VERSION_EXISTS') {
                                    const ok = window.confirm(
                                      `${err.message}\n\nReplace the currently active version with this file?`,
                                    );
                                    if (ok) {
                                      await onRestoreFile(f.id, true);
                                      await fetchPaginatedFiles(filesPage, filesPageSize, originFilter);
                                    }
                                  } else {
                                    setFileActionError(err?.message || 'Failed to restore file');
                                  }
                                } finally {
                                  setRestoringFileId(null);
                                }
                              }}
                              className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 border border-emerald-200 dark:border-emerald-800 disabled:opacity-50"
                              title="Restore this workbook into active comparisons"
                            >
                              <RotateCcw className="w-3 h-3" />
                              <span>{restoringFileId === f.id ? 'Restoring...' : 'Restore'}</span>
                            </button>
                          ) : null}
                        </div>
                      ) : (
                        <div className="inline-flex items-center space-x-2">
                          <span className="text-xs text-emerald-600 dark:text-emerald-400 font-semibold inline-flex items-center space-x-1">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Ready</span>
                          </span>
                          {onArchiveFile && (
                            <button
                              type="button"
                              onClick={() => {
                                setFileActionError(null);
                                setArchiveReason('');
                                setFileToArchive(f);
                              }}
                              className="inline-flex items-center space-x-1 px-2 py-1 rounded-lg text-[11px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-rose-50 hover:text-rose-700 dark:hover:bg-rose-950/50 dark:hover:text-rose-300 border border-slate-200 dark:border-slate-700 transition-colors"
                              title="Archive / remove this workbook from active comparisons (reversible)"
                            >
                              <Archive className="w-3 h-3" />
                              <span>Archive</span>
                            </button>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {totalFiles > 10 && (
            <div className="p-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs text-slate-500">
              <div>
                Showing {(filesPage - 1) * filesPageSize + 1} to {Math.min(filesPage * filesPageSize, totalFiles)} of {totalFiles} files
              </div>
              <div className="flex items-center space-x-1">
                <button
                  onClick={() => setFilesPage((p) => Math.max(1, p - 1))}
                  disabled={filesPage <= 1}
                  className="px-2 py-0.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 disabled:opacity-40"
                >
                  Prev
                </button>
                <span className="font-semibold text-slate-700 dark:text-slate-300">
                  {filesPage} / {filesTotalPages}
                </span>
                <button
                  onClick={() => setFilesPage((p) => Math.min(filesTotalPages, p + 1))}
                  disabled={filesPage >= filesTotalPages}
                  className="px-2 py-0.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Confirmation & Metadata Review Modal */}
      {selectedFileForModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-white dark:bg-[#0b1426] border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-xl p-6 shadow-2xl space-y-5 max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center space-x-2">
                  <Building className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                  <span>Review Metadata & Extraction Settings</span>
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  {selectedFileForModal.file.filename}
                </p>
                {selectedFileForModal.file.content_fingerprint && (
                  <p className="font-mono text-[10px] text-slate-400 mt-0.5">
                    SHA-256: {selectedFileForModal.file.content_fingerprint}
                  </p>
                )}
              </div>
            </div>

            <div className="space-y-4 text-xs">
              {/* State Input with All 28 Indian States + 8 UTs */}
              <div>
                <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">
                  State / Authority Jurisdiction *
                </label>
                <select
                  value={confirmedState}
                  onChange={(e) => {
                    setConfirmedState(e.target.value);
                    setConfirmedAuthority('');
                    setIsCustomAuth(false);
                    setIdentityConflict(null);
                  }}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white font-medium"
                >
                  <option value="">-- Select State or Central Scope --</option>
                  {ALL_INDIAN_STATES_AND_UTS.map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                </select>
                <p className="text-[11px] text-slate-400 mt-1">
                  Detected: <strong className="text-slate-600 dark:text-slate-300">{selectedFileForModal.file.detected_state || 'Unknown'}</strong> (Confidence: {selectedFileForModal.file.detection_confidence})
                </p>
              </div>

              {/* Dynamic Authority Selector */}
              <div>
                <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">
                  Government Authority / Department
                </label>
                {stateAuthorities.length > 0 && !isCustomAuth ? (
                  <div className="space-y-1.5">
                    <select
                      value={confirmedAuthority}
                      onChange={(e) => {
                        if (e.target.value === '__CUSTOM__') {
                          setIsCustomAuth(true);
                          setConfirmedAuthority('');
                        } else {
                          setConfirmedAuthority(e.target.value);
                        }
                        setIdentityConflict(null);
                      }}
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white font-medium"
                    >
                      <option value="">-- Select Authority ({stateAuthorities.length} recognized) --</option>
                      {stateAuthorities.map((a) => (
                        <option key={a.authority_code} value={a.authority_code}>
                          {a.authority_code} — {a.authority_name}
                        </option>
                      ))}
                      <option value="__CUSTOM__">+ Other / Custom Authority Code...</option>
                    </select>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={confirmedAuthority}
                        onChange={(e) => {
                          setConfirmedAuthority(e.target.value);
                          setIdentityConflict(null);
                        }}
                        placeholder="e.g. UPJN, MJP, GWSSB, CPWD"
                        className="flex-1 px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white font-mono uppercase"
                      />
                      {stateAuthorities.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setIsCustomAuth(false)}
                          className="px-3 py-1.5 text-xs text-indigo-600 hover:text-indigo-800"
                        >
                          Choose from list
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* SOR Year */}
              <div>
                <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">
                  SOR / Schedule Year
                </label>
                <input
                  type="text"
                  value={confirmedYear}
                  onChange={(e) => {
                    setConfirmedYear(e.target.value);
                    setIdentityConflict(null);
                  }}
                  placeholder="e.g. 2023, 2024, 2023-24"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white font-mono"
                />
              </div>

              {/* Discipline & Work Category */}
              <div>
                <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">
                  Discipline / Work Category *
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {(['Civil', 'Electrical', 'Mechanical', 'Plumbing', 'General', 'Other'] as DocumentDiscipline[]).map((disc) => (
                    <button
                      key={disc}
                      type="button"
                      onClick={() => {
                        setConfirmedDiscipline(disc);
                        setIdentityConflict(null);
                      }}
                      className={`px-2.5 py-1.5 rounded-xl border text-center font-medium transition-all ${
                        confirmedDiscipline === disc
                          ? 'border-indigo-600 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 font-bold'
                          : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      {disc}
                    </button>
                  ))}
                </div>
              </div>

              {/* Document Title & Tender Reference */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">
                    Document / Schedule Title
                  </label>
                  <input
                    type="text"
                    value={confirmedDocTitle}
                    onChange={(e) => {
                      setConfirmedDocTitle(e.target.value);
                      setIdentityConflict(null);
                    }}
                    placeholder="e.g. Civil Works SOR, DLB Working"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">
                    Tender / Package Reference (if applicable)
                  </label>
                  <input
                    type="text"
                    value={confirmedTenderRef}
                    onChange={(e) => {
                      setConfirmedTenderRef(e.target.value);
                      setIdentityConflict(null);
                    }}
                    placeholder="e.g. PKG-01, NIT-45, Zone-2"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white font-mono"
                  />
                </div>
              </div>

              {/* Logical Document Designation: Independent Document vs Revision */}
              <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/40 space-y-2">
                <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">
                  Document Identity Designation *
                </label>
                <div className="flex gap-4">
                  <label className="flex items-center space-x-2 cursor-pointer">
                    <input
                      type="radio"
                      name="upload-type"
                      value="new_document"
                      checked={uploadType === 'new_document'}
                      onChange={() => {
                        setUploadType('new_document');
                        setIdentityConflict(null);
                      }}
                      className="text-indigo-600 focus:ring-indigo-500 h-4 w-4"
                    />
                    <span className="font-semibold text-slate-800 dark:text-slate-200">New Independent Document</span>
                  </label>
                  <label className="flex items-center space-x-2 cursor-pointer">
                    <input
                      type="radio"
                      name="upload-type"
                      value="revision"
                      checked={uploadType === 'revision'}
                      onChange={() => {
                        setUploadType('revision');
                        setIdentityConflict(null);
                      }}
                      className="text-indigo-600 focus:ring-indigo-500 h-4 w-4"
                    />
                    <span className="font-semibold text-slate-800 dark:text-slate-200">Revision / Version of Existing Document</span>
                  </label>
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {uploadType === 'new_document'
                    ? 'This document will be stored as an independent rate master and will never deactivate existing documents. If another active document shares the exact same identity, you will be prompted to confirm or disambiguate.'
                    : 'This document represents an updated version of an existing schedule and will participate in version switching.'}
                </p>

                {uploadType === 'revision' && (
                  <div className="mt-2 pt-2 border-t border-slate-200 dark:border-slate-700">
                    <label className="font-medium text-slate-700 dark:text-slate-300 block mb-1">
                      Select Target Document Identity to Revise:
                    </label>
                    <select
                      value={targetRevisionDocKey}
                      onChange={(e) => setTargetRevisionDocKey(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl border border-indigo-300 dark:border-indigo-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white font-mono text-[11px]"
                    >
                      <option value="">-- Choose Target Document to Revise --</option>
                      {Array.from(
                        new Set([
                          ...files.filter((f) => f.state_confirmed).map((f) => f.document_key),
                          ...(serverFiles || []).filter((f) => f.state_confirmed).map((f) => f.document_key),
                          ...(selectedFileForModal?.candidate_revisions || []).map((c: any) => c.document_key),
                          ...(targetRevisionDocKey ? [targetRevisionDocKey] : []),
                          ...(identityConflict?.documentKey ? [identityConflict.documentKey] : []),
                        ]),
                      )
                        .filter((dk): dk is string => Boolean(dk))
                        .map((dk) => {
                          const allKnownFiles = [...files, ...(serverFiles || [])];
                          const knownFile =
                            allKnownFiles.find(
                              (f) => f.state_confirmed && f.document_key === dk && f.is_active !== false,
                            ) ||
                            allKnownFiles.find((f) => f.state_confirmed && f.document_key === dk);
                          const candidateMatch = (selectedFileForModal?.candidate_revisions || []).find(
                            (c: any) => c.document_key === dk,
                          );
                          const meta =
                            knownFile ||
                            candidateMatch ||
                            resolvedRevisionTargets[dk] ||
                            (identityConflict && identityConflict.documentKey === dk
                              ? identityConflict.conflictingFile
                              : undefined);
                          const label = meta
                            ? `${meta.document_title || meta.filename}${meta.version_number ? ` (v${meta.version_number})` : ''} — ${dk}`
                            : dk;
                          return (
                            <option key={dk} value={dk}>
                              {label}
                            </option>
                          );
                        })}
                    </select>
                  </div>
                )}
              </div>

              {/* Sheet Selection */}
              {selectedFileForModal.sheets.length > 0 && (
                <div>
                  <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">
                    Select Data Sheet (Auto-ranked by score)
                  </label>
                  <select
                    value={selectedSheet}
                    onChange={(e) => setSelectedSheet(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white font-mono"
                  >
                    {selectedFileForModal.sheets.map((s) => (
                      <option key={s.sheetName} value={s.sheetName}>
                        {s.sheetName} {s.isRecommended ? '⭐ (Recommended BOQ)' : `(${s.reason})`}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* GST Basis */}
              <div>
                <label className="font-bold text-slate-700 dark:text-slate-300 block mb-1">
                  Rate GST Basis
                </label>
                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() => setConfirmedGst('ex_gst')}
                    className={`px-2.5 py-2 rounded-xl border text-center font-semibold transition-all ${
                      confirmedGst === 'ex_gst'
                        ? 'border-indigo-600 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300'
                        : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    Ex-GST
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmedGst('incl_gst')}
                    className={`px-2.5 py-2 rounded-xl border text-center font-semibold transition-all ${
                      confirmedGst === 'incl_gst'
                        ? 'border-indigo-600 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300'
                        : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    Incl-GST
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmedGst('unknown')}
                    className={`px-2.5 py-2 rounded-xl border text-center font-semibold transition-all ${
                      confirmedGst === 'unknown'
                        ? 'border-amber-600 bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300'
                        : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    Unknown
                  </button>
                </div>
                {confirmedGst === 'unknown' && (
                  <p className="text-[11px] text-amber-600 dark:text-amber-400 mt-1">
                    Files with unknown GST basis are excluded from rate comparison until confirmed as Ex-GST or Incl-GST.
                  </p>
                )}
              </div>

              {/* Version Designation Option */}
              <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center space-x-2">
                <input
                  type="checkbox"
                  id="set-active-version-checkbox"
                  checked={setActiveOnConfirm}
                  onChange={(e) => setSetActiveOnConfirm(e.target.checked)}
                  disabled={isConfirming}
                  className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 h-4 w-4"
                />
                <label
                  htmlFor="set-active-version-checkbox"
                  className="text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer"
                >
                  Set as Active Version for comparison (supersedes older versions of this schedule)
                </label>
              </div>

              {/* Document Identity Conflict (HTTP 409) Resolution Panel */}
              {identityConflict && (
                <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700 space-y-2.5 text-amber-950 dark:text-amber-100 text-xs animate-in fade-in">
                  <div className="flex items-start space-x-2.5">
                    <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <p className="font-bold">Document Identity Conflict Detected</p>
                      <p className="text-[11px] leading-relaxed">{identityConflict.message}</p>
                      {identityConflict.conflictingFile && (
                        <p className="font-mono text-[10px] text-amber-800 dark:text-amber-300">
                          Existing Active: {identityConflict.conflictingFile.filename} (v{identityConflict.conflictingFile.version_number}
                          {identityConflict.conflictingFile.document_title ? ` — ${identityConflict.conflictingFile.document_title}` : ''})
                        </p>
                      )}
                      {identityConflict.documentKey && (
                        <p className="font-mono text-[10px] text-amber-700 dark:text-amber-400 break-all">
                          Key: {identityConflict.documentKey}
                        </p>
                      )}
                      <p className="text-[11px] text-amber-800 dark:text-amber-300">
                        You can edit the Document Title or Tender Reference above, confirm below to store this as its own independent series, switch to Revision, or Cancel without changing existing records.
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2 pt-1">
                    <button
                      type="button"
                      disabled={isConfirming}
                      onClick={() => handleConfirmExtraction({ confirmIndependent: true })}
                      className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white font-semibold text-[11px] transition-colors cursor-pointer"
                    >
                      Confirm as Independent Document
                    </button>
                    {identityConflict.documentKey && (
                      <button
                        type="button"
                        disabled={isConfirming}
                        onClick={() => {
                          const targetKey = identityConflict.documentKey || '';
                          if (targetKey && identityConflict.conflictingFile) {
                            setResolvedRevisionTargets((prev) => ({
                              ...prev,
                              [targetKey]: {
                                filename: identityConflict.conflictingFile!.filename,
                                document_title: identityConflict.conflictingFile!.document_title,
                                version_number: identityConflict.conflictingFile!.version_number,
                              },
                            }));
                          }
                          setUploadType('revision');
                          setTargetRevisionDocKey(targetKey);
                          setIdentityConflict(null);
                        }}
                        className="px-3 py-1.5 rounded-lg border border-indigo-400 dark:border-indigo-600 bg-white dark:bg-slate-900 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 disabled:opacity-50 text-indigo-700 dark:text-indigo-300 font-semibold text-[11px] transition-colors cursor-pointer"
                      >
                        Switch to Revision of This Document
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Extraction / Persistence Error Banner */}
              {extractError && (
                <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 flex items-start space-x-2.5 text-rose-800 dark:text-rose-300 text-xs animate-in fade-in">
                  <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-bold">Persistence Failed</p>
                    <p className="mt-0.5">{extractError}</p>
                    <p className="mt-1 text-[11px] text-rose-600/80 dark:text-rose-400/80">
                      The file was not saved. Review your configuration or click &ldquo;Retry Extraction&rdquo;.
                    </p>
                  </div>
                </div>
              )}
            </div>

            <div className="flex justify-end space-x-3 pt-3 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => {
                  setSelectedFileForModal(null);
                  setIdentityConflict(null);
                  setResolvedRevisionTargets({});
                  setExtractError(null);
                }}
                disabled={isConfirming}
                className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => handleConfirmExtraction()}
                disabled={!confirmedState.trim() || isConfirming || (uploadType === 'revision' && !targetRevisionDocKey)}
                className="px-5 py-2 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-500 disabled:bg-indigo-400 text-white transition-all shadow-sm flex items-center space-x-1.5 cursor-pointer disabled:cursor-not-allowed"
              >
                {isConfirming ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Persisting to Database...</span>
                  </>
                ) : (
                  <>
                    <Check className="w-4 h-4" />
                    <span>{extractError ? 'Retry Extraction' : 'Confirm & Extract Items'}</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reversible Archive Confirmation Modal */}
      {fileToArchive && onArchiveFile && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-in fade-in duration-150">
          <div className="bg-white dark:bg-[#0b1426] border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-md p-6 shadow-2xl space-y-4">
            <div className="flex items-start justify-between">
              <div className="flex items-center space-x-2.5">
                <div className="w-9 h-9 rounded-xl bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 flex items-center justify-center">
                  <Archive className="w-4 h-4" />
                </div>
                <div>
                  <h4 className="text-sm font-bold text-slate-900 dark:text-white">Archive Workbook (Reversible)</h4>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Removes items from active comparisons without deleting source data.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setFileToArchive(null)}
                disabled={isArchiving}
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 text-xs space-y-1.5">
              <div className="flex justify-between">
                <span className="text-slate-500">Filename:</span>
                <span className="font-semibold text-slate-900 dark:text-white truncate max-w-[230px]" title={fileToArchive.filename}>
                  {fileToArchive.filename}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Origin:</span>
                <span className="font-medium text-slate-800 dark:text-slate-200">
                  {fileToArchive.file_origin === 'sample' ? 'Sample / Baseline Reference' : 'Business Upload'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">State / Authority:</span>
                <span className="font-medium text-slate-800 dark:text-slate-200">
                  {fileToArchive.state_name || '—'} / {fileToArchive.authority_code || '—'} (v{fileToArchive.version_number || 1})
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Impact:</span>
                <span className="font-semibold text-amber-700 dark:text-amber-300">
                  {fileToArchive.extracted_items_count} items ({fileToArchive.group_membership_count ?? 'related'} canonical groups) hidden
                </span>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                Reason (optional)
              </label>
              <input
                type="text"
                value={archiveReason}
                onChange={(e) => setArchiveReason(e.target.value)}
                placeholder="e.g. Incorrect sheet selected / Sample file hidden"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-800 dark:text-slate-200"
              />
            </div>

            <div className="flex justify-end space-x-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setFileToArchive(null)}
                disabled={isArchiving}
                className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isArchiving}
                onClick={async () => {
                  setIsArchiving(true);
                  setFileActionError(null);
                  try {
                    await onArchiveFile(fileToArchive.id, archiveReason.trim() || undefined);
                    setFileToArchive(null);
                    await fetchPaginatedFiles(filesPage, filesPageSize, originFilter);
                  } catch (err: any) {
                    setFileActionError(err?.message || 'Failed to archive workbook');
                    setFileToArchive(null);
                  } finally {
                    setIsArchiving(false);
                  }
                }}
                className="px-4 py-2 rounded-xl text-xs font-bold bg-rose-600 hover:bg-rose-500 text-white shadow-sm flex items-center space-x-1.5 disabled:opacity-50"
              >
                {isArchiving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Archive className="w-3.5 h-3.5" />}
                <span>{isArchiving ? 'Archiving...' : 'Confirm Archive'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
