/**
 * DESIRE TENDER — BILLING SAFEGUARDS & ZERO-COST POLICY ENFORCEMENT
 * Phase 4A: Developer API Free-Tier Verification & Gate
 *
 * Enforces strict zero additional spending policy:
 * 1. VERIFIED_FREE permits requests ONLY when Developer API project tier is confirmed free.
 * 2. PAID blocks all requests.
 * 3. UNKNOWN blocks requests until verification is performed.
 * 4. BLOCKED blocks requests.
 * 5. Model fallbacks are restricted to verified free-tier models (never fallback to paid models).
 * 6. Estimated commercial cost and actual payable cost are accounted separately.
 * 7. Actual payable cost is NEVER blindly assumed to be zero without verified status.
 * 8. Google AI Pro subscription is NEVER treated as proof of free Developer API quota.
 */

import type { BillingVerificationStatus } from './dbTypes';

export class BillingPolicyViolationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BillingPolicyViolationError';
  }
}

export interface DeveloperApiProjectInfo {
  apiKeyPresent: boolean;
  developerApiProjectTier: 'FREE' | 'PAID' | 'PAYG' | 'UNKNOWN';
  hasGoogleAiProSubscription: boolean; // Note: Pro subscription != Developer API free quota
  modelName: string;
}

export interface CostAccountingResult {
  inputTokens: number;
  outputTokens: number;
  commercialRateInputPerM: number;
  commercialRateOutputPerM: number;
  estimatedCostUsd: number;
  actualChargeUsd: number;
  billingStatus: BillingVerificationStatus;
}

export const ALLOWED_AI_PROVIDER = 'GOOGLE_GEMINI_DEVELOPER_API';
export const ALLOWED_GEMINI_API_ORIGIN = 'https://generativelanguage.googleapis.com';

/**
 * Redacts any API key query parameter or Google API key token from log/error messages.
 */
export function redactApiKeyFromMessage(message: string): string {
  return String(message || '')
    .replace(/([?&]key=)[^&\s"']+/gi, '$1[REDACTED_API_KEY]')
    .replace(/AIzaSy[0-9A-Za-z_-]{15,}/g, '[REDACTED_API_KEY]');
}

/**
 * Enforces strict single-provider policy: Google Gemini Developer API only.
 * Blocks OpenAI, Anthropic, AWS Textract, Azure Document Intelligence, Vertex AI, etc.
 */
export function assertGoogleGeminiOnlyEndpoint(endpointUrl: string): void {
  let parsed: URL;
  try {
    parsed = new URL(endpointUrl);
  } catch {
    throw new BillingPolicyViolationError(
      '[PROVIDER_POLICY_VIOLATION] Invalid AI endpoint URL. Only Google Gemini Developer API is permitted.'
    );
  }
  if (parsed.origin !== ALLOWED_GEMINI_API_ORIGIN) {
    throw new BillingPolicyViolationError(
      `[PROVIDER_POLICY_VIOLATION] External or separately billed provider origin '${parsed.origin}' is strictly forbidden. Only '${ALLOWED_GEMINI_API_ORIGIN}' (${ALLOWED_AI_PROVIDER}) is allowed.`
    );
  }
}

/**
 * Verified list of models permissible under Developer API Free Tier for our project.
 */
export const PERMISSIBLE_FREE_MODELS = new Set([
  'gemini-3.1-flash-lite',
  'gemini-3.5-flash-lite',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.0-flash-exp',
  'gemini-1.5-flash',
  'gemini-1.5-flash-8b',
]);

/**
 * Explicitly blocked paid-only, retired, or external third-party models.
 */
export const PAID_ONLY_OR_BLOCKED_MODELS = new Set([
  'gemini-2.5-pro',
  'gemini-1.5-pro',
  'gemini-3.6-pro',
  'gemini-4-argon',
  'gpt-4o',
  'gpt-4.1',
  'claude-3-5-sonnet',
  'claude-sonnet-4',
  'amazon-textract',
  'azure-document-intelligence',
]);

export type GeminiErrorKind =
  | 'BILLING_REQUIRED'
  | 'MODEL_UNAVAILABLE_ON_FREE_TIER'
  | 'HARD_QUOTA_EXHAUSTED'
  | 'MODEL_OVERLOADED'
  | 'RPM_RATE_LIMIT'
  | 'TPM_RATE_LIMIT'
  | 'TRANSIENT_RATE_LIMIT'
  | 'AUTH_OR_PERMISSION_ERROR'
  | 'OTHER';

export interface GeminiQuotaClassification {
  kind: GeminiErrorKind;
  userMessage: string;
  retryable: boolean;
  recommendedPauseStatus: 'PAUSED_RETRY' | 'PAUSED_QUOTA' | 'FAILED';
  recommendedRetryAfterMs?: number | null;
}

/**
 * Extracts a retry delay (in ms) from HTTP `Retry-After` header or Google RPC `error.details[].retryDelay`.
 * Returns null if no explicit delay was provided.
 */
export function parseGeminiRetryAfterMs(
  retryAfterHeader?: string | null,
  errorBody?: any,
  errorMessage?: string | null
): number | null {
  if (retryAfterHeader) {
    const trimmed = String(retryAfterHeader).trim();
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      const secs = Number(trimmed);
      if (Number.isFinite(secs) && secs >= 0) return Math.round(secs * 1000);
    } else {
      const parsedDate = Date.parse(trimmed);
      if (Number.isFinite(parsedDate)) {
        const diff = parsedDate - Date.now();
        if (diff > 0) return diff;
      }
    }
  }

  const details = errorBody?.error?.details;
  if (Array.isArray(details)) {
    for (const d of details) {
      if (typeof d?.retryDelay === 'string') {
        const m = d.retryDelay.trim().match(/^(\d+(?:\.\d+)?)s$/i);
        if (m) {
          const secs = Number(m[1]);
          if (Number.isFinite(secs) && secs >= 0) return Math.round(secs * 1000);
        }
      }
    }
  }

  // Also parse human-readable retry duration embedded in Google 429 messages,
  // e.g. "Please retry in 2h27m28.759621759s." or "Please retry in 42.5s."
  const msgSource =
    (typeof errorMessage === 'string' && errorMessage) ||
    (typeof errorBody?.error?.message === 'string' && errorBody.error.message) ||
    '';
  if (msgSource) {
    const hmsMatch = msgSource.match(
      /retry\s+in\s+(?:(\d+)h)?(?:(\d+)m)?(\d+(?:\.\d+)?)s/i
    );
    if (hmsMatch) {
      const hours = hmsMatch[1] ? Number(hmsMatch[1]) : 0;
      const mins = hmsMatch[2] ? Number(hmsMatch[2]) : 0;
      const secs = hmsMatch[3] ? Number(hmsMatch[3]) : 0;
      const totalSeconds = hours * 3600 + mins * 60 + secs;
      if (Number.isFinite(totalSeconds) && totalSeconds >= 0) {
        return Math.round(totalSeconds * 1000);
      }
    }
  }

  return null;
}

/**
 * Computes conservative exponential backoff with jitter, honoring explicit Retry-After when larger.
 */
export function computeBackoffWithJitterMs(
  attempt: number,
  options?: { baseMs?: number; maxMs?: number; retryAfterMs?: number | null; jitterMs?: number }
): number {
  const baseMs = options?.baseMs ?? 2500;
  const maxMs = options?.maxMs ?? 15000;
  const jitterCap = options?.jitterMs ?? 750;
  const expMs = Math.min(maxMs, baseMs * Math.pow(2, Math.max(0, attempt - 1)));
  const jitter = Math.round(Math.random() * jitterCap);
  const candidate = expMs + jitter;
  if (typeof options?.retryAfterMs === 'number' && options.retryAfterMs > 0) {
    return Math.min(maxMs, Math.max(candidate, options.retryAfterMs));
  }
  return Math.min(maxMs, candidate);
}

/**
 * Classifies Gemini API HTTP errors cleanly so model overload, RPM/TPM limits, daily RPD exhaustion,
 * and auth/billing errors are handled distinctly without infinite retries or paid fallback.
 */
export function classifyGeminiQuotaError(
  httpStatus: number,
  errorMessage: string,
  retryAfterMs?: number | null
): GeminiQuotaClassification {
  const cleanMsg = redactApiKeyFromMessage(errorMessage || `HTTP ${httpStatus}`);
  const lower = cleanMsg.toLowerCase();
  const effectiveRetryAfterMs =
    typeof retryAfterMs === 'number' && Number.isFinite(retryAfterMs) && retryAfterMs >= 0
      ? retryAfterMs
      : parseGeminiRetryAfterMs(null, null, cleanMsg);

  if (httpStatus === 402) {
    return {
      kind: 'BILLING_REQUIRED',
      userMessage: `Gemini API call blocked: billing/payment is required (${cleanMsg}). Paid API usage is strictly disabled.`,
      retryable: false,
      recommendedPauseStatus: 'PAUSED_QUOTA',
      recommendedRetryAfterMs: effectiveRetryAfterMs,
    };
  }

  if (
    httpStatus === 401 ||
    (httpStatus === 403 &&
      (lower.includes('api key') ||
        lower.includes('permission') ||
        lower.includes('unauthenticated') ||
        lower.includes('forbidden'))) ||
    (httpStatus === 400 && lower.includes('api key not valid'))
  ) {
    return {
      kind: 'AUTH_OR_PERMISSION_ERROR',
      userMessage: `Gemini API authentication or permission error (${cleanMsg}). Verify server GEMINI_API_KEY configuration.`,
      retryable: false,
      recommendedPauseStatus: 'FAILED',
      recommendedRetryAfterMs: null,
    };
  }

  if (
    (httpStatus === 429 || httpStatus === 403 || httpStatus === 400 || httpStatus === 404) &&
    (/limit:\s*0\b/i.test(cleanMsg) ||
      lower.includes('not available on the free tier') ||
      /free_tier[^\n]*\blimit:\s*0\b/i.test(cleanMsg))
  ) {
    return {
      kind: 'MODEL_UNAVAILABLE_ON_FREE_TIER',
      userMessage: `Selected Gemini model is unavailable on this project's Developer API Free Tier (quota limit: 0). Verify free-tier model availability in Google AI Studio without enabling paid billing. Detail: ${cleanMsg}`,
      retryable: false,
      recommendedPauseStatus: 'PAUSED_QUOTA',
      recommendedRetryAfterMs: null,
    };
  }

  // IMPORTANT: Classify HTTP 429 Free Tier quota & rate-limit errors BEFORE generic "billing"
  // substring checks because Google's standard 429 quota message includes
  // "please check your plan and billing details".
  if (
    httpStatus === 429 &&
    (/tokens?\s*per\s*minute|tokensperminute|\btpm\b|input_token_count/i.test(cleanMsg))
  ) {
    return {
      kind: 'TPM_RATE_LIMIT',
      userMessage: `Gemini Free Tier tokens-per-minute (TPM) limit reached (${cleanMsg}). Checkpoint preserved for safe retry.`,
      retryable: true,
      recommendedPauseStatus: 'PAUSED_RETRY',
      recommendedRetryAfterMs: effectiveRetryAfterMs,
    };
  }

  if (
    httpStatus === 429 &&
    (/requests?\s*per\s*minute|requestsperminute|\brpm\b/i.test(cleanMsg))
  ) {
    return {
      kind: 'RPM_RATE_LIMIT',
      userMessage: `Gemini Free Tier requests-per-minute (RPM) limit reached (${cleanMsg}). Checkpoint preserved for safe retry.`,
      retryable: true,
      recommendedPauseStatus: 'PAUSED_RETRY',
      recommendedRetryAfterMs: effectiveRetryAfterMs,
    };
  }

  if (
    httpStatus === 429 &&
    (/per\s*day|requestsperday|\brpd\b|daily|generate_content_free_tier_requests/i.test(cleanMsg) ||
      /quota exceeded.*day/i.test(cleanMsg))
  ) {
    return {
      kind: 'HARD_QUOTA_EXHAUSTED',
      userMessage: `Gemini Free Tier daily quota is exhausted (${cleanMsg}). Execution paused safely with zero paid fallback.`,
      retryable: false,
      recommendedPauseStatus: 'PAUSED_QUOTA',
      recommendedRetryAfterMs: effectiveRetryAfterMs,
    };
  }

  if (
    httpStatus === 503 ||
    lower.includes('high demand') ||
    lower.includes('spikes in demand') ||
    lower.includes('overloaded') ||
    lower.includes('temporarily unavailable') ||
    lower.includes('service unavailable')
  ) {
    return {
      kind: 'MODEL_OVERLOADED',
      userMessage: `Gemini model temporarily overloaded due to high demand (${cleanMsg}). Checkpoint preserved for safe retry.`,
      retryable: true,
      recommendedPauseStatus: 'PAUSED_RETRY',
      recommendedRetryAfterMs: effectiveRetryAfterMs,
    };
  }

  if (httpStatus === 429) {
    return {
      kind: 'TRANSIENT_RATE_LIMIT',
      userMessage: `Gemini Free Tier transient rate limit (${cleanMsg}). Checkpoint preserved for safe retry.`,
      retryable: true,
      recommendedPauseStatus: 'PAUSED_RETRY',
      recommendedRetryAfterMs: effectiveRetryAfterMs,
    };
  }

  if (
    lower.includes('billing') ||
    lower.includes('payment') ||
    lower.includes('credit')
  ) {
    return {
      kind: 'BILLING_REQUIRED',
      userMessage: `Gemini API call blocked: billing/payment is required (${cleanMsg}). Paid API usage is strictly disabled.`,
      retryable: false,
      recommendedPauseStatus: 'PAUSED_QUOTA',
      recommendedRetryAfterMs: effectiveRetryAfterMs,
    };
  }

  return {
    kind: 'OTHER',
    userMessage: cleanMsg,
    retryable: false,
    recommendedPauseStatus: 'FAILED',
    recommendedRetryAfterMs: null,
  };
}

/**
 * Verifies free-tier eligibility based on explicit Developer API project attributes.
 *
 * CRITICAL POLICY: Google AI Pro subscription grants consumer web access and does NOT
 * confer free quota on the Gemini Developer API (AI Studio / Cloud). The Developer API
 * project tier itself must be checked.
 */
export function verifyDeveloperApiFreeTier(project: DeveloperApiProjectInfo): BillingVerificationStatus {
  if (!project.apiKeyPresent) {
    return 'BLOCKED';
  }

  // Reject paid-only or external provider models immediately
  if (PAID_ONLY_OR_BLOCKED_MODELS.has(project.modelName)) {
    return project.modelName.startsWith('gemini-') ? 'PAID' : 'BLOCKED';
  }

  // Reject paid developer projects
  if (project.developerApiProjectTier === 'PAID' || project.developerApiProjectTier === 'PAYG') {
    return 'PAID';
  }

  // Reject unverified developer tiers
  if (project.developerApiProjectTier === 'UNKNOWN') {
    return 'UNKNOWN';
  }

  // Verify the model itself is covered under free-tier quota
  if (!PERMISSIBLE_FREE_MODELS.has(project.modelName)) {
    return 'BLOCKED';
  }

  // Only if developer project tier is explicitly 'FREE' and model is allowed
  if (project.developerApiProjectTier === 'FREE') {
    return 'VERIFIED_FREE';
  }

  return 'BLOCKED';
}

/**
 * Gate function that decides whether an API request is permitted to execute.
 */
export function enforceBillingGate(status: BillingVerificationStatus): { permitted: boolean; reason?: string } {
  switch (status) {
    case 'VERIFIED_FREE':
      return { permitted: true };
    case 'PAID':
      return {
        permitted: false,
        reason: 'Execution BLOCKED: Model requires paid Developer API quota. Strict zero-cost policy forbids paid API calls.',
      };
    case 'UNKNOWN':
      return {
        permitted: false,
        reason: 'Execution BLOCKED: Billing status is UNKNOWN. Free-tier eligibility must be verified before making calls.',
      };
    case 'BLOCKED':
      return {
        permitted: false,
        reason: 'Execution BLOCKED: API call is blocked by billing safeguard policy.',
      };
    default:
      return {
        permitted: false,
        reason: `Execution BLOCKED: Unrecognized billing status '${status}'.`,
      };
  }
}

/**
 * Validates that any candidate model fallback does not violate free-tier restrictions.
 */
export function validateModelFallbackSafety(primaryModel: string, fallbackModel: string): void {
  if (!PERMISSIBLE_FREE_MODELS.has(primaryModel)) {
    throw new BillingPolicyViolationError(
      `Primary model '${primaryModel}' is not on the verified free-tier model list.`
    );
  }
  if (!PERMISSIBLE_FREE_MODELS.has(fallbackModel)) {
    throw new BillingPolicyViolationError(
      `Fallback model '${fallbackModel}' is not on the verified free-tier model list. Fallback cannot risk paid usage.`
    );
  }
}

/**
 * Calculates benchmarked commercial cost vs actual payable charge.
 *
 * NEVER hardcodes actual payable cost to zero without VERIFIED_FREE status.
 */
export function calculateCostAccounting(
  inputTokens: number,
  outputTokens: number,
  billingStatus: BillingVerificationStatus,
  rates: { inputPerM: number; outputPerM: number } = { inputPerM: 0.075, outputPerM: 0.30 }
): CostAccountingResult {
  const estimatedCostUsd =
    (inputTokens / 1_000_000) * rates.inputPerM +
    (outputTokens / 1_000_000) * rates.outputPerM;

  let actualChargeUsd: number;

  if (billingStatus === 'VERIFIED_FREE') {
    // When free-tier is verified, developer API charge is zero
    actualChargeUsd = 0.000000;
  } else if (billingStatus === 'PAID') {
    // If paid, actual charge equals commercial cost (which would be billed)
    actualChargeUsd = estimatedCostUsd;
  } else {
    // UNKNOWN or BLOCKED: throw or indicate indeterminate actual cost
    throw new BillingPolicyViolationError(
      `Cannot determine actual payable cost for unverified billing status: '${billingStatus}'.`
    );
  }

  return {
    inputTokens,
    outputTokens,
    commercialRateInputPerM: rates.inputPerM,
    commercialRateOutputPerM: rates.outputPerM,
    estimatedCostUsd: Number(estimatedCostUsd.toFixed(6)),
    actualChargeUsd: Number(actualChargeUsd.toFixed(6)),
    billingStatus,
  };
}

export interface LegacyGeminiBillingGateResult {
  permitted: boolean;
  billingStatus: BillingVerificationStatus | 'PRODUCTION_LEGACY_PASSTHROUGH';
  runtimeEnv: 'production' | 'preview' | 'development';
  bypassedForProductionLegacy: boolean;
  reason?: string;
}

/**
 * Shared Legacy Gemini billing safeguard:
 * - Preserves existing Legacy Production behavior when VERCEL_ENV === 'production'.
 * - In Preview and all non-Production environments, enforces the strict zero-cost billing gate
 *   (`verifyDeveloperApiFreeTier` + `enforceBillingGate`) defaulting to tier `'UNKNOWN'`.
 * - Note: The new Vision pipeline (`geminiVisionClient.ts`) enforces its strict gate in ALL environments.
 */
export function evaluateLegacyGeminiBillingGate(params: {
  apiKeyPresent: boolean;
  modelName: string;
  developerApiProjectTier?: 'FREE' | 'PAID' | 'PAYG' | 'UNKNOWN';
  hasGoogleAiProSubscription?: boolean;
  vercelEnv?: string;
}): LegacyGeminiBillingGateResult {
  const rawEnv = (
    params.vercelEnv ??
    process.env.VERCEL_ENV ??
    process.env.NEXT_PUBLIC_VERCEL_ENV ??
    ''
  )
    .trim()
    .toLowerCase();

  const runtimeEnv: 'production' | 'preview' | 'development' =
    rawEnv === 'production' ? 'production' : rawEnv === 'preview' ? 'preview' : 'development';

  if (runtimeEnv === 'production') {
    return {
      permitted: true,
      billingStatus: 'PRODUCTION_LEGACY_PASSTHROUGH',
      runtimeEnv,
      bypassedForProductionLegacy: true,
    };
  }

  const billingStatus = verifyDeveloperApiFreeTier({
    apiKeyPresent: params.apiKeyPresent,
    developerApiProjectTier: params.developerApiProjectTier ?? 'UNKNOWN',
    hasGoogleAiProSubscription: Boolean(params.hasGoogleAiProSubscription),
    modelName: params.modelName,
  });
  const gate = enforceBillingGate(billingStatus);

  return {
    permitted: gate.permitted,
    billingStatus,
    runtimeEnv,
    bypassedForProductionLegacy: false,
    reason: gate.reason,
  };
}

