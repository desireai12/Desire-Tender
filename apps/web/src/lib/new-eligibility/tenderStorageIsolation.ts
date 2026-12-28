/**
 * DESIRE TENDER — PRIVATE STORAGE ISOLATION & DURABLE CHECKPOINT STORE (Phase D4)
 *
 * Enforces strict two-environment (Vercel Preview & Vercel Production) private Storage
 * isolation on the existing Supabase project (`udwjptggvaavoemuvjbm`) WITHOUT weakening
 * or modifying `databaseEnvironmentGuard.ts` or exposing Postgres DB access in Preview.
 *
 * Prefix Separation (Enforced Server-Side):
 *  - Vercel Production (`VERCEL_ENV === 'production'`): `uploads/<safeUserId>/...`
 *  - Vercel Preview / Local (`VERCEL_ENV !== 'production'`): `preview-uploads/<safeUserId>/...`
 *
 * RESIDUAL SECURITY RISK NOTE (Mandatory Audit Documentation):
 *  - Because Desire Tender uses custom session tokens (`desire_session_token`) rather than
 *    Supabase Auth JWTs, server-side signed upload URL creation, PDF download, and private
 *    checkpoint JSON persistence use `SUPABASE_SERVICE_ROLE_KEY` exclusively on the server.
 *  - Service-role credentials bypass Supabase Storage RLS. To mitigate this risk:
 *      1. The raw Supabase client is NEVER exported from this module.
 *      2. Only constrained `tender-documents` bucket operations are exposed (zero SQL `.from()` / `.rpc()`).
 *      3. Every operation requires an authenticated server session (`safeUserId`) and strictly
 *         validates both the environment prefix (`uploads/` vs `preview-uploads/`) AND user prefix
 *         (`<envPrefix>/<safeUserId>/`), rejecting cross-environment, cross-user, and `..` paths with 403.
 *      4. Service-role credentials are never returned to or accessible from browser bundles.
 */

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type {
  ExtractionCheckpointState,
  ExtractionCheckpointStore,
} from './extractionCheckpoint';

export const TENDER_STORAGE_BUCKET = 'tender-documents';
export const MAX_TENDER_PDF_BYTES_D4 = 35 * 1024 * 1024; // 35 MB hard ceiling
export const MAX_TENDER_PDF_PAGES_D4 = 1000; // 1,000-page hard ceiling

export type TenderStorageEnvironment = 'production' | 'preview';

export function resolveTenderStorageEnvironment(vercelEnvOverride?: string): TenderStorageEnvironment {
  const raw = String(
    vercelEnvOverride ??
      (typeof process !== 'undefined' && process.env ? process.env.VERCEL_ENV || '' : '')
  )
    .trim()
    .toLowerCase();
  return raw === 'production' ? 'production' : 'preview';
}

export function getStoragePrefixForEnvironment(env: TenderStorageEnvironment): 'uploads' | 'preview-uploads' {
  return env === 'production' ? 'uploads' : 'preview-uploads';
}

export function sanitizeStorageSegment(raw: string, fallback = ''): string {
  const cleaned = String(raw || '').replace(/[^a-zA-Z0-9._-]/g, '_').replace(/\.+/g, '.').trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') return fallback;
  return cleaned;
}

export function buildScopedUploadPath(params: {
  userId: string;
  filename: string;
  vercelEnv?: string;
  timestampMs?: number;
  nonce?: string;
}): string {
  const env = resolveTenderStorageEnvironment(params.vercelEnv);
  const envPrefix = getStoragePrefixForEnvironment(env);
  const safeUserId = sanitizeStorageSegment(params.userId, '');
  if (!safeUserId) {
    throw new Error('Authenticated employee_id is required to build a user-scoped upload path.');
  }
  const cleanFileName = sanitizeStorageSegment(params.filename || 'uploaded_document.pdf', 'uploaded_document.pdf');
  const ts = params.timestampMs ?? Date.now();
  const nonce = params.nonce ?? Math.random().toString(36).slice(2, 10);
  return `${envPrefix}/${safeUserId}/${ts}_${nonce}_${cleanFileName}`;
}

export function buildScopedCheckpointPath(params: {
  userId: string;
  jobId: string;
  vercelEnv?: string;
}): string {
  const env = resolveTenderStorageEnvironment(params.vercelEnv);
  const envPrefix = getStoragePrefixForEnvironment(env);
  const safeUserId = sanitizeStorageSegment(params.userId, '');
  if (!safeUserId) {
    throw new Error('Authenticated employee_id is required to build a user-scoped checkpoint path.');
  }
  const safeJobId = sanitizeStorageSegment(params.jobId, 'job');
  return `${envPrefix}/${safeUserId}/checkpoints/${safeJobId}.json`;
}

export function buildScopedLockPath(params: {
  userId: string;
  jobId: string;
  vercelEnv?: string;
}): string {
  const env = resolveTenderStorageEnvironment(params.vercelEnv);
  const envPrefix = getStoragePrefixForEnvironment(env);
  const safeUserId = sanitizeStorageSegment(params.userId, '');
  if (!safeUserId) {
    throw new Error('Authenticated employee_id is required to build a user-scoped lock path.');
  }
  const safeJobId = sanitizeStorageSegment(params.jobId, 'job');
  return `${envPrefix}/${safeUserId}/locks/${safeJobId}.lock.json`;
}

export function buildScopedResultPath(params: {
  userId: string;
  jobId: string;
  vercelEnv?: string;
}): string {
  const env = resolveTenderStorageEnvironment(params.vercelEnv);
  const envPrefix = getStoragePrefixForEnvironment(env);
  const safeUserId = sanitizeStorageSegment(params.userId, '');
  if (!safeUserId) {
    throw new Error('Authenticated employee_id is required to build a user-scoped result path.');
  }
  const safeJobId = sanitizeStorageSegment(params.jobId, 'job');
  return `${envPrefix}/${safeUserId}/results/${safeJobId}.result.json`;
}

/**
 * Safety window before lease expiry within which `releaseJobLock()` refuses unconditional
 * `remove()` calls. Because `@supabase/storage-js` lacks `If-Match`/ETag conditional deletion,
 * skipping deletion near expiry prevents a slow worker from deleting a replacement worker's lock.
 */
export const LOCK_RELEASE_SAFETY_MARGIN_MS = 15_000;

export interface StoragePathValidationResult {
  ok: boolean;
  status: number;
  cleanPath: string;
  reason?: string;
}

/**
 * Strictly validates that a requested storage path:
 *  1. Has an authenticated user (`userId`).
 *  2. Contains no path traversal (`..`, `\`, control chars).
 *  3. Belongs to the active deployment environment (`uploads/` in Production, `preview-uploads/` in Preview).
 *  4. Belongs exclusively to the authenticated user (`<envPrefix>/<safeUserId>/...`).
 */
export function validateScopedStoragePath(params: {
  userId: string | null | undefined;
  rawPath: string;
  vercelEnv?: string;
}): StoragePathValidationResult {
  if (!params.userId || !String(params.userId).trim()) {
    return { ok: false, status: 401, cleanPath: '', reason: 'Authentication required to access tender storage.' };
  }

  let cleanPath = String(params.rawPath || '').trim();
  if (cleanPath.includes(`/${TENDER_STORAGE_BUCKET}/`)) {
    cleanPath = cleanPath.split(`/${TENDER_STORAGE_BUCKET}/`)[1];
  }
  cleanPath = cleanPath.split('?')[0].replace(/^\/+/, '');

  if (!cleanPath || cleanPath.includes('..') || cleanPath.includes('\\') || /[\x00-\x1f]/.test(cleanPath)) {
    return { ok: false, status: 403, cleanPath: '', reason: 'Invalid storage path.' };
  }

  const env = resolveTenderStorageEnvironment(params.vercelEnv);
  const requiredEnvPrefix = getStoragePrefixForEnvironment(env);
  const forbiddenEnvPrefix = env === 'production' ? 'preview-uploads' : 'uploads';

  if (cleanPath.startsWith(`${forbiddenEnvPrefix}/`)) {
    return {
      ok: false,
      status: 403,
      cleanPath: '',
      reason: `Cross-environment storage access denied: ${env} cannot access ${forbiddenEnvPrefix}/ objects.`,
    };
  }

  const safeUserId = sanitizeStorageSegment(params.userId, '');
  const requiredPrefix = `${requiredEnvPrefix}/${safeUserId}/`;
  if (!safeUserId || !cleanPath.startsWith(requiredPrefix)) {
    return {
      ok: false,
      status: 403,
      cleanPath: '',
      reason: 'Cross-user or out-of-scope storage access denied.',
    };
  }

  return { ok: true, status: 200, cleanPath };
}

export type DurableWorkflowLifecycleStatus =
  | 'QUEUED'
  | 'RUNNING'
  | 'WAITING_RATE_LIMIT'
  | 'PAUSED_QUOTA'
  | 'RETRY_PENDING'
  | 'EXTRACTION_COMPLETED'
  | 'COMPLETED_WITH_ERRORS'
  | 'INCOMPLETE_REVIEW_REQUIRED'
  | 'FAILED';

export type LockAcquisitionStatus =
  | 'ACQUIRED'
  | 'ACTIVE_LEASE_HELD'
  | 'STALE_LOCK_RECOVERY_REQUIRED';

export interface JobLockAcquisitionResult {
  acquired: boolean;
  status: LockAcquisitionStatus;
  existingLease?: JobLeaseRecord | null;
  message?: string;
}

export interface JobLeaseRecord {
  jobId: string;
  userId: string;
  environment: TenderStorageEnvironment;
  workflowId: string;
  workerToken: string;
  acquiredAt: string;
  leaseExpiresAt: string;
}

export interface DurableWorkflowMetadata {
  workflowId: string;
  lifecycleStatus: DurableWorkflowLifecycleStatus;
  checkpointVersion: number;
  completedStepIds: string[];
  currentBatchMode: 'TEXT_ONLY_SEMANTIC' | 'VISION_MULTIMODAL' | null;
  lastProgressAt: string | null;
  nextRetryAt: string | null;
  humanReviewRequiredPages: number[];
  finalizedAt: string | null;
  finalizedResultSummary?: {
    clausesCount: number;
    financialCount: number;
    technicalCount: number;
    othersCount: number;
    tablesCount: number;
    corrigendumOverridesCount: number;
    finalizedOrder: ['Financial', 'Technical', 'Others'];
  } | null;
  downstreamAssessmentEligible: boolean;
  assessmentCompleted?: boolean;
  assessmentResultPath?: string | null;
  lastError: string | null;
}

export interface ScopedTenderStorageService {
  readonly environment: TenderStorageEnvironment;
  readonly envPrefix: 'uploads' | 'preview-uploads';
  createSignedUploadUrl(userId: string, filename: string): Promise<{
    signedUrl: string;
    token: string;
    storagePath: string;
  }>;
  downloadUserObject(userId: string, rawPath: string): Promise<{
    buffer: Buffer;
    cleanPath: string;
  }>;
  removeUserObject(userId: string, rawPath: string): Promise<void>;
  uploadCheckpoint(userId: string, jobId: string, payload: Record<string, unknown>): Promise<string>;
  downloadCheckpoint<T = Record<string, unknown>>(userId: string, jobId: string): Promise<T | null>;
  removeCheckpoint(userId: string, jobId: string): Promise<void>;
  uploadJobResult?(userId: string, jobId: string, payload: Record<string, unknown>): Promise<string>;
  downloadJobResult?<T = Record<string, unknown>>(userId: string, jobId: string): Promise<T | null>;
  acquireJobLock?(
    userId: string,
    jobId: string,
    lease: JobLeaseRecord
  ): Promise<JobLockAcquisitionResult>;
  releaseJobLock?(
    userId: string,
    jobId: string,
    workerToken: string,
    options?: { safetyMarginMs?: number }
  ): Promise<{ released: boolean; reason: string } | void>;
}

export interface TenderStorageConfigDiagnostic {
  configured: boolean;
  environment: TenderStorageEnvironment;
  missingVars: string[];
}

/**
 * Secret-free server-side check of required Supabase Storage environment variables.
 * Never returns or logs actual credential values.
 */
export function diagnoseTenderStorageConfig(overrides?: {
  vercelEnv?: string;
  supabaseUrl?: string;
  serviceRoleKey?: string;
}): TenderStorageConfigDiagnostic {
  const environment = resolveTenderStorageEnvironment(overrides?.vercelEnv);
  const rawUrl = (
    overrides?.supabaseUrl ??
    process.env.SUPABASE_URL ??
    process.env.NEXT_PUBLIC_SUPABASE_URL ??
    ''
  ).trim();
  const rawKey = (
    overrides?.serviceRoleKey ??
    process.env.SUPABASE_SERVICE_ROLE_KEY ??
    process.env.SUPABASE_KEY ??
    ''
  )
    .replace(/[\r\n\t\s]/g, '')
    .trim();

  const missingVars: string[] = [];
  if (!rawUrl) missingVars.push('SUPABASE_URL');
  if (!rawKey) missingVars.push('SUPABASE_SERVICE_ROLE_KEY');

  return {
    configured: missingVars.length === 0,
    environment,
    missingVars,
  };
}

function extractStorageHttpStatus(err: unknown): number | null {
  if (!err || typeof err !== 'object') return null;
  const raw = (err as Record<string, unknown>).statusCode ?? (err as Record<string, unknown>).status;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string') {
    const parsed = Number.parseInt(raw, 10);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

/**
 * Matches only genuine object-already-exists conflicts (`upsert: false`).
 * Storage outages (500, 403, 429, network failures) must return false so callers fail loudly.
 */
export function isStorageObjectConflictError(err: unknown): boolean {
  if (!err) return false;
  const status = extractStorageHttpStatus(err);
  if (status === 409) return true;
  const msg = String((err as Record<string, unknown>)?.message ?? (err as Record<string, unknown>)?.error ?? err).toLowerCase();
  return (
    msg.includes('already exists') ||
    msg.includes('resource already exists') ||
    msg.includes('duplicate')
  );
}

function isStorageObjectNotFoundError(err: unknown): boolean {
  if (!err) return false;
  const status = extractStorageHttpStatus(err);
  if (status === 404) return true;
  const msg = String((err as Record<string, unknown>)?.message ?? (err as Record<string, unknown>)?.error ?? err).toLowerCase();
  return msg.includes('not found') || msg.includes('does not exist') || msg.includes('no such object');
}

/**
 * Classifies Supabase Storage errors into safe, specific diagnostic categories
 * without leaking credentials or internal tokens.
 */
export function classifyStorageError(err: unknown): {
  errorType: 'STORAGE_PERMISSION_DENIED' | 'STORAGE_SIGNED_URL_FAILED';
  httpStatus: number;
  safeMessage: string;
} {
  const raw = String((err as any)?.message || err || 'Unknown storage error');
  const lower = raw.toLowerCase();
  if (
    lower.includes('row-level security') ||
    lower.includes('permission') ||
    lower.includes('unauthorized') ||
    lower.includes('forbidden') ||
    lower.includes('not authorized') ||
    lower.includes('jwt') ||
    lower.includes('403')
  ) {
    return {
      errorType: 'STORAGE_PERMISSION_DENIED',
      httpStatus: 403,
      safeMessage: 'Storage permission failure while issuing private upload URL. Verify server Storage credentials and bucket permissions.',
    };
  }
  return {
    errorType: 'STORAGE_SIGNED_URL_FAILED',
    httpStatus: 500,
    safeMessage: `Failed to create private Storage signed upload URL (${raw.slice(0, 160)}).`,
  };
}

/**
 * Creates a strictly Storage-only service bound to the `tender-documents` bucket.
 * Never exports the underlying SupabaseClient and never exposes SQL table access.
 */
export function createScopedTenderStorageService(options?: {
  vercelEnv?: string;
  supabaseUrl?: string;
  serviceRoleKey?: string;
  clientOverride?: SupabaseClient;
}): ScopedTenderStorageService | null {
  const env = resolveTenderStorageEnvironment(options?.vercelEnv);
  const envPrefix = getStoragePrefixForEnvironment(env);

  const rawUrl = (
    options?.supabaseUrl ??
    process.env.SUPABASE_URL ??
    process.env.NEXT_PUBLIC_SUPABASE_URL ??
    ''
  ).trim();
  const rawKey = (
    options?.serviceRoleKey ??
    process.env.SUPABASE_SERVICE_ROLE_KEY ??
    process.env.SUPABASE_KEY ??
    ''
  )
    .replace(/[\r\n\t\s]/g, '')
    .trim();

  const client: SupabaseClient | null =
    options?.clientOverride ?? (rawUrl && rawKey ? createClient(rawUrl, rawKey) : null);

  if (!client) return null;

  const bucket = () => client.storage.from(TENDER_STORAGE_BUCKET);

  return {
    environment: env,
    envPrefix,

    async createSignedUploadUrl(userId: string, filename: string) {
      const storagePath = buildScopedUploadPath({ userId, filename, vercelEnv: env });
      const check = validateScopedStoragePath({ userId, rawPath: storagePath, vercelEnv: env });
      if (!check.ok) throw new Error(check.reason || 'Forbidden storage path.');

      const { data, error } = await bucket().createSignedUploadUrl(check.cleanPath);
      if (error || !data?.signedUrl) {
        throw new Error(error?.message || 'Failed to create signed upload URL.');
      }
      return {
        signedUrl: data.signedUrl,
        token: data.token,
        storagePath: check.cleanPath,
      };
    },

    async downloadUserObject(userId: string, rawPath: string) {
      const check = validateScopedStoragePath({ userId, rawPath, vercelEnv: env });
      if (!check.ok) {
        const err: any = new Error(check.reason || 'Forbidden storage path.');
        err.httpStatus = check.status;
        throw err;
      }
      const { data, error } = await bucket().download(check.cleanPath);
      if (error || !data) {
        throw new Error(error?.message || `Failed to download ${check.cleanPath} from private storage.`);
      }
      const buffer = Buffer.from(await data.arrayBuffer());
      return { buffer, cleanPath: check.cleanPath };
    },

    async removeUserObject(userId: string, rawPath: string) {
      const check = validateScopedStoragePath({ userId, rawPath, vercelEnv: env });
      if (!check.ok) return;
      await bucket().remove([check.cleanPath]);
    },

    async uploadCheckpoint(userId: string, jobId: string, payload: Record<string, unknown>) {
      const checkpointPath = buildScopedCheckpointPath({ userId, jobId, vercelEnv: env });
      const check = validateScopedStoragePath({ userId, rawPath: checkpointPath, vercelEnv: env });
      if (!check.ok) throw new Error(check.reason || 'Forbidden checkpoint path.');

      const bytes = Buffer.from(JSON.stringify(payload), 'utf8');
      const { error } = await bucket().upload(check.cleanPath, bytes, {
        contentType: 'application/json',
        upsert: true,
      });
      if (error) {
        throw new Error(`Failed to persist checkpoint ${jobId}: ${error.message}`);
      }
      return check.cleanPath;
    },

    async downloadCheckpoint<T = Record<string, unknown>>(userId: string, jobId: string): Promise<T | null> {
      const checkpointPath = buildScopedCheckpointPath({ userId, jobId, vercelEnv: env });
      const check = validateScopedStoragePath({ userId, rawPath: checkpointPath, vercelEnv: env });
      if (!check.ok) return null;

      const { data, error } = await bucket().download(check.cleanPath);
      if (error || !data) return null;
      try {
        const text = await data.text();
        return JSON.parse(text) as T;
      } catch {
        return null;
      }
    },

    async removeCheckpoint(userId: string, jobId: string) {
      const checkpointPath = buildScopedCheckpointPath({ userId, jobId, vercelEnv: env });
      const check = validateScopedStoragePath({ userId, rawPath: checkpointPath, vercelEnv: env });
      if (!check.ok) return;
      await bucket().remove([check.cleanPath]);
    },

    async uploadJobResult(userId: string, jobId: string, payload: Record<string, unknown>) {
      const resultPath = buildScopedResultPath({ userId, jobId, vercelEnv: env });
      const check = validateScopedStoragePath({ userId, rawPath: resultPath, vercelEnv: env });
      if (!check.ok) throw new Error(check.reason || 'Forbidden result path.');

      const bytes = Buffer.from(JSON.stringify(payload), 'utf8');
      const { error } = await bucket().upload(check.cleanPath, bytes, {
        contentType: 'application/json',
        upsert: true,
      });
      if (error) {
        throw new Error(`Failed to persist assessment result ${jobId}: ${error.message}`);
      }
      return check.cleanPath;
    },

    async downloadJobResult<T = Record<string, unknown>>(userId: string, jobId: string): Promise<T | null> {
      const resultPath = buildScopedResultPath({ userId, jobId, vercelEnv: env });
      const check = validateScopedStoragePath({ userId, rawPath: resultPath, vercelEnv: env });
      if (!check.ok) return null;

      const { data, error } = await bucket().download(check.cleanPath);
      if (error) {
        if (isStorageObjectNotFoundError(error)) return null;
        throw new Error(`Failed reading assessment result ${jobId}: ${error.message || String(error)}`);
      }
      if (!data) return null;
      try {
        return JSON.parse(await data.text()) as T;
      } catch {
        return null;
      }
    },

    async acquireJobLock(userId: string, jobId: string, lease: JobLeaseRecord): Promise<JobLockAcquisitionResult> {
      const lockPath = buildScopedLockPath({ userId, jobId, vercelEnv: env });
      const check = validateScopedStoragePath({ userId, rawPath: lockPath, vercelEnv: env });
      if (!check.ok) throw new Error(check.reason || 'Forbidden lock path.');

      const readExisting = async (): Promise<JobLeaseRecord | null> => {
        const { data, error } = await bucket().download(check.cleanPath);
        if (error) {
          if (isStorageObjectNotFoundError(error)) return null;
          throw new Error(
            `[STORAGE_LOCK_READ_ERROR] Failed reading existing lock ${jobId}: ${error.message || String(error)}`
          );
        }
        if (!data) return null;
        try {
          return JSON.parse(await data.text()) as JobLeaseRecord;
        } catch {
          return null;
        }
      };

      const bytes = Buffer.from(JSON.stringify(lease), 'utf8');
      const firstAttempt = await bucket().upload(check.cleanPath, bytes, {
        contentType: 'application/json',
        upsert: false,
      });
      if (!firstAttempt.error) {
        return { acquired: true, status: 'ACQUIRED' };
      }

      if (!isStorageObjectConflictError(firstAttempt.error)) {
        const httpStatus = extractStorageHttpStatus(firstAttempt.error);
        throw new Error(
          `[STORAGE_LOCK_ERROR] Failed to acquire job lock ${jobId}${httpStatus ? ` (HTTP ${httpStatus})` : ''}: ${firstAttempt.error.message || String(firstAttempt.error)}`
        );
      }

      // Genuine 409 / object-already-exists conflict: inspect current lease without deleting it.
      // NOTE: `@supabase/storage-js` (`remove()`) does not support conditional If-Match / ETag deletion,
      // so expired leases MUST fail closed instead of executing a non-atomic download -> remove -> upload race.
      const existing = await readExisting();
      if (
        existing &&
        Number.isFinite(Date.parse(existing.leaseExpiresAt)) &&
        Date.parse(existing.leaseExpiresAt) > Date.now()
      ) {
        return {
          acquired: false,
          status: 'ACTIVE_LEASE_HELD',
          existingLease: existing,
          message: `Active lease is held by worker ${existing.workerToken} until ${existing.leaseExpiresAt}.`,
        };
      }

      return {
        acquired: false,
        status: 'STALE_LOCK_RECOVERY_REQUIRED',
        existingLease: existing,
        message:
          'Lock object exists with an expired or unreadable lease; refusing non-atomic deletion without Storage If-Match/ETag CAS support.',
      };
    },

    async releaseJobLock(
      userId: string,
      jobId: string,
      workerToken: string,
      options?: { safetyMarginMs?: number }
    ) {
      const lockPath = buildScopedLockPath({ userId, jobId, vercelEnv: env });
      const check = validateScopedStoragePath({ userId, rawPath: lockPath, vercelEnv: env });
      if (!check.ok) return { released: false, reason: 'FORBIDDEN_LOCK_PATH' };

      const { data, error } = await bucket().download(check.cleanPath);
      if (error) {
        if (isStorageObjectNotFoundError(error)) {
          return { released: false, reason: 'LOCK_ALREADY_ABSENT' };
        }
        throw new Error(
          `[STORAGE_LOCK_RELEASE_ERROR] Failed verifying lock ownership for ${jobId}: ${error.message || String(error)}`
        );
      }
      if (!data) return { released: false, reason: 'LOCK_ALREADY_ABSENT' };

      let existing: JobLeaseRecord;
      try {
        existing = JSON.parse(await data.text()) as JobLeaseRecord;
      } catch {
        // Leave unreadable lock untouched
        return { released: false, reason: 'LOCK_UNREADABLE' };
      }

      if (existing?.workerToken !== workerToken) {
        return { released: false, reason: 'LOCK_OWNED_BY_ANOTHER_WORKER' };
      }

      const expiresMs = Date.parse(existing.leaseExpiresAt);
      const remainingMs = expiresMs - Date.now();
      if (!Number.isFinite(expiresMs) || remainingMs <= 0) {
        // Lease has already expired; do not issue an unconditional remove() that could race a replacement lock.
        return { released: false, reason: 'LEASE_EXPIRED_BEFORE_RELEASE' };
      }

      const safetyMarginMs = Math.max(0, options?.safetyMarginMs ?? LOCK_RELEASE_SAFETY_MARGIN_MS);
      if (remainingMs < safetyMarginMs) {
        // Fail-closed near expiry: Supabase Storage remove() has no If-Match/ETag CAS, so skip deletion when close to expiry.
        return { released: false, reason: 'LEASE_TOO_CLOSE_TO_EXPIRY_SKIPPED_REMOVE' };
      }

      const removeRes = await bucket().remove([check.cleanPath]);
      if (removeRes?.error) {
        throw new Error(
          `[STORAGE_LOCK_RELEASE_ERROR] Failed removing owned lock for ${jobId}: ${removeRes.error.message || String(removeRes.error)}`
        );
      }
      return { released: true, reason: 'RELEASED' };
    },
  };
}

export interface DurableJobCheckpointEnvelope {
  jobId: string;
  userId: string;
  environment: TenderStorageEnvironment;
  storagePath: string;
  filename: string;
  tenderTitle: string;
  projectCategory: string;
  leadCompanyId?: string;
  jvMode: 'desire_alone' | 'with_jv';
  jvPartnerId?: string;
  status:
    | 'QUEUED'
    | 'READING'
    | 'ASSESSING'
    | 'WAITING_RATE_LIMIT'
    | 'PAUSED_CONTINUE'
    | 'PAUSED_QUOTA'
    | 'PAUSED_RETRY'
    | 'INCOMPLETE_REVIEW_REQUIRED'
    | 'COMPLETED_WITH_ERRORS'
    | 'COMPLETED'
    | 'FAILED';
  pauseReason: string | null;
  quotaState: 'OK' | 'RATE_LIMITED' | 'QUOTA_EXHAUSTED' | 'BILLING_BLOCKED';
  checkpointState: ExtractionCheckpointState;
  workflowMetadata?: DurableWorkflowMetadata;
  updatedAt: string;
}

/**
 * Durable ExtractionCheckpointStore backed by private Supabase Storage JSON objects.
 * Survives Vercel serverless timeouts, cold starts, browser refreshes, and multi-day
 * Free Tier quota windows without requiring database schema migrations or paid queues.
 */
export class SupabaseStorageCheckpointStore implements ExtractionCheckpointStore {
  private readonly storage: ScopedTenderStorageService;
  private readonly userId: string;
  private readonly meta: {
    storagePath: string;
    filename: string;
    tenderTitle: string;
    projectCategory: string;
    leadCompanyId?: string;
    jvMode: 'desire_alone' | 'with_jv';
    jvPartnerId?: string;
  };
  private cachedEnvelope: DurableJobCheckpointEnvelope | null = null;
  private hashToJobId = new Map<string, string>();

  constructor(
    storage: ScopedTenderStorageService,
    userId: string,
    meta: {
      storagePath: string;
      filename: string;
      tenderTitle: string;
      projectCategory: string;
      leadCompanyId?: string;
      jvMode: 'desire_alone' | 'with_jv';
      jvPartnerId?: string;
    },
    preloadedEnvelope?: DurableJobCheckpointEnvelope | null
  ) {
    this.storage = storage;
    this.userId = userId;
    this.meta = meta;
    if (preloadedEnvelope) {
      this.cachedEnvelope = preloadedEnvelope;
      if (preloadedEnvelope.checkpointState?.documentSha256) {
        this.hashToJobId.set(preloadedEnvelope.checkpointState.documentSha256, preloadedEnvelope.jobId);
      }
    }
  }

  public getLastEnvelope(): DurableJobCheckpointEnvelope | null {
    return this.cachedEnvelope;
  }

  public async saveEnvelopeStatus(
    state: ExtractionCheckpointState,
    status: DurableJobCheckpointEnvelope['status'],
    pauseReason: string | null,
    quotaState: DurableJobCheckpointEnvelope['quotaState'] = 'OK',
    workflowMetadata?: DurableWorkflowMetadata
  ): Promise<DurableJobCheckpointEnvelope> {
    const resolvedMetadata = workflowMetadata ?? this.cachedEnvelope?.workflowMetadata;
    const envelope: DurableJobCheckpointEnvelope = {
      jobId: state.jobId,
      userId: this.userId,
      environment: this.storage.environment,
      storagePath: this.meta.storagePath,
      filename: this.meta.filename,
      tenderTitle: this.meta.tenderTitle,
      projectCategory: this.meta.projectCategory,
      ...(this.meta.leadCompanyId ? { leadCompanyId: this.meta.leadCompanyId } : {}),
      jvMode: this.meta.jvMode,
      jvPartnerId: this.meta.jvPartnerId,
      status,
      pauseReason,
      quotaState,
      checkpointState: state,
      ...(resolvedMetadata ? { workflowMetadata: resolvedMetadata } : {}),
      updatedAt: new Date().toISOString(),
    };
    await this.storage.uploadCheckpoint(this.userId, state.jobId, envelope as unknown as Record<string, unknown>);
    this.cachedEnvelope = envelope;
    if (state.documentSha256) {
      this.hashToJobId.set(state.documentSha256, state.jobId);
    }
    return envelope;
  }

  private isValidOwnedEnvelope(
    env: DurableJobCheckpointEnvelope | null | undefined,
    expectedDocumentSha256?: string
  ): env is DurableJobCheckpointEnvelope {
    if (!env || typeof env !== 'object' || !env.checkpointState || typeof env.checkpointState !== 'object') {
      return false;
    }
    if (env.userId !== this.userId) {
      return false;
    }
    if (env.environment !== this.storage.environment) {
      return false;
    }
    if (env.storagePath) {
      const pathCheck = validateScopedStoragePath({
        userId: this.userId,
        rawPath: env.storagePath,
        vercelEnv: this.storage.environment === 'production' ? 'production' : 'preview',
      });
      if (!pathCheck.ok) {
        return false;
      }
    }
    if (expectedDocumentSha256 !== undefined) {
      if (
        typeof env.checkpointState.documentSha256 !== 'string' ||
        env.checkpointState.documentSha256 !== expectedDocumentSha256
      ) {
        return false;
      }
    }
    return true;
  }

  async load(jobId: string): Promise<ExtractionCheckpointState | null> {
    if (this.cachedEnvelope && this.cachedEnvelope.jobId === jobId) {
      if (!this.isValidOwnedEnvelope(this.cachedEnvelope)) return null;
      return JSON.parse(JSON.stringify(this.cachedEnvelope.checkpointState));
    }
    const env = await this.storage.downloadCheckpoint<DurableJobCheckpointEnvelope>(this.userId, jobId);
    if (!this.isValidOwnedEnvelope(env)) return null;
    this.cachedEnvelope = env;
    if (env.checkpointState.documentSha256) {
      this.hashToJobId.set(env.checkpointState.documentSha256, env.jobId);
    }
    return JSON.parse(JSON.stringify(env.checkpointState));
  }

  async save(state: ExtractionCheckpointState): Promise<void> {
    await this.saveEnvelopeStatus(state, 'READING', null, 'OK');
  }

  async findByDocumentHash(documentSha256: string): Promise<ExtractionCheckpointState | null> {
    const normalizedHash = typeof documentSha256 === 'string' ? documentSha256.trim() : '';
    if (!normalizedHash) return null;

    // 1. Check in-memory mapping first; on cold start / empty map, derive deterministic job ID.
    const mappedJobId = this.hashToJobId.get(normalizedHash);
    const candidateJobId = mappedJobId || `job_${normalizedHash.slice(0, 12)}`;

    // 2. Load via existing scoped Storage service (or validated cache) without mutating anything.
    const env =
      this.cachedEnvelope && this.cachedEnvelope.jobId === candidateJobId
        ? this.cachedEnvelope
        : await this.storage.downloadCheckpoint<DurableJobCheckpointEnvelope>(this.userId, candidateJobId);

    // 3. Require FULL exact documentSha256 match + employee ownership + environment/namespace match.
    // Never rely on the 12-character prefix alone as proof of document identity.
    if (!this.isValidOwnedEnvelope(env, normalizedHash)) {
      return null;
    }

    // 4. Populate cache & in-memory map ONLY after every validation passes.
    this.cachedEnvelope = env;
    this.hashToJobId.set(normalizedHash, env.jobId);
    return JSON.parse(JSON.stringify(env.checkpointState));
  }
}

export interface StorageCleanupDecisionInput {
  /** Explicit pre-extraction rejection (e.g. corrupt/non-PDF/oversized file). */
  forceDelete: boolean;
  /** True ONLY after full extraction AND final evaluation succeeded cleanly. */
  analysisCompletedSuccessfully: boolean;
  /** True whenever paused, quota-limited, retryable, or interrupted by an exception. */
  preserveStorageForResume: boolean;
  /** Retention policy env setting ('keep' retains even after completion). */
  retentionPolicy: string;
}

/**
 * Fail-safe PDF deletion policy (Phase D4.4.16):
 * Uploaded tender PDFs are RETAINED on any incomplete, paused, quota-limited, retryable,
 * or exception-interrupted invocation. Deletion is permitted ONLY on explicit pre-extraction
 * `forceDelete` OR confirmed successful completion (`analysisCompletedSuccessfully === true`)
 * when retentionPolicy !== 'keep' and preserveStorageForResume === false.
 */
export function shouldDeleteUploadedStorageObject(input: StorageCleanupDecisionInput): boolean {
  if (input.forceDelete) return true;
  if (input.preserveStorageForResume) return false;
  if (input.retentionPolicy.trim().toLowerCase() === 'keep') return false;
  return input.analysisCompletedSuccessfully === true;
}

export interface ResumablePauseStatusInput {
  isHardQuotaOrBilling: boolean;
  isTransientRetryable: boolean;
  /** Blocking (non-deferred) failed batches that halt automatic continuation. */
  failedBatchesCount: number;
  pendingBatchesCount: number;
  /** Unresolved batches explicitly deferred so independent pending batches can continue. */
  deferredFailedBatchesCount?: number;
}

/**
 * Resolves the checkpoint/stream pause status cleanly (Phase D4.4.30 / D4.4.39):
 *  - Hard daily quota or billing block -> PAUSED_QUOTA
 *  - Transient rate-limit / overload -> PAUSED_RETRY
 *  - Any blocking (non-deferred) failed batch (`failedBatchesCount > 0`) -> PAUSED_RETRY (NEVER PAUSED_CONTINUE)
 *  - Remaining independent pending batches with 0 blocking failed batches -> PAUSED_CONTINUE
 *    (even if a deferred batch exists, so unrelated pages continue while deferred pages stay unresolved)
 *  - No pending batches remaining (only deferred/failed batches left) -> PAUSED_RETRY (never loops)
 */
export function resolveResumablePauseStatus(
  input: ResumablePauseStatusInput
): DurableJobCheckpointEnvelope['status'] {
  if (input.isHardQuotaOrBilling) return 'PAUSED_QUOTA';
  if (input.isTransientRetryable) return 'PAUSED_RETRY';
  if (input.failedBatchesCount > 0) return 'PAUSED_RETRY';
  if (input.pendingBatchesCount > 0) return 'PAUSED_CONTINUE';
  return 'PAUSED_RETRY';
}
