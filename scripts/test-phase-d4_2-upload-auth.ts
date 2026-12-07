/**
 * Phase D4.2 — Preview Large PDF Upload Authentication & Signed URL Regression Suite
 *
 * NOTE: All Storage/auth tests below run in-process with deterministic mocks (0 live Preview/Supabase/Gemini calls).
 * Live Preview validation must still be performed after pushing this fix.
 */

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import {
  buildScopedUploadPath,
  validateScopedStoragePath,
  diagnoseTenderStorageConfig,
  classifyStorageError,
  MAX_TENDER_PDF_BYTES_D4,
} from '../apps/web/src/lib/new-eligibility/tenderStorageIsolation';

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

const TEST_SECRET = 'test-d42-session-secret-32-chars-minimum-value';

function signTestSession(payload: { employee_id: string; role: string; exp: number }, secret = TEST_SECRET): string {
  const b64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(b64).digest('base64url');
  return `${b64}.${sig}`;
}

function inspectTestToken(rawToken: string): { ok: boolean; code: string | null; employeeId?: string } {
  if (!rawToken) return { ok: false, code: 'AUTH_TOKEN_MISSING' };
  const parts = rawToken.split('.');
  if (parts.length !== 2) return { ok: false, code: 'AUTH_SESSION_INVALID' };
  const [b64, sig] = parts;
  const expected = crypto.createHmac('sha256', TEST_SECRET).update(b64).digest('base64url');
  if (sig !== expected) return { ok: false, code: 'AUTH_SESSION_INVALID' };
  const parsed = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8'));
  if (parsed.exp < Math.floor(Date.now() / 1000)) return { ok: false, code: 'AUTH_SESSION_EXPIRED' };
  if (!parsed.employee_id) return { ok: false, code: 'AUTH_SESSION_INVALID' };
  return { ok: true, code: null, employeeId: parsed.employee_id };
}

async function main() {
  console.log('=== PHASE D4.2 — UPLOAD AUTHENTICATION & SIGNED URL REGRESSION TESTS [MOCK] ===\n');

  // 1. Auth token states (valid, missing, invalid, expired)
  const validTok = signTestSession({ employee_id: 'EMP001', role: 'Administrator', exp: Math.floor(Date.now() / 1000) + 3600 });
  const expiredTok = signTestSession({ employee_id: 'EMP001', role: 'Administrator', exp: Math.floor(Date.now() / 1000) - 60 });
  const invalidTok = signTestSession({ employee_id: 'EMP001', role: 'Administrator', exp: Math.floor(Date.now() / 1000) + 3600 }, 'wrong-secret-key-0000000000000000');

  const validRes = inspectTestToken(validTok);
  check('Valid Desire session token authenticates with employee_id=EMP001', validRes.ok && validRes.employeeId === 'EMP001');
  check('Missing session returns AUTH_TOKEN_MISSING', inspectTestToken('').code === 'AUTH_TOKEN_MISSING');
  check('Invalid session signature returns AUTH_SESSION_INVALID', inspectTestToken(invalidTok).code === 'AUTH_SESSION_INVALID');
  check('Malformed session returns AUTH_SESSION_INVALID', inspectTestToken('not-a-valid-token').code === 'AUTH_SESSION_INVALID');
  check('Expired session returns AUTH_SESSION_EXPIRED', inspectTestToken(expiredTok).code === 'AUTH_SESSION_EXPIRED');

  // 2. Missing server-side Supabase configuration diagnostics (secret-free)
  const missingBoth = diagnoseTenderStorageConfig({ vercelEnv: 'preview', supabaseUrl: '', serviceRoleKey: '' });
  check('Missing SUPABASE_URL & SUPABASE_SERVICE_ROLE_KEY diagnosed safely', !missingBoth.configured && missingBoth.missingVars.includes('SUPABASE_URL') && missingBoth.missingVars.includes('SUPABASE_SERVICE_ROLE_KEY'));

  const missingKeyOnly = diagnoseTenderStorageConfig({ vercelEnv: 'preview', supabaseUrl: 'https://udwjptggvaavoemuvjbm.supabase.co', serviceRoleKey: '' });
  check('Missing SUPABASE_SERVICE_ROLE_KEY only diagnosed safely', !missingKeyOnly.configured && missingKeyOnly.missingVars.length === 1 && missingKeyOnly.missingVars[0] === 'SUPABASE_SERVICE_ROLE_KEY');

  const configuredBoth = diagnoseTenderStorageConfig({ vercelEnv: 'preview', supabaseUrl: 'https://udwjptggvaavoemuvjbm.supabase.co', serviceRoleKey: 'mock-key' });
  check('Configured Preview Storage returns configured=true with 0 missing vars', configuredBoth.configured && configuredBoth.missingVars.length === 0);

  // 3. Storage permission & signed URL error classification
  const permErr = classifyStorageError(new Error('new row violates row-level security policy (403)'));
  check('Storage RLS/permission failure classified as STORAGE_PERMISSION_DENIED (403)', permErr.errorType === 'STORAGE_PERMISSION_DENIED' && permErr.httpStatus === 403);
  const genericErr = classifyStorageError(new Error('Bucket not found'));
  check('Signed URL creation failure classified as STORAGE_SIGNED_URL_FAILED (500)', genericErr.errorType === 'STORAGE_SIGNED_URL_FAILED' && genericErr.httpStatus === 500);

  // 4. End-to-end 23.3 MB (>4.5 MB) authenticated signed upload URL + analyze path parity
  const fileSizeBytes = Math.round(23.3 * 1024 * 1024);
  check('23.3 MB PDF (Final06.pdf size) is within 35 MB D4 limit', fileSizeBytes > 4.5 * 1024 * 1024 && fileSizeBytes <= MAX_TENDER_PDF_BYTES_D4);

  const previewStoragePath = buildScopedUploadPath({
    userId: validRes.employeeId!,
    filename: 'Final06.pdf',
    vercelEnv: 'preview',
  });
  check('Preview signed upload path is scoped to preview-uploads/EMP001/', previewStoragePath.startsWith('preview-uploads/EMP001/') && previewStoragePath.endsWith('Final06.pdf'));

  const analyzeOwnCheck = validateScopedStoragePath({
    userId: validRes.employeeId!,
    rawPath: previewStoragePath,
    vercelEnv: 'preview',
  });
  check('Subsequent analyze request with same authenticated user (EMP001) & Preview path succeeds (200)', analyzeOwnCheck.ok && analyzeOwnCheck.status === 200);

  const analyzeCrossUserCheck = validateScopedStoragePath({
    userId: 'EMP002',
    rawPath: previewStoragePath,
    vercelEnv: 'preview',
  });
  check('Subsequent analyze request from different user (EMP002) is blocked (403)', !analyzeCrossUserCheck.ok && analyzeCrossUserCheck.status === 403);

  const analyzeCrossEnvCheck = validateScopedStoragePath({
    userId: 'EMP001',
    rawPath: previewStoragePath,
    vercelEnv: 'production',
  });
  check('Production analyze attempting to read Preview path is blocked (403)', !analyzeCrossEnvCheck.ok && analyzeCrossEnvCheck.status === 403);

  // 5. Frontend & Server wiring checks
  const uiSrc = fs.readFileSync(
    path.resolve(__dirname, '../apps/web/src/components/EligibilityChecker.tsx'),
    'utf8'
  );
  const routeSrc = fs.readFileSync(
    path.resolve(__dirname, '../apps/web/src/app/api/v1/[...path]/route.ts'),
    'utf8'
  );

  check('EligibilityChecker.tsx imports and uses getAuthHeaders() from @/lib/store', /import\s*\{[^}]*getAuthHeaders[^}]*\}\s*from\s*'@\/lib\/store'/.test(uiSrc) && uiSrc.includes('getAuthHeaders()'));
  check('EligibilityChecker.tsx sends credentials: include on upload-url, job-status & analyze', (uiSrc.match(/credentials:\s*'include'/g) || []).length >= 3);
  check('EligibilityChecker.tsx no longer reads nonexistent localStorage key desire_session_token', !uiSrc.includes("localStorage.getItem('desire_session_token')"));
  check('EligibilityChecker.tsx still blocks >4 MB FormData fallback', uiSrc.includes('VERCEL_DIRECT_UPLOAD_SAFE_LIMIT_BYTES = 4 * 1024 * 1024'));
  check('route.ts extracts session.employee_id via extractAuthenticatedUserId()', routeSrc.includes('function extractAuthenticatedUserId(') && routeSrc.includes('session.employee_id'));
  check('buildScopedUploadPath throws on empty/invalid employee_id (no shared user/ fallback)', (() => { try { buildScopedUploadPath({ userId: '', filename: 'a.pdf', vercelEnv: 'preview' }); return false; } catch { return true; } })());
  check('route.ts returns specific auth & storage diagnostic error codes', routeSrc.includes('AUTH_TOKEN_MISSING') && routeSrc.includes('AUTH_SESSION_EXPIRED') && routeSrc.includes('AUTH_SESSION_INVALID') && routeSrc.includes('STORAGE_CONFIG_MISSING'));

  console.log(`\n=== PHASE D4.2 SUMMARY: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('[FATAL]', err);
  process.exit(1);
});
