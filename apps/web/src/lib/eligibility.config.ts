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

export const ELIGIBILITY_CONFIG: EligibilityConfig = {
  sectionOrder: ['Financial', 'Technical', 'Others'],
  minimumCoverage: {
    minFinancialCriteria: 1,
    minTechnicalCriteria: 1,
    requiredSectionTypes: ['Financial', 'Technical']
  },
  models: {
    primary: 'gemini-3.6-flash',
    fallback: 'gemini-3.5-flash-lite',
    allowed: ['gemini-3.5-flash-lite', 'gemini-2.5-flash-lite', 'gemini-2.5-flash', 'gemini-3.6-flash'],
    developerApiProjectTierDefault: 'UNKNOWN',
    requireExplicitFreeTierVerification: true,
    verifiedModelsEndpointCatalog: [
      {
        id: 'gemini-3.5-flash-lite',
        inputTokenLimit: 1048576,
        outputTokenLimit: 65536,
        supportsMultimodalPdf: true,
        requiresVerifiedFreeTierQuota: true
      },
      {
        id: 'gemini-2.5-flash-lite',
        inputTokenLimit: 1048576,
        outputTokenLimit: 65536,
        supportsMultimodalPdf: true,
        requiresVerifiedFreeTierQuota: true
      },
      {
        id: 'gemini-2.5-flash',
        inputTokenLimit: 1048576,
        outputTokenLimit: 65536,
        supportsMultimodalPdf: true,
        requiresVerifiedFreeTierQuota: true
      },
      {
        id: 'gemini-3.6-flash',
        inputTokenLimit: 1048576,
        outputTokenLimit: 65536,
        supportsMultimodalPdf: true,
        requiresVerifiedFreeTierQuota: true
      }
    ],
    deprecatedOrUnavailableModels: [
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
