/**
 * DESIRE TENDER — STRICT PREVIEW AUTHENTICATION GUARD (Phase D4.4.1)
 *
 * Security invariants:
 *  1. Executes ONLY when `VERCEL_ENV === 'preview'` AND `isPreviewDatabaseBlocked === true`.
 *     Never executes in Production (`VERCEL_ENV === 'production'`) or local Development.
 *  2. Zero hardcoded password fallback — `PREVIEW_ADMIN_PASSWORD` MUST be explicitly configured.
 *  3. Fails closed (HTTP 503) if `PREVIEW_ADMIN_PASSWORD` is missing/empty or `SESSION_SECRET`
 *     is missing, shorter than 32 characters, or a placeholder value.
 *  4. Uses constant-time SHA-256 digest comparison (`crypto.timingSafeEqual`) to compare passwords.
 *  5. Never logs or returns secret values.
 */

import * as crypto from 'crypto';

export interface PreviewAuthEvaluationInput {
  vercelEnv?: string;
  isPreviewDatabaseBlocked: boolean;
  previewAdminPassword?: string;
  sessionSecret?: string;
  employeeId: string;
  password: string;
  allowAdminAlias?: boolean;
}

export type PreviewAuthEvaluationResult =
  | { active: false }
  | {
      active: true;
      ok: true;
      user: {
        id: string;
        employee_id: string;
        full_name: string;
        email: string;
        phone: string;
        role: string;
        department: string;
        status: string;
        permissions: string[];
      };
    }
  | {
      active: true;
      ok: false;
      httpStatus: 401 | 503;
      errorType: 'PREVIEW_AUTH_CONFIG_MISSING' | 'SESSION_SECRET_INVALID' | 'INVALID_CREDENTIALS';
      detail: string;
    };

export function isStrongSessionSecret(secret?: string): boolean {
  const raw = String(secret || '').trim();
  if (raw.length < 32) return false;
  if (/^(change[-_]?me|placeholder|default|secret|test[-_]?secret|replace[-_]?me)/i.test(raw)) {
    return false;
  }
  return true;
}

function timingSafePasswordEquals(candidate: string, expected: string): boolean {
  const h1 = crypto.createHash('sha256').update(candidate, 'utf8').digest();
  const h2 = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(h1, h2);
}

export function evaluatePreviewAdminLogin(
  input: PreviewAuthEvaluationInput
): PreviewAuthEvaluationResult {
  const env = String(input.vercelEnv ?? process.env.VERCEL_ENV ?? '')
    .trim()
    .toLowerCase();

  // Strict environment scoping: ONLY Vercel Preview with DB isolation active.
  // Never active in Production or local Development.
  if (env !== 'preview' || !input.isPreviewDatabaseBlocked) {
    return { active: false };
  }

  const configuredPassword = String(
    input.previewAdminPassword !== undefined
      ? input.previewAdminPassword
      : process.env.PREVIEW_ADMIN_PASSWORD || ''
  ).trim();

  if (!configuredPassword) {
    return {
      active: true,
      ok: false,
      httpStatus: 503,
      errorType: 'PREVIEW_AUTH_CONFIG_MISSING',
      detail:
        'Preview authentication is not configured on this server (missing PREVIEW_ADMIN_PASSWORD).',
    };
  }

  const configuredSessionSecret =
    input.sessionSecret !== undefined
      ? input.sessionSecret
      : process.env.SESSION_SECRET || process.env.SECRET_KEY || '';

  if (!isStrongSessionSecret(configuredSessionSecret)) {
    return {
      active: true,
      ok: false,
      httpStatus: 503,
      errorType: 'SESSION_SECRET_INVALID',
      detail:
        'Server session signing secret (SESSION_SECRET) is missing or insufficiently strong (minimum 32 characters required).',
    };
  }

  const normalizedId = String(input.employeeId || '').trim().toUpperCase();
  const candidatePass = String(input.password || '').trim();
  const idMatches =
    normalizedId === 'EMP001' || (Boolean(input.allowAdminAlias) && normalizedId === 'ADMIN');

  if (!idMatches || !candidatePass || !timingSafePasswordEquals(candidatePass, configuredPassword)) {
    return {
      active: true,
      ok: false,
      httpStatus: 401,
      errorType: 'INVALID_CREDENTIALS',
      detail: 'Access Denied: Invalid credentials.',
    };
  }

  return {
    active: true,
    ok: true,
    user: {
      id: 'usr-admin-01',
      employee_id: 'EMP001',
      full_name: 'Chief Administrator',
      email: 'admin@desireenergy.com',
      phone: '+91 98290 00001',
      role: 'Administrator',
      department: 'Admin',
      status: 'Active',
      permissions: [
        'eligibility',
        'ai_analysis',
        'cost_estimation',
        'bid_decision',
        'bid_details',
        'tender_result',
        'admin',
      ],
    },
  };
}
