/**
 * DESIRE TENDER — PRODUCTION DATABASE ISOLATION & ENVIRONMENT GUARD
 * Phase 4A: Pre-Deployment Security Barrier & Mock Routing
 *
 * MANDATORY SECURITY DIRECTIVE:
 * 1. Under NO circumstances may any eligibility test, Preview deployment, or migration
 *    connect to or write to Production Supabase.
 * 2. If the configured Supabase URL matches the Production project reference, the guard
 *    MUST FAIL CLOSED immediately.
 * 3. In Vercel Preview without an isolated staging database, the eligibility engine
 *    automatically defaults to MOCK_MODE for safe end-to-end UI testing.
 */

export class ProductionDatabaseBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProductionDatabaseBlockedError';
  }
}

/**
 * Production Supabase project reference to block permanently from test/preview writes.
 */
export const BLOCKED_PRODUCTION_PROJECT_REF = 'udwjptggvaavoemuvjbm';

/**
 * Extracts the Supabase project reference from HTTPS or PostgreSQL connection formats.
 * Detects direct project refs, direct DB hosts (`db.<ref>.supabase.co`), and pooler usernames (`postgres.<ref>`).
 */
export function extractProjectRef(url: string): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;

  if (trimmed.toLowerCase().includes(BLOCKED_PRODUCTION_PROJECT_REF)) {
    return BLOCKED_PRODUCTION_PROJECT_REF;
  }

  const httpsMatch = trimmed.match(/^https?:\/\/([a-z0-9_-]+)\.supabase\.co(?:[:/?#]|$)/i);
  if (httpsMatch) {
    return httpsMatch[1].toLowerCase();
  }

  const dbHostMatch = trimmed.match(/\bdb\.([a-z0-9_-]+)\.supabase\.co\b/i);
  if (dbHostMatch) {
    return dbHostMatch[1].toLowerCase();
  }

  try {
    const normalizedForUrl = /^postgres(?:ql)?:\/\//i.test(trimmed)
      ? trimmed.replace(/^postgres(?:ql)?:\/\//i, 'postgresql://')
      : trimmed;
    const parsed = new URL(normalizedForUrl);
    const hostLower = parsed.hostname.toLowerCase();

    if (hostLower.endsWith('.supabase.com') || hostLower.endsWith('.supabase.co')) {
      if (parsed.username && parsed.username.includes('.')) {
        const userParts = decodeURIComponent(parsed.username).split('.').filter(Boolean);
        if (userParts.length >= 2) {
          return userParts[userParts.length - 1].toLowerCase();
        }
      }
      const optParam = parsed.searchParams.get('options') || '';
      const optMatch = optParam.match(/project=([a-z0-9_-]+)/i);
      if (optMatch) {
        return optMatch[1].toLowerCase();
      }
    }
  } catch {
    // Unparseable target falls through to fail-closed checks
  }

  return null;
}

/**
 * Redacts userinfo/password/query tokens before storing or logging a database target string.
 */
export function sanitizeDatabaseTarget(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) {
      parsed.username = 'redacted';
      parsed.password = '';
    }
    if (parsed.search) {
      parsed.search = '';
    }
    return parsed.toString().replace(/\/$/, '');
  } catch {
    return trimmed
      .replace(/\/\/[^/@\s]+@/g, '//redacted@')
      .replace(/\?.*$/, '');
  }
}

function isExplicitLocalTarget(rawUrl: string): boolean {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return false;
  if (trimmed.toLowerCase().includes(BLOCKED_PRODUCTION_PROJECT_REF)) return false;

  try {
    const parsed = new URL(trimmed);
    const proto = parsed.protocol.toLowerCase();
    if (!['http:', 'https:', 'postgres:', 'postgresql:'].includes(proto)) {
      return false;
    }
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return host === 'localhost' || host === '127.0.0.1' || host === '::1';
  } catch {
    return false;
  }
}

function isVerifiedStagingProjectRef(projectRef: string | null): boolean {
  if (!projectRef || projectRef === BLOCKED_PRODUCTION_PROJECT_REF) return false;
  const normalized = projectRef.toLowerCase();

  const allowlist = (process.env.ELIGIBILITY_ALLOWED_STAGING_REFS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (allowlist.includes(normalized)) {
    return true;
  }

  return /(?:^|[-_])(staging|stage|sandbox|test|dev)(?:$|[-_])/i.test(normalized);
}

export type PersistenceTargetMode = 'MOCK' | 'LOCAL_DB' | 'STAGING_DB' | 'BLOCKED';

export interface DatabaseEnvironmentAudit {
  configuredUrl: string | null;
  projectRef: string | null;
  isProduction: boolean;
  isLocal: boolean;
  persistenceMode: PersistenceTargetMode;
  writePermitted: boolean;
  reason: string;
}

function auditSingleDatabaseTarget(rawUrl: string, sourceLabel: string): DatabaseEnvironmentAudit {
  const url = (rawUrl || '').trim();
  if (!url) {
    return {
      configuredUrl: null,
      projectRef: null,
      isProduction: false,
      isLocal: false,
      persistenceMode: 'MOCK',
      writePermitted: false,
      reason: 'No database URL configured. Operating in safe Mock Mode.',
    };
  }

  const safeUrl = sanitizeDatabaseTarget(url);
  const projectRef = extractProjectRef(url);
  const isLocal = isExplicitLocalTarget(url);
  const isProduction =
    projectRef === BLOCKED_PRODUCTION_PROJECT_REF ||
    url.toLowerCase().includes(BLOCKED_PRODUCTION_PROJECT_REF);
  const forceMock = process.env.ELIGIBILITY_MOCK_MODE === 'true';

  if (isProduction) {
    return {
      configuredUrl: safeUrl,
      projectRef: BLOCKED_PRODUCTION_PROJECT_REF,
      isProduction: true,
      isLocal: false,
      persistenceMode: 'BLOCKED',
      writePermitted: false,
      reason: `SECURITY ALERT (${sourceLabel}): Production project reference '${BLOCKED_PRODUCTION_PROJECT_REF}' detected! Writes, migrations and test records are strictly blocked.`,
    };
  }

  if (forceMock) {
    return {
      configuredUrl: safeUrl,
      projectRef,
      isProduction: false,
      isLocal,
      persistenceMode: 'MOCK',
      writePermitted: false,
      reason: 'ELIGIBILITY_MOCK_MODE is enabled. Routing all operations to mock persistence.',
    };
  }

  if (isLocal) {
    return {
      configuredUrl: safeUrl,
      projectRef: 'local',
      isProduction: false,
      isLocal: true,
      persistenceMode: 'LOCAL_DB',
      writePermitted: true,
      reason: `Verified local database instance (${sourceLabel}: localhost/127.0.0.1). Writes permitted for local testing.`,
    };
  }

  if (isVerifiedStagingProjectRef(projectRef)) {
    return {
      configuredUrl: safeUrl,
      projectRef,
      isProduction: false,
      isLocal: false,
      persistenceMode: 'STAGING_DB',
      writePermitted: true,
      reason: `Verified staging project reference '${projectRef}' (${sourceLabel}). Writes permitted to isolated staging project.`,
    };
  }

  // FAIL CLOSED: Unrecognized remote URL or unverified Supabase project ref must NEVER be treated as staging.
  return {
    configuredUrl: safeUrl,
    projectRef,
    isProduction: false,
    isLocal: false,
    persistenceMode: 'BLOCKED',
    writePermitted: false,
    reason: `SECURITY ALERT (${sourceLabel}): Unidentified or unverified remote database target blocked by fail-closed policy.`,
  };
}

/**
 * Audits the active database configuration across SUPABASE_URL, NEXT_PUBLIC_SUPABASE_URL, and DATABASE_URL
 * (or an explicit customUrl) and determines whether database writes are safe.
 */
export function auditDatabaseEnvironment(customUrl?: string): DatabaseEnvironmentAudit {
  if (customUrl !== undefined) {
    return auditSingleDatabaseTarget(customUrl, 'customUrl');
  }

  const configuredEntries: Array<{ key: string; value: string }> = [
    { key: 'SUPABASE_URL', value: (process.env.SUPABASE_URL || '').trim() },
    { key: 'NEXT_PUBLIC_SUPABASE_URL', value: (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim() },
    { key: 'DATABASE_URL', value: (process.env.DATABASE_URL || '').trim() },
  ].filter((entry) => entry.value.length > 0);

  if (configuredEntries.length === 0) {
    return {
      configuredUrl: null,
      projectRef: null,
      isProduction: false,
      isLocal: false,
      persistenceMode: 'MOCK',
      writePermitted: false,
      reason: 'No Supabase URL or DATABASE_URL configured. Operating in safe Mock Mode.',
    };
  }

  const audits = configuredEntries.map((e) => auditSingleDatabaseTarget(e.value, e.key));

  // Highest priority: fail closed if ANY configured variable targets Production
  const prodAudit = audits.find((a) => a.isProduction);
  if (prodAudit) {
    return prodAudit;
  }

  // Next priority: fail closed if ANY configured variable targets an unknown/unverified remote host
  const blockedAudit = audits.find((a) => a.persistenceMode === 'BLOCKED');
  if (blockedAudit) {
    return blockedAudit;
  }

  if (process.env.ELIGIBILITY_MOCK_MODE === 'true') {
    return audits[0];
  }

  // Reject mixed/conflicting targets (e.g. SUPABASE_URL local + DATABASE_URL different staging ref)
  const distinctSignatures = new Set(audits.map((a) => `${a.persistenceMode}:${a.projectRef || ''}`));
  if (distinctSignatures.size > 1) {
    return {
      configuredUrl: audits.map((a) => a.configuredUrl).filter(Boolean).join(', '),
      projectRef: null,
      isProduction: false,
      isLocal: false,
      persistenceMode: 'BLOCKED',
      writePermitted: false,
      reason: `SECURITY ALERT: Conflicting database targets across environment variables (${configuredEntries.map((e) => e.key).join(', ')}) blocked by fail-closed policy.`,
    };
  }

  return audits[0];
}

/**
 * Asserts that a database operation is safe to proceed.
 * Throws ProductionDatabaseBlockedError if target is Production.
 */
export function assertSafeDatabaseWrite(customUrl?: string): void {
  const audit = auditDatabaseEnvironment(customUrl);
  if (!audit.writePermitted) {
    throw new ProductionDatabaseBlockedError(
      `Database write blocked by Production Isolation Guard: ${audit.reason}`
    );
  }
}

/**
 * Returns whether the active environment should run in Mock Mode.
 */
export function shouldRunInMockMode(customUrl?: string): boolean {
  const audit = auditDatabaseEnvironment(customUrl);
  return audit.persistenceMode === 'MOCK' || audit.persistenceMode === 'BLOCKED';
}

export type DeploymentEnvironment = 'production' | 'preview' | 'development';

/**
 * Resolves deployment environment consistently on both server (VERCEL_ENV)
 * and client bundles (NEXT_PUBLIC_VERCEL_ENV).
 */
export function resolveDeploymentEnvironment(envOverride?: string): DeploymentEnvironment {
  const raw = (
    envOverride ??
    process.env.VERCEL_ENV ??
    process.env.NEXT_PUBLIC_VERCEL_ENV ??
    ''
  )
    .trim()
    .toLowerCase();

  if (raw === 'production') return 'production';
  if (raw === 'preview') return 'preview';
  return 'development';
}

export function isProductionRuntime(envOverride?: string): boolean {
  return resolveDeploymentEnvironment(envOverride) === 'production';
}

export function isPreviewRuntime(envOverride?: string): boolean {
  return resolveDeploymentEnvironment(envOverride) === 'preview';
}

export interface PreviewDatabaseIsolationResult {
  blocked: boolean;
  runtimeEnv: DeploymentEnvironment;
  reason: string;
  audit: DatabaseEnvironmentAudit;
}

/**
 * Whole-application Option B Preview DB isolation check:
 * - Preserves Production (`VERCEL_ENV === 'production'`) database connectivity unchanged.
 * - In Preview or non-Production runtimes, fails closed whenever the target is Production
 *   (`udwjptggvaavoemuvjbm`), an unidentified remote URL, conflicting env targets, or unconfigured.
 */
export function getPreviewDatabaseIsolationBlock(options?: {
  customUrl?: string;
  vercelEnv?: string;
  isBrowser?: boolean;
}): PreviewDatabaseIsolationResult {
  const runtimeEnv = resolveDeploymentEnvironment(options?.vercelEnv);
  const customAudit =
    options?.customUrl !== undefined
      ? auditDatabaseEnvironment(options.customUrl)
      : auditDatabaseEnvironment();

  if (runtimeEnv === 'production') {
    return {
      blocked: false,
      runtimeEnv,
      reason: 'Production runtime: existing Production database connectivity preserved.',
      audit: customAudit,
    };
  }

  // On server runtimes, also check all configured env vars (SUPABASE_URL, NEXT_PUBLIC_SUPABASE_URL, DATABASE_URL)
  // so an unsafe DATABASE_URL or secondary variable cannot coexist with a safe customUrl.
  if (!options?.isBrowser) {
    const envAudit = auditDatabaseEnvironment();
    if (
      envAudit.configuredUrl !== null &&
      (!envAudit.writePermitted ||
        (options?.customUrl !== undefined &&
          customAudit.writePermitted &&
          envAudit.projectRef !== customAudit.projectRef))
    ) {
      const effectiveAudit = !envAudit.writePermitted
        ? envAudit
        : {
            ...envAudit,
            persistenceMode: 'BLOCKED' as const,
            writePermitted: false,
            reason:
              'SECURITY ALERT: Configured server database env target conflicts with caller URL in non-Production runtime.',
          };
      return {
        blocked: true,
        runtimeEnv,
        reason: effectiveAudit.reason,
        audit: effectiveAudit,
      };
    }
  }

  if (!customAudit.writePermitted) {
    return {
      blocked: true,
      runtimeEnv,
      reason: customAudit.reason,
      audit: customAudit,
    };
  }

  return {
    blocked: false,
    runtimeEnv,
    reason: customAudit.reason,
    audit: customAudit,
  };
}

