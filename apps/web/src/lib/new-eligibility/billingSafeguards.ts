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
  'gemini-3.8-flash',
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

export interface GeminiQuotaClassification {
  kind:
    | 'BILLING_REQUIRED'
    | 'MODEL_UNAVAILABLE_ON_FREE_TIER'
    | 'HARD_QUOTA_EXHAUSTED'
    | 'TRANSIENT_RATE_LIMIT'
    | 'OTHER';
  userMessage: string;
  retryable: boolean;
}

/**
 * Classifies Gemini API HTTP errors cleanly so quota exhaustion or free-tier restrictions
 * stop safely without infinite retries or paid fallback.
 */
export function classifyGeminiQuotaError(httpStatus: number, errorMessage: string): GeminiQuotaClassification {
  const cleanMsg = redactApiKeyFromMessage(errorMessage || `HTTP ${httpStatus}`);
  const lower = cleanMsg.toLowerCase();

  if (
    httpStatus === 402 ||
    lower.includes('billing') ||
    lower.includes('payment') ||
    lower.includes('credit')
  ) {
    return {
      kind: 'BILLING_REQUIRED',
      userMessage: `Gemini API call blocked: billing/payment is required (${cleanMsg}). Paid API usage is strictly disabled.`,
      retryable: false,
    };
  }

  if (
    (httpStatus === 429 || httpStatus === 403 || httpStatus === 400 || httpStatus === 404) &&
    (/limit:\s*0\b/i.test(cleanMsg) ||
      lower.includes('not available on the free tier') ||
      /free_tier[^\n]*0/i.test(cleanMsg))
  ) {
    return {
      kind: 'MODEL_UNAVAILABLE_ON_FREE_TIER',
      userMessage: `Selected Gemini model is unavailable on this project's Developer API Free Tier (quota limit: 0). Verify free-tier model availability in Google AI Studio without enabling paid billing. Detail: ${cleanMsg}`,
      retryable: false,
    };
  }

  if (
    httpStatus === 429 &&
    (/per\s*day|requestsperday|\brpd\b|daily/i.test(cleanMsg) ||
      /quota exceeded.*day/i.test(cleanMsg))
  ) {
    return {
      kind: 'HARD_QUOTA_EXHAUSTED',
      userMessage: `Gemini Free Tier daily quota is exhausted (${cleanMsg}). Execution stopped safely with zero paid fallback.`,
      retryable: false,
    };
  }

  if (httpStatus === 429 || httpStatus === 503) {
    return {
      kind: 'TRANSIENT_RATE_LIMIT',
      userMessage: `Gemini Free Tier transient rate limit (${cleanMsg}).`,
      retryable: true,
    };
  }

  return {
    kind: 'OTHER',
    userMessage: cleanMsg,
    retryable: false,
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

