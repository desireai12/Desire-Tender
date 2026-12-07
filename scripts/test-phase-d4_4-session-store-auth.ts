/**
 * Phase D4.4 — Real Store & Session Token Auth Integration Test Suite
 *
 * Imports and executes the ACTUAL `apps/web/src/lib/store.ts` functions against a simulated
 * browser `window` / `localStorage` / `document.cookie` environment and verifies end-to-end
 * header forwarding, token preservation, expiry handling, and scoped upload/job-status/analyze auth.
 *
 * NOTE: Runs in-process with controlled test tokens (0 live Vercel/Supabase/Gemini calls).
 */

import * as crypto from 'crypto';
import {
  saveUserSession,
  saveAdminSession,
  clearUserSession,
  clearAdminSession,
  getSessionToken,
  getAuthHeaders,
  getSessionAuthDiagnostics,
} from '../apps/web/src/lib/store';
import {
  buildScopedUploadPath,
  buildScopedCheckpointPath,
  validateScopedStoragePath,
} from '../apps/web/src/lib/new-eligibility/tenderStorageIsolation';
import {
  evaluatePreviewAdminLogin,
  isStrongSessionSecret,
} from '../apps/web/src/lib/new-eligibility/previewAuthGuard';

let passed = 0;
let failed = 0;

function check(name: string, cond: boolean, detail?: string) {
  if (cond) {
    passed++;
    console.log(`  [PASS] ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    failed++;
    console.error(`  [FAIL] ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

// Controlled in-memory browser storage shim for testing real store.ts code
const memStorage = new Map<string, string>();
let memCookie = '';

(globalThis as any).window = {
  dispatchEvent: () => true,
};
(globalThis as any).Event = class MockEvent {
  type: string;
  constructor(t: string) {
    this.type = t;
  }
};
(globalThis as any).localStorage = {
  getItem: (k: string) => (memStorage.has(k) ? memStorage.get(k)! : null),
  setItem: (k: string, v: string) => memStorage.set(k, String(v)),
  removeItem: (k: string) => memStorage.delete(k),
  clear: () => memStorage.clear(),
};
(globalThis as any).document = {};
Object.defineProperty((globalThis as any).document, 'cookie', {
  get: () => memCookie,
  set: (v: string) => {
    const pair = String(v).split(';')[0];
    if (String(v).includes('max-age=0')) {
      memCookie = '';
    } else {
      memCookie = pair;
    }
  },
  configurable: true,
});

const TEST_SECRET = 'd44-controlled-test-secret-at-least-32-chars';

function createControlledToken(employee_id: string, role: string, ttlSeconds: number, secret = TEST_SECRET): string {
  const payload = { employee_id, role, exp: Math.floor(Date.now() / 1000) + ttlSeconds };
  const b64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(b64).digest('base64url');
  return `${b64}.${sig}`;
}

function verifyControlledHeaders(headers: Record<string, string>): {
  ok: boolean;
  code: string | null;
  employeeId: string | null;
} {
  const auth = headers['Authorization'] || headers['authorization'] || '';
  const xTok = headers['x-session-token'] || '';
  const raw = auth.startsWith('Bearer ') ? auth.slice(7).trim() : xTok.trim();
  if (!raw) return { ok: false, code: 'AUTH_TOKEN_MISSING', employeeId: null };
  const parts = raw.split('.');
  if (parts.length !== 2) return { ok: false, code: 'AUTH_SESSION_INVALID', employeeId: null };
  const [b64, sig] = parts;
  const expected = crypto.createHmac('sha256', TEST_SECRET).update(b64).digest('base64url');
  if (sig !== expected) return { ok: false, code: 'AUTH_SESSION_INVALID', employeeId: null };
  const parsed = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8'));
  if (parsed.exp < Math.floor(Date.now() / 1000)) return { ok: false, code: 'AUTH_SESSION_EXPIRED', employeeId: null };
  return { ok: true, code: null, employeeId: parsed.employee_id || null };
}

function resetBrowser() {
  memStorage.clear();
  memCookie = '';
}

async function main() {
  console.log('=== PHASE D4.4 — REAL STORE.TS & AUTH HEADER INTEGRATION TESTS [CONTROLLED] ===\n');

  const sampleUser: any = {
    id: 'usr-emp002',
    employee_id: 'EMP002',
    full_name: 'Tender Engineer',
    email: 'eng@desireenergy.com',
    role: 'User',
    department: 'Tender Team',
    status: 'Active',
    permissions: ['eligibility'],
    assigned_projects: ['EPC'],
  };

  // 1. Missing token
  resetBrowser();
  check('Missing session -> getSessionToken() is null and getAuthHeaders() is {}', getSessionToken() === null && Object.keys(getAuthHeaders()).length === 0);
  check('Missing session diagnostics report sessionSource=none', getSessionAuthDiagnostics().sessionSource === 'none' && !getSessionAuthDiagnostics().hasValidToken);

  // 2. Logged-in admin session
  resetBrowser();
  const adminToken = createControlledToken('EMP001', 'Administrator', 3600);
  saveAdminSession({ admin_id: 'EMP001', role: 'Admin' }, adminToken);
  const adminHeaders = getAuthHeaders();
  check('Logged-in admin session returns Authorization & x-session-token headers', adminHeaders['Authorization'] === `Bearer ${adminToken}` && adminHeaders['x-session-token'] === adminToken);
  check('Admin session diagnostics report sessionSource=admin_session', getSessionAuthDiagnostics().sessionSource === 'admin_session' && getSessionAuthDiagnostics().hasValidToken);

  // 3. Logged-in regular user session + token preservation on profile update
  resetBrowser();
  const userToken = createControlledToken('EMP002', 'User', 3600);
  saveUserSession(sampleUser, userToken);
  const userHeaders = getAuthHeaders();
  check('Logged-in user session returns Authorization & x-session-token headers', userHeaders['Authorization'] === `Bearer ${userToken}` && userHeaders['x-session-token'] === userToken);

  // Simulate profile update calling saveUserSession(updatedUser) WITHOUT token (the old bug!)
  saveUserSession({ ...sampleUser, full_name: 'Updated Name' });
  check('Calling saveUserSession(user) without token preserves existing valid token', getSessionToken() === userToken);

  // 4. Session restoration after browser refresh (persisted in localStorage)
  const restoredHeaders = getAuthHeaders();
  const verifiedRestored = verifyControlledHeaders(restoredHeaders);
  check('Browser refresh retains valid signed token & employee_id=EMP002', verifiedRestored.ok && verifiedRestored.employeeId === 'EMP002');

  // 5. Expired token rejected by real store.ts
  resetBrowser();
  const expiredToken = createControlledToken('EMP001', 'Administrator', -120);
  saveUserSession(sampleUser, expiredToken);
  check('Expired token is rejected by getSessionToken() and getAuthHeaders()', getSessionToken() === null && Object.keys(getAuthHeaders()).length === 0);

  // 6. Invalid / tampered token rejected by server verifier
  resetBrowser();
  const invalidToken = createControlledToken('EMP001', 'Administrator', 3600, 'tampered-wrong-secret-0000000000000');
  saveUserSession(sampleUser, invalidToken);
  const invalidVerify = verifyControlledHeaders(getAuthHeaders());
  check('Tampered token rejected with AUTH_SESSION_INVALID', !invalidVerify.ok && invalidVerify.code === 'AUTH_SESSION_INVALID');

  // 7. End-to-end Upload URL + Job Status + Analyze + Cross-User Isolation using real getAuthHeaders()
  resetBrowser();
  saveAdminSession({ admin_id: 'EMP001', role: 'Admin' }, adminToken);
  const liveHeaders = getAuthHeaders();
  const reqAuth = verifyControlledHeaders(liveHeaders);
  check('Upload URL request authenticates EMP001 from real getAuthHeaders()', reqAuth.ok && reqAuth.employeeId === 'EMP001');

  const uploadPath = buildScopedUploadPath({ userId: reqAuth.employeeId!, filename: 'Final06.pdf', vercelEnv: 'preview' });
  const checkpointPath = buildScopedCheckpointPath({ userId: reqAuth.employeeId!, jobId: 'job_test_01', vercelEnv: 'preview' });
  check('Upload URL and job-status/checkpoint share preview-uploads/EMP001/ scope', uploadPath.startsWith('preview-uploads/EMP001/') && checkpointPath.startsWith('preview-uploads/EMP001/checkpoints/'));

  check('Analyze request with same authenticated EMP001 succeeds (200)', validateScopedStoragePath({ userId: reqAuth.employeeId!, rawPath: uploadPath, vercelEnv: 'preview' }).status === 200);
  check('Cross-user analyze request (EMP002) is blocked (403)', validateScopedStoragePath({ userId: 'EMP002', rawPath: uploadPath, vercelEnv: 'preview' }).status === 403);

  // 8. Logout clears session cleanly
  clearAdminSession();
  clearUserSession();
  check('Logout clears stored session token', getSessionToken() === null && Object.keys(getAuthHeaders()).length === 0);

  // 9. Phase D4.4.1 — Strict Preview Auth Guard & SESSION_SECRET Hardening
  const strongSecret = 'x9k2m7p4q8r1s5t3v6w0y2z4a6b8c0d2e4f6';
  const configuredPass = 'PreviewOnly!Strong#9921';

  const missingPwd = evaluatePreviewAdminLogin({
    vercelEnv: 'preview',
    isPreviewDatabaseBlocked: true,
    previewAdminPassword: '',
    sessionSecret: strongSecret,
    employeeId: 'EMP001',
    password: 'Desire@1234',
  });
  check('Missing PREVIEW_ADMIN_PASSWORD fails closed (503 PREVIEW_AUTH_CONFIG_MISSING) and rejects Desire@1234', missingPwd.active && !missingPwd.ok && missingPwd.httpStatus === 503 && missingPwd.errorType === 'PREVIEW_AUTH_CONFIG_MISSING');

  const emptyPwd = evaluatePreviewAdminLogin({
    vercelEnv: 'preview',
    isPreviewDatabaseBlocked: true,
    previewAdminPassword: '   ',
    sessionSecret: strongSecret,
    employeeId: 'EMP001',
    password: '   ',
  });
  check('Whitespace-only PREVIEW_ADMIN_PASSWORD fails closed (503 PREVIEW_AUTH_CONFIG_MISSING)', emptyPwd.active && !emptyPwd.ok && emptyPwd.httpStatus === 503 && emptyPwd.errorType === 'PREVIEW_AUTH_CONFIG_MISSING');

  const missingSecret = evaluatePreviewAdminLogin({
    vercelEnv: 'preview',
    isPreviewDatabaseBlocked: true,
    previewAdminPassword: configuredPass,
    sessionSecret: '',
    employeeId: 'EMP001',
    password: configuredPass,
  });
  check('Missing SESSION_SECRET fails closed (503 SESSION_SECRET_INVALID)', missingSecret.active && !missingSecret.ok && missingSecret.httpStatus === 503 && missingSecret.errorType === 'SESSION_SECRET_INVALID');

  const weakSecret = evaluatePreviewAdminLogin({
    vercelEnv: 'preview',
    isPreviewDatabaseBlocked: true,
    previewAdminPassword: configuredPass,
    sessionSecret: 'short-weak-secret',
    employeeId: 'EMP001',
    password: configuredPass,
  });
  check('Weak/short SESSION_SECRET fails closed (503 SESSION_SECRET_INVALID)', weakSecret.active && !weakSecret.ok && weakSecret.httpStatus === 503 && !isStrongSessionSecret('change-me-32-chars-placeholder-value'));

  const prodAttempt = evaluatePreviewAdminLogin({
    vercelEnv: 'production',
    isPreviewDatabaseBlocked: true,
    previewAdminPassword: configuredPass,
    sessionSecret: strongSecret,
    employeeId: 'EMP001',
    password: configuredPass,
  });
  check('Production (VERCEL_ENV=production) CANNOT use Preview credentials (active=false)', !prodAttempt.active);

  const devAttempt = evaluatePreviewAdminLogin({
    vercelEnv: 'development',
    isPreviewDatabaseBlocked: true,
    previewAdminPassword: configuredPass,
    sessionSecret: strongSecret,
    employeeId: 'EMP001',
    password: configuredPass,
  });
  check('Local Development (VERCEL_ENV=development) CANNOT accidentally use Preview credentials (active=false)', !devAttempt.active);

  const validPreviewLogin = evaluatePreviewAdminLogin({
    vercelEnv: 'preview',
    isPreviewDatabaseBlocked: true,
    previewAdminPassword: configuredPass,
    sessionSecret: strongSecret,
    employeeId: 'EMP001',
    password: configuredPass,
  });
  check('Valid Preview login with explicit PREVIEW_ADMIN_PASSWORD & strong SESSION_SECRET succeeds for EMP001', validPreviewLogin.active && validPreviewLogin.ok && validPreviewLogin.user.employee_id === 'EMP001');

  const wrongPreviewPwd = evaluatePreviewAdminLogin({
    vercelEnv: 'preview',
    isPreviewDatabaseBlocked: true,
    previewAdminPassword: configuredPass,
    sessionSecret: strongSecret,
    employeeId: 'EMP001',
    password: 'Desire@1234',
  });
  check('Wrong password (including legacy default Desire@1234) rejected with 401 INVALID_CREDENTIALS', wrongPreviewPwd.active && !wrongPreviewPwd.ok && wrongPreviewPwd.httpStatus === 401);

  console.log(`\n=== PHASE D4.4 SUMMARY: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('[FATAL]', err);
  process.exit(1);
});
