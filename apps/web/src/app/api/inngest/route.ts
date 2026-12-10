import { serve } from 'inngest/next';
import { inngest } from '@/inngest/client';
import { extractionOrchestrator } from '@/inngest/orchestrator';
import { extractionBatchWorker } from '@/inngest/batchWorker';
import { hybridEligibilityExtractionWorkflow } from '@/inngest/hybridExtractionWorkflow';

export const runtime = 'nodejs';
export const maxDuration = 300;

export const { GET, POST, PUT } = serve({
  client: inngest,
  functions: [
    extractionOrchestrator,
    extractionBatchWorker,
    hybridEligibilityExtractionWorkflow,
  ],
});
