export type PortalExecutionStatus =
  | 'success'
  | 'empty'
  | 'blocked_captcha'
  | 'blocked_geo'
  | 'blocked_access'
  | 'selector_mismatch'
  | 'http_error'
  | 'timeout'
  | 'network_error'
  | 'needs_manual_access'
  | 'skipped';

export type ScraperRunStatus =
  | 'running'
  | 'completed'
  | 'completed_with_warnings'
  | 'partial'
  | 'failed'
  | 'blocked_preview_guard';

export type TenderComputedStatus =
  | 'OPEN'
  | 'CLOSING_SOON'
  | 'EXPIRED'
  | 'UNKNOWN'
  | 'CANCELLED'
  | 'CLOSED';

export interface ScrapedTenderRecord {
  id: string;
  sr_no: string;
  tender_id: string;
  title: string;
  location: string;
  state: string;
  raw_state: string;
  amount_inr: number | null;
  value_cr: number | null;
  value_status?: 'extracted' | 'estimated_from_emd' | 'unknown';
  detail_fetch_status?: 'ok' | 'failed' | 'skipped';
  emd_cr?: number;
  emd_lakhs?: number;
  emd_raw?: string;
  is_estimated_from_emd?: boolean;
  pre_bid_date: string;
  due_date: string;
  department: string;
  type_of_work: string;
  sector: string;
  status: string;
  raw_status: string;
  document_link: string;
  detail_url?: string;
  summary_sheet: string;
  bidders: string[];
  bidders_count: number;
  l1_price_info: string;
  remarks: string;
}

export interface PortalScanResult {
  portalId: string;
  portalName: string;
  portalUrl: string;
  status: PortalExecutionStatus;
  httpStatus: number | null;
  formFound: boolean | null;
  captchaDetected: boolean;
  contentType: string | null;
  keywordsAttempted: number;
  recordsFound: number;
  detailFetchFailures: number;
  recordsFilteredOut: number;
  retryCount: number;
  durationMs: number;
  startedAt: string;
  completedAt: string;
  errorCode: string | null;
  errorMessage: string | null;
  partialResult: boolean;
  tenders: ScrapedTenderRecord[];
}

export interface PortalScanLogEntry {
  portal_id: string;
  portal_name: string;
  portal_url: string;
  status: PortalExecutionStatus;
  started_at: string;
  completed_at: string;
  duration_ms: number;
  keywords_attempted: number;
  records_found: number;
  records_inserted: number;
  records_updated: number;
  retry_count: number;
  http_status: number | null;
  error_code: string | null;
  error_message: string | null;
}

export interface ScraperWriteGuardResult {
  writeAllowed: boolean;
  dryRun: boolean;
  environment: string;
  projectRef: string | null;
  reason: string;
}

export interface ScraperRunSummary {
  runId: string;
  triggerType: 'manual' | 'scheduled';
  triggeredBy: string;
  status: ScraperRunStatus;
  startedAt: string;
  completedAt: string;
  totalPortals: number;
  attemptedPortals: number;
  successfulPortals: number;
  emptyPortals: number;
  failedPortals: number;
  blockedPortals: number;
  totalMatchesFound: number;
  recordsInserted: number;
  recordsUpdated: number;
  recordsSkipped: number;
  batchIndex: number;
  totalBatches: number;
  cursor: number;
  nextCursor: number | null;
  hasMore: boolean;
  writeGuard: ScraperWriteGuardResult;
  dbSyncError: string | null;
  errorSummary: string | null;
  portalResults: PortalScanResult[];
}

export interface PortalDescriptor {
  id: string;
  name: string;
  url: string;
  category: 'State' | 'UT' | 'Central' | 'PSU' | 'Department';
  adapter: 'gepnic' | 'rajasthan_shpp' | 'telangana' | 'nprocure' | 'manual';
  automated: boolean;
  accessNote?: string;
}

export interface CrawlOptions {
  minValueCr?: number;
  maxPerKw?: number;
  portalTimeoutMs?: number;
  requestTimeoutMs?: number;
  detailTimeoutMs?: number;
  maxRetries?: number;
  preserveUnknownValue?: boolean;
  signal?: AbortSignal;
  fetchFn?: typeof fetch;
}

export function slugifyPortalId(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}
