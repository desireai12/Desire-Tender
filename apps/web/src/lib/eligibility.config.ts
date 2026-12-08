export interface VerifiedGeminiModelSpec {
  id: string;
  inputTokenLimit: number;
  outputTokenLimit: number;
  supportsMultimodalPdf: boolean;
  requiresVerifiedFreeTierQuota: boolean;
}

export interface EligibilityConfig {
  sectionOrder: ('Financial' | 'Technical' | 'Others')[];
  minimumCoverage: {
    minFinancialCriteria: number;
    minTechnicalCriteria: number;
    requiredSectionTypes: ('Financial' | 'Technical')[];
  };
  models: {
    primary: string;
    fallback: string;
    allowed: string[];
    developerApiProjectTierDefault: 'FREE' | 'PAID' | 'PAYG' | 'UNKNOWN';
    requireExplicitFreeTierVerification: boolean;
    verifiedModelsEndpointCatalog: VerifiedGeminiModelSpec[];
    deprecatedOrUnavailableModels: string[];
  };
  tokenBudget: {
    maxPromptCharacters: number;
    maxPromptTokens: number;
    maxPagesBeforeWindowing: number;
    windowSizeChars: number;
    windowOverlapChars: number;
  };
  pageFinder: {
    contextPaddingPages: number; // two pages on each side
    highValueKeywords: string[];
  };
}

export const DEFAULT_ELIGIBILITY_GEMINI_MODEL = 'gemini-3.1-flash-lite';

/**
 * Resolves the single server-side Gemini model ID for eligibility extraction & verification.
 * Configurable via GEMINI_ELIGIBILITY_MODEL or GEMINI_EXTRACTION_MODEL (defaults to stable `gemini-3.1-flash-lite`).
 */
export function resolveConfiguredEligibilityGeminiModel(overrideModel?: string | null): string {
  const override = typeof overrideModel === 'string' ? overrideModel.trim() : '';
  if (override) return override;
  const fromEnv = (
    process.env.GEMINI_ELIGIBILITY_MODEL ||
    process.env.GEMINI_EXTRACTION_MODEL ||
    ''
  ).trim();
  return fromEnv || DEFAULT_ELIGIBILITY_GEMINI_MODEL;
}

export const ELIGIBILITY_CONFIG: EligibilityConfig = {
  sectionOrder: ['Financial', 'Technical', 'Others'],
  minimumCoverage: {
    minFinancialCriteria: 1,
    minTechnicalCriteria: 1,
    requiredSectionTypes: ['Financial', 'Technical']
  },
  models: {
    primary: resolveConfiguredEligibilityGeminiModel(),
    fallback: resolveConfiguredEligibilityGeminiModel(),
    allowed: [DEFAULT_ELIGIBILITY_GEMINI_MODEL],
    developerApiProjectTierDefault: 'UNKNOWN',
    requireExplicitFreeTierVerification: true,
    verifiedModelsEndpointCatalog: [
      {
        id: 'gemini-3.1-flash-lite',
        inputTokenLimit: 1048576,
        outputTokenLimit: 65536,
        supportsMultimodalPdf: true,
        requiresVerifiedFreeTierQuota: true
      }
    ],
    deprecatedOrUnavailableModels: [
      'gemini-3.8-flash',
      'gemini-2.5-flash',
      'gemini-2.5-flash-lite',
      'gemini-2.5-pro',
      'gemini-2.0-flash',
      'gemini-2.0-flash-lite',
      'gemini-1.5-flash',
      'gemini-1.5-flash-8b'
    ]
  },
  tokenBudget: {
    maxPromptCharacters: 70000,
    maxPromptTokens: 17500,
    maxPagesBeforeWindowing: 45,
    windowSizeChars: 65000,
    windowOverlapChars: 4000
  },
  pageFinder: {
    contextPaddingPages: 2,
    highValueKeywords: [
      'turnover',
      'net worth',
      'solvency',
      'bid capacity',
      'similar work',
      'experience',
      'o&m',
      'operation & maintenance',
      'eligibility',
      'qualification',
      'registration',
      'joint venture',
      'blacklist'
    ]
  }
};
