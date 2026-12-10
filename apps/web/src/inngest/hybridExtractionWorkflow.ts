/**
 * Inngest Durable Function: Hybrid Tender Eligibility Extraction (Phase D4.4.47)
 *
 * Processes D4.4.46 hybrid extraction (`TEXT_ONLY_SEMANTIC` + `VISION_MULTIMODAL`)
 * via bounded Inngest `step.run` / `step.sleep` durability under:
 *  - Single-flight concurrency per `event.data.workflowKey` (`limit: 1`)
 *  - Event idempotency per `event.data.idempotencyKey`
 *  - Strictly `gemini-3.1-flash-lite` on Gemini Developer API Free Tier
 *  - Employee-scoped private Supabase Storage (`tender-documents` bucket only; zero SQL mutations)
 */

import { inngest } from './client';
import {
  createScopedTenderStorageService,
  diagnoseTenderStorageConfig,
  resolveTenderStorageEnvironment,
  type ScopedTenderStorageService,
} from '../lib/new-eligibility/tenderStorageIsolation';
import {
  DURABLE_STEP_MAX_RETRIES,
  DURABLE_STEP_REQUEST_TIMEOUT_MS,
  executeDurableHybridExtractionWorkflow,
  type DurableHybridStartEventData,
  type DurableStepRuntime,
  type DurableWorkflowExecutionOutcome,
} from '../lib/new-eligibility/durableHybridOrchestration';
import { resolveConfiguredEligibilityGeminiModel } from '../lib/eligibility.config';
import { runAutomaticAssessmentForDurableJob } from '../lib/new-eligibility/visionEligibilityPipeline';

export async function runHybridExtractionWorkflowHandler(params: {
  data: DurableHybridStartEventData;
  step: {
    run: <T>(id: string, fn: () => Promise<T>) => Promise<T> | any;
    sleep: (id: string, duration: string) => Promise<void> | any;
  };
  storageOverride?: ScopedTenderStorageService;
  vercelEnvOverride?: string;
}): Promise<Omit<DurableWorkflowExecutionOutcome, 'consolidated'>> {
  const data = params.data;
  const serverEnvironment = resolveTenderStorageEnvironment(params.vercelEnvOverride);

  // Fail closed before accessing Storage if event payload environment does not match server environment
  if (!data?.environment || data.environment !== serverEnvironment) {
    throw new Error(
      `[DURABLE_ENVIRONMENT_MISMATCH] Event environment '${String(data?.environment || '')}' does not match server environment '${serverEnvironment}'.`
    );
  }

  let storage = params.storageOverride ?? null;
  if (!storage) {
    const storageDiag = diagnoseTenderStorageConfig({ vercelEnv: serverEnvironment });
    storage = storageDiag.configured
      ? createScopedTenderStorageService({ vercelEnv: serverEnvironment })
      : null;
    if (!storage) {
      throw new Error(
        `[DURABLE_STORAGE_UNAVAILABLE] Private Supabase Storage is not configured for ${serverEnvironment} (missing: ${storageDiag.missingVars.join(', ')}).`
      );
    }
  }

  const geminiApiKey = (process.env.GEMINI_API_KEY || '').replace(/^["']|["']$/g, '').trim();
  const rawTierEnv = String(process.env.GEMINI_DEVELOPER_API_TIER || '').trim().toUpperCase();
  const developerApiProjectTier: 'FREE' | 'PAID' | 'PAYG' | 'UNKNOWN' =
    rawTierEnv === 'FREE'
      ? 'FREE'
      : rawTierEnv === 'PAID'
        ? 'PAID'
        : rawTierEnv === 'PAYG'
          ? 'PAYG'
          : 'UNKNOWN';

  const runtimeStep: DurableStepRuntime = {
    run: <T>(id: string, fn: () => Promise<T>) => params.step.run(id, fn) as unknown as Promise<T>,
    sleep: (id, durationMs) => {
      const seconds = Math.max(1, Math.ceil(Number(durationMs) / 1000));
      return params.step.sleep(id, `${seconds}s`) as unknown as Promise<void>;
    },
  };

  const modelName = resolveConfiguredEligibilityGeminiModel();
  const enableLiveGeminiSemanticCheck = process.env.ENABLE_LIVE_GEMINI_SEMANTIC_CHECK === 'true';

  const fullResult = await executeDurableHybridExtractionWorkflow(data, runtimeStep, {
    storage,
    hybridOptions: {
      apiKey: geminiApiKey,
      modelName,
      developerApiProjectTier,
      hasGoogleAiProSubscription: false,
      requestTimeoutMs: DURABLE_STEP_REQUEST_TIMEOUT_MS,
      maxRetries: DURABLE_STEP_MAX_RETRIES,
    },
    onDownstreamAssessment: async ({ envelope, consolidated, pdfBuffer }) =>
      runAutomaticAssessmentForDurableJob({
        storage,
        envelope,
        consolidated,
        pdfBuffer,
        geminiApiKey,
        developerApiProjectTier,
        enableLiveGeminiSemanticCheck,
        modelName,
      }),
  });

  // Omit potentially large consolidated clause/table arrays from the top-level Inngest run return payload
  const { consolidated: _omitted, ...compactResult } = fullResult;
  return compactResult;
}

export const hybridEligibilityExtractionWorkflow = inngest.createFunction(
  {
    id: 'tender-hybrid-eligibility-extraction',
    name: 'Hybrid Tender Eligibility Extraction Workflow',
    retries: 2,
    concurrency: [
      {
        limit: 1,
        key: 'event.data.workflowKey',
      },
    ],
    idempotency: 'event.data.idempotencyKey',
  },
  { event: 'tender/hybrid-extraction.start' },
  async ({ event, step }) =>
    runHybridExtractionWorkflowHandler({
      data: event.data as DurableHybridStartEventData,
      step,
    })
);
