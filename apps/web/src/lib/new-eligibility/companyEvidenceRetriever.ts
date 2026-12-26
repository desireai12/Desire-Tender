/**
 * Phase GA-Infra-15.2 — Generic Company-Wide Evidence Retriever,
 * Retrieval Completeness Ledger, Typed CANNOT_CHECK Reason Codes &
 * Deterministic Numerical Shortfall Calculator
 *
 * Strictly generic & multi-company (Desire Energy, GA Infra, and any future
 * registered primary bidder in `public.companies`). Zero company-name or
 * tender-specific hardcoding. Zero database writes. Zero paid APIs or LLM calls.
 */

import type {
  CompanyDocumentInventoryRecord,
  CreditFacilityKnowledgeRecord,
  FinancialKnowledgeRecord,
  KnowledgeCategory,
  VerifiedCompanyKnowledgeBundle,
  VerifiedCredentialBase,
} from './verifiedCompanyKnowledge';

// ─── 1. TYPED CANNOT_CHECK REASON CODES ─────────────────────────────────────

export type CannotCheckReasonCode =
  | 'DOCUMENT_NOT_FOUND'
  | 'DOCUMENT_NOT_INDEXED'
  | 'RETRIEVAL_INCOMPLETE'
  | 'EXTRACTION_FAILED'
  | 'REQUIRED_FIELD_MISSING'
  | 'SOURCE_CONFLICT'
  | 'CERTIFICATE_EXPIRED'
  | 'EVIDENCE_UNVERIFIED'
  | 'JV_ALLOCATION_UNVERIFIED'
  | 'TENDER_REQUIREMENT_AMBIGUOUS'
  | 'HUMAN_REVIEW_REQUIRED';

export const ALL_CANNOT_CHECK_REASON_CODES: readonly CannotCheckReasonCode[] = [
  'DOCUMENT_NOT_FOUND',
  'DOCUMENT_NOT_INDEXED',
  'RETRIEVAL_INCOMPLETE',
  'EXTRACTION_FAILED',
  'REQUIRED_FIELD_MISSING',
  'SOURCE_CONFLICT',
  'CERTIFICATE_EXPIRED',
  'EVIDENCE_UNVERIFIED',
  'JV_ALLOCATION_UNVERIFIED',
  'TENDER_REQUIREMENT_AMBIGUOUS',
  'HUMAN_REVIEW_REQUIRED',
] as const;

// ─── 2. RETRIEVAL COMPLETENESS LEDGER ───────────────────────────────────────

export interface EvidenceConflictRecord {
  companyId: string;
  category: KnowledgeCategory;
  metricKey: string;
  financialYearOrScope: string;
  conflictingValues: Array<{
    recordId: string;
    value: number | string | null;
    unit: string | null;
    sourceDocument: string;
    sourcePageOrRef: string;
  }>;
  explanation: string;
}

export interface RetrievalCompletenessLedger {
  companyId: string;
  partnerCompanyId?: string | null;
  criterionId: string;
  searchedEvidenceCategories: KnowledgeCategory[];
  relevantRecordsFound: number;
  verifiedRecordsFound: number;
  unverifiedRecordsFound: number;
  expiredRecordsFound: number;
  conflictingRecordsFound: number;
  relevantDocumentsInventoried: number;
  documentsActuallyInspected: number;
  documentsNotIndexed: number;
  extractionFailures: number;
  unresolvedEvidenceCandidates: number;
  structuredRetrievalComplete: boolean;
  documentRetrievalAvailable: boolean;
  documentRetrievalComplete: boolean;
  limitations: string[];
  retrievalTimestamp: string;
}

export interface RetrievedEvidenceRecord {
  ownerCompanyId: string;
  ownerRole: 'LEAD' | 'PARTNER';
  record: VerifiedCredentialBase;
}

export interface CompanyEvidenceRetrievalResult {
  authorizedCompanyId: string;
  partnerCompanyId: string | null;
  criterionId: string;
  records: RetrievedEvidenceRecord[];
  verifiedRecords: RetrievedEvidenceRecord[];
  unverifiedRecords: RetrievedEvidenceRecord[];
  expiredRecords: RetrievedEvidenceRecord[];
  conflicts: EvidenceConflictRecord[];
  documents: CompanyDocumentInventoryRecord[];
  ledger: RetrievalCompletenessLedger;
}

// ─── 3. DETERMINISTIC NUMERICAL SHORTFALL CALCULATOR ────────────────────────

export interface DeterministicShortfallInput {
  metricKey: string;
  evidenceMetricKey: string;
  requiredValue: number | null | undefined;
  requiredUnit: string | null | undefined;
  verifiedValue: number | null | undefined;
  verifiedUnit: string | null | undefined;
  isVerified: boolean;
  isExpired?: boolean;
  hasSourceConflict?: boolean;
  allocationVerified?: boolean;
  applicableFinancialYear?: string | null;
  sourceProvenance?: string[];
}

export interface DeterministicShortfallResult {
  isCalculable: boolean;
  requiredValue: number | null;
  verifiedValue: number | null;
  shortfallAmount: number | null;
  excessAmount: number | null;
  unit: string | null;
  metricKey: string;
  applicableFinancialYear?: string | null;
  sourceProvenance: string[];
  conversionNote?: string | null;
  nonCalculableReason?: string | null;
}

function normalizeUnitFamily(unit?: string | null): {
  family: 'CURRENCY' | 'LENGTH' | 'POWER' | 'FLOW' | 'VOLUME' | 'YEARS' | 'COUNT' | 'OTHER';
  canonicalUnit: string;
  toCanonicalFactor: number;
} {
  const u = String(unit || '').trim().toLowerCase();
  if (/^(?:cr|crore|crores|inr\s*cr|rs\.?\s*cr|₹\s*cr)$/.test(u)) {
    return { family: 'CURRENCY', canonicalUnit: 'Cr', toCanonicalFactor: 1 };
  }
  if (/^(?:lakh|lakhs|lac|lacs|inr\s*lakhs?)$/.test(u)) {
    return { family: 'CURRENCY', canonicalUnit: 'Cr', toCanonicalFactor: 0.01 };
  }
  if (/^(?:inr|rs\.?|₹|rupees?)$/.test(u)) {
    return { family: 'CURRENCY', canonicalUnit: 'Cr', toCanonicalFactor: 1e-7 };
  }
  if (/^(?:m|meter|meters|metre|metres|rmt)$/.test(u)) {
    return { family: 'LENGTH', canonicalUnit: 'm', toCanonicalFactor: 1 };
  }
  if (/^(?:km|kilometer|kilometers|kilometre|kilometres)$/.test(u)) {
    return { family: 'LENGTH', canonicalUnit: 'm', toCanonicalFactor: 1000 };
  }
  if (/^(?:kw)$/.test(u)) {
    return { family: 'POWER', canonicalUnit: 'kW', toCanonicalFactor: 1 };
  }
  if (/^(?:mw)$/.test(u)) {
    return { family: 'POWER', canonicalUnit: 'kW', toCanonicalFactor: 1000 };
  }
  if (/^(?:mld)$/.test(u)) {
    return { family: 'FLOW', canonicalUnit: 'MLD', toCanonicalFactor: 1 };
  }
  if (/^(?:ml)$/.test(u)) {
    return { family: 'VOLUME', canonicalUnit: 'ML', toCanonicalFactor: 1 };
  }
  if (/^(?:years?|yrs?\.?)$/.test(u)) {
    return { family: 'YEARS', canonicalUnit: 'Years', toCanonicalFactor: 1 };
  }
  if (/^(?:nos?\.?|count|units?|projects?)$/.test(u)) {
    return { family: 'COUNT', canonicalUnit: 'Nos', toCanonicalFactor: 1 };
  }
  return { family: 'OTHER', canonicalUnit: unit ? String(unit).trim() : '', toCanonicalFactor: 1 };
}

/**
 * Deterministically calculates a numerical shortfall or excess ONLY when:
 *  1. Required threshold is finite & > 0
 *  2. Company evidence value is verified, non-expired, finite, and conflict-free
 *  3. Required metric and evidence metric are strictly identical (no metric substitution)
 *  4. Units are compatible (with exact single-pass conversion where applicable)
 *  5. JV/period allocation is verified
 */
export function calculateDeterministicShortfall(
  input: DeterministicShortfallInput
): DeterministicShortfallResult {
  const provenance = input.sourceProvenance ?? [];
  const reqNormMetric = String(input.metricKey || '').trim().toUpperCase();
  const evNormMetric = String(input.evidenceMetricKey || '').trim().toUpperCase();

  const nonCalc = (reason: string): DeterministicShortfallResult => ({
    isCalculable: false,
    requiredValue:
      typeof input.requiredValue === 'number' && Number.isFinite(input.requiredValue)
        ? Number(input.requiredValue.toFixed(2))
        : null,
    verifiedValue: null,
    shortfallAmount: null,
    excessAmount: null,
    unit: input.requiredUnit ?? null,
    metricKey: reqNormMetric,
    applicableFinancialYear: input.applicableFinancialYear ?? null,
    sourceProvenance: provenance,
    conversionNote: null,
    nonCalculableReason: reason,
  });

  if (
    typeof input.requiredValue !== 'number' ||
    !Number.isFinite(input.requiredValue) ||
    input.requiredValue <= 0
  ) {
    return nonCalc('Required tender threshold is missing or non-numeric.');
  }

  if (reqNormMetric !== evNormMetric) {
    return nonCalc(
      `Incompatible financial/technical metrics: tender requires ${reqNormMetric}, while available evidence represents ${evNormMetric}.`
    );
  }

  if (input.hasSourceConflict) {
    return nonCalc('Conflicting verified source values exist for this metric; shortfall cannot be calculated until reconciled.');
  }

  if (input.allocationVerified === false) {
    return nonCalc('JV shareholding or partner allocation is unverified; shortfall cannot be calculated.');
  }

  if (input.isExpired) {
    return nonCalc('Available certificate is expired and cannot be used as current verified evidence.');
  }

  if (
    !input.isVerified ||
    typeof input.verifiedValue !== 'number' ||
    !Number.isFinite(input.verifiedValue)
  ) {
    return nonCalc(`Verified company value for ${reqNormMetric} is unavailable or unverified.`);
  }

  const reqU = normalizeUnitFamily(input.requiredUnit);
  const verU = normalizeUnitFamily(input.verifiedUnit);
  if (reqU.family !== verU.family) {
    return nonCalc(
      `Incompatible units: required "${input.requiredUnit || 'unspecified'}" vs evidence "${input.verifiedUnit || 'unspecified'}".`
    );
  }
  if (reqU.family === 'OTHER' && reqU.canonicalUnit.toLowerCase() !== verU.canonicalUnit.toLowerCase()) {
    return nonCalc(
      `Incompatible units: required "${input.requiredUnit || 'unspecified'}" vs evidence "${input.verifiedUnit || 'unspecified'}".`
    );
  }

  const reqCanonical = Number((input.requiredValue * reqU.toCanonicalFactor).toFixed(4));
  const verCanonical = Number((input.verifiedValue * verU.toCanonicalFactor).toFixed(4));
  const diff = Number((verCanonical - reqCanonical).toFixed(2));
  const convertedNote =
    reqU.toCanonicalFactor !== 1 || verU.toCanonicalFactor !== 1
      ? `Converted to canonical unit ${reqU.canonicalUnit} (req=${reqCanonical}, verified=${verCanonical}).`
      : null;

  return {
    isCalculable: true,
    requiredValue: Number(reqCanonical.toFixed(2)),
    verifiedValue: Number(verCanonical.toFixed(2)),
    shortfallAmount: diff < 0 ? Number(Math.abs(diff).toFixed(2)) : 0,
    excessAmount: diff > 0 ? Number(diff.toFixed(2)) : 0,
    unit: reqU.canonicalUnit || input.requiredUnit || null,
    metricKey: reqNormMetric,
    applicableFinancialYear: input.applicableFinancialYear ?? null,
    sourceProvenance: provenance,
    conversionNote: convertedNote,
    nonCalculableReason: null,
  };
}

// ─── 4. GENERIC COMPANY-WIDE EVIDENCE RETRIEVER ─────────────────────────────

export interface RetrieveCompanyEvidenceParams {
  authorizedCompanyId: string;
  criterionId: string;
  categories: KnowledgeCategory[];
  financialMetrics?: Array<FinancialKnowledgeRecord['metric']>;
  leadBundle: VerifiedCompanyKnowledgeBundle;
  partnerBundle?: VerifiedCompanyKnowledgeBundle | null;
  jvModeEnabled?: boolean;
  jvPoolingPermitted?: boolean;
  evaluationTimestampIso?: string;
}

function collectBundleRecordsForCategories(
  bundle: VerifiedCompanyKnowledgeBundle,
  categories: Set<KnowledgeCategory>,
  financialMetrics?: Set<FinancialKnowledgeRecord['metric']>
): VerifiedCredentialBase[] {
  const out: VerifiedCredentialBase[] = [];

  if (categories.has('FINANCIAL')) {
    const finLists: FinancialKnowledgeRecord[][] = [
      bundle.financials.annualTurnovers || [],
      bundle.financials.constructionTurnovers || [],
      bundle.financials.netWorthRecords || [],
      bundle.financials.profitAfterTaxRecords || [],
      bundle.financials.profitBeforeTaxRecords || [],
      bundle.financials.workingCapitalRecords || [],
      [bundle.financials.threeYearAverageTurnover, bundle.financials.peakTurnover].filter(Boolean),
    ];
    for (const list of finLists) {
      for (const rec of list) {
        if (!rec) continue;
        if (financialMetrics && financialMetrics.size > 0 && !financialMetrics.has(rec.metric)) {
          continue;
        }
        out.push(rec);
      }
    }
  }

  if (categories.has('SOLVENCY') && bundle.solvency) {
    out.push(bundle.solvency);
  }

  if (categories.has('CREDIT_FACILITY') && Array.isArray(bundle.creditFacilities)) {
    out.push(...bundle.creditFacilities);
  }

  if (categories.has('SIMILAR_WORK') && Array.isArray(bundle.similarWorks)) {
    out.push(...bundle.similarWorks);
  }

  if (categories.has('WORK_ORDER_CERTIFICATES') && Array.isArray(bundle.workOrdersAndCertificates)) {
    out.push(...bundle.workOrdersAndCertificates);
  }

  if (categories.has('REGISTRATIONS') && Array.isArray(bundle.registrations)) {
    out.push(...bundle.registrations);
  }

  if (categories.has('ISO_AND_LICENCES') && Array.isArray(bundle.isoAndLicences)) {
    out.push(...bundle.isoAndLicences);
  }

  if (categories.has('STATUTORY_DOCUMENTS') && Array.isArray(bundle.statutoryDocuments)) {
    out.push(...bundle.statutoryDocuments);
  }

  if (categories.has('EQUIPMENT') && Array.isArray(bundle.equipment)) {
    out.push(...bundle.equipment);
  }

  if (categories.has('PERSONNEL') && Array.isArray(bundle.personnel)) {
    out.push(...bundle.personnel);
  }

  if (categories.has('CATEGORY_KNOWLEDGE') && Array.isArray(bundle.categoryKnowledge)) {
    out.push(...bundle.categoryKnowledge);
  }

  return out;
}

/**
 * Retrieves ALL relevant structured records and document-inventory metadata for a
 * criterion, strictly scoped to `authorizedCompanyId` (plus JV partner ONLY when
 * `jvModeEnabled && jvPoolingPermitted`).
 *
 * - Zero top-K truncation across structured records.
 * - Exact deduplication without suppressing conflicting values.
 * - Explicit separation of `structuredRetrievalComplete` vs `documentRetrievalComplete`.
 */
export function retrieveCompanyEvidenceForCriterion(
  params: RetrieveCompanyEvidenceParams
): CompanyEvidenceRetrievalResult {
  const timestamp = params.evaluationTimestampIso || new Date().toISOString();
  const cleanAuthorizedId = String(params.authorizedCompanyId || '').trim();
  const categoryList = Array.from(new Set(params.categories));
  const categorySet = new Set<KnowledgeCategory>(categoryList);
  const finMetricSet =
    params.financialMetrics && params.financialMetrics.length > 0
      ? new Set(params.financialMetrics)
      : undefined;

  // Fail-closed company isolation guard: never evaluate a mismatched company bundle
  if (!cleanAuthorizedId || String(params.leadBundle.companyId || '').trim() !== cleanAuthorizedId) {
    return {
      authorizedCompanyId: cleanAuthorizedId,
      partnerCompanyId: null,
      criterionId: params.criterionId,
      records: [],
      verifiedRecords: [],
      unverifiedRecords: [],
      expiredRecords: [],
      conflicts: [],
      documents: [],
      ledger: {
        companyId: cleanAuthorizedId,
        partnerCompanyId: null,
        criterionId: params.criterionId,
        searchedEvidenceCategories: categoryList,
        relevantRecordsFound: 0,
        verifiedRecordsFound: 0,
        unverifiedRecordsFound: 0,
        expiredRecordsFound: 0,
        conflictingRecordsFound: 0,
        relevantDocumentsInventoried: 0,
        documentsActuallyInspected: 0,
        documentsNotIndexed: 0,
        extractionFailures: 0,
        unresolvedEvidenceCandidates: 0,
        structuredRetrievalComplete: false,
        documentRetrievalAvailable: false,
        documentRetrievalComplete: false,
        limitations: [
          `Company isolation guard blocked retrieval: requested company "${cleanAuthorizedId}" does not match loaded bundle "${params.leadBundle.companyId}".`,
        ],
        retrievalTimestamp: timestamp,
      },
    };
  }

  const allowPartner = Boolean(
    params.jvModeEnabled &&
      params.jvPoolingPermitted &&
      params.partnerBundle &&
      params.partnerBundle.companyId &&
      params.partnerBundle.companyId !== cleanAuthorizedId
  );
  const effectivePartner = allowPartner ? params.partnerBundle! : null;

  const rawEntries: RetrievedEvidenceRecord[] = [];
  for (const rec of collectBundleRecordsForCategories(params.leadBundle, categorySet, finMetricSet)) {
    rawEntries.push({ ownerCompanyId: params.leadBundle.companyId, ownerRole: 'LEAD', record: rec });
  }
  if (effectivePartner) {
    for (const rec of collectBundleRecordsForCategories(effectivePartner, categorySet, finMetricSet)) {
      rawEntries.push({ ownerCompanyId: effectivePartner.companyId, ownerRole: 'PARTNER', record: rec });
    }
  }

  // Exact deduplication (preserves conflicting values that differ in value or source)
  const deduped: RetrievedEvidenceRecord[] = [];
  const seenKeys = new Set<string>();
  for (const entry of rawEntries) {
    const r = entry.record as any;
    const key = [
      entry.ownerCompanyId,
      r.category,
      r.metric || r.projectId || r.facilityType || r.label,
      r.financialYear || '',
      String(r.amountCr ?? r.unutilizedAmountCr ?? r.relevantValue ?? ''),
      String(r.sourceDocument || '').trim().toLowerCase(),
      String(r.sourcePageOrRef || '').trim().toLowerCase(),
    ].join('|');
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    deduped.push(entry);
  }

  // Detect conflicting verified financial records for the same (company, metric, FY)
  const conflicts: EvidenceConflictRecord[] = [];
  const finBuckets = new Map<string, RetrievedEvidenceRecord[]>();
  for (const entry of deduped) {
    const r = entry.record;
    if (r.category !== 'FINANCIAL' || !r.isVerified || r.isExpired) continue;
    const fr = r as FinancialKnowledgeRecord;
    if (typeof fr.amountCr !== 'number' || !Number.isFinite(fr.amountCr)) continue;
    const bKey = `${entry.ownerCompanyId}|${fr.metric}|${fr.financialYear}`;
    if (!finBuckets.has(bKey)) finBuckets.set(bKey, []);
    finBuckets.get(bKey)!.push(entry);
  }
  for (const [bKey, entries] of finBuckets.entries()) {
    if (entries.length < 2) continue;
    const vals = entries.map((e) => (e.record as FinancialKnowledgeRecord).amountCr as number);
    const minV = Math.min(...vals);
    const maxV = Math.max(...vals);
    if (maxV - minV > 0.01) {
      const [companyId, metricKey, fy] = bKey.split('|');
      conflicts.push({
        companyId,
        category: 'FINANCIAL',
        metricKey,
        financialYearOrScope: fy,
        conflictingValues: entries.map((e) => ({
          recordId: e.record.recordId,
          value: (e.record as FinancialKnowledgeRecord).amountCr,
          unit: e.record.unit,
          sourceDocument: e.record.sourceDocument,
          sourcePageOrRef: e.record.sourcePageOrRef,
        })),
        explanation: `Conflicting verified ${metricKey} values for ${companyId} (${fy}): ${entries
          .map((e) => `₹${(e.record as FinancialKnowledgeRecord).amountCr} Cr [${e.record.sourceDocument}]`)
          .join(' vs ')}.`,
      });
    }
  }

  const verifiedRecords = deduped.filter((e) => e.record.isVerified && !e.record.isExpired);
  const expiredRecords = deduped.filter((e) => e.record.isExpired || e.record.verificationStatus === 'EXPIRED');
  const unverifiedRecords = deduped.filter(
    (e) =>
      !e.record.isVerified &&
      !e.record.isExpired &&
      e.record.verificationStatus !== 'EXPIRED' &&
      e.record.verificationStatus !== 'MISSING'
  );

  // Inspect document inventory metadata without ever claiming filename-only records were searched
  const docs: CompanyDocumentInventoryRecord[] = [
    ...(Array.isArray(params.leadBundle.documentInventory) ? params.leadBundle.documentInventory : []),
    ...(effectivePartner && Array.isArray(effectivePartner.documentInventory)
      ? effectivePartner.documentInventory
      : []),
  ];

  const documentsActuallyInspected = docs.filter(
    (d) => !d.isFilenameOnly && d.extractionStatus === 'EXTRACTED' && d.indexingStatus === 'INDEXED'
  ).length;
  const extractionFailures = docs.filter((d) => d.extractionStatus === 'FAILED').length;
  const documentsNotIndexed = docs.filter(
    (d) => d.isFilenameOnly || d.indexingStatus === 'NOT_INDEXED'
  ).length;

  const limitations: string[] = [];
  if (docs.length === 0) {
    limitations.push(
      'No indexed company document content is available; retrieval inspected structured company records only.'
    );
  } else if (documentsNotIndexed > 0) {
    limitations.push(
      `${documentsNotIndexed} inventoried company document(s) are filename-only / not indexed and were NOT searched for document content.`
    );
  }
  if (extractionFailures > 0) {
    limitations.push(
      `${extractionFailures} company document(s) failed content extraction and could not be inspected.`
    );
  }
  if (conflicts.length > 0) {
    limitations.push(
      `${conflicts.length} conflicting verified evidence group(s) detected; human reconciliation required.`
    );
  }

  const documentRetrievalAvailable = documentsActuallyInspected > 0;
  const documentRetrievalComplete =
    docs.length > 0 &&
    documentsActuallyInspected === docs.length &&
    documentsNotIndexed === 0 &&
    extractionFailures === 0;

  return {
    authorizedCompanyId: cleanAuthorizedId,
    partnerCompanyId: effectivePartner?.companyId ?? null,
    criterionId: params.criterionId,
    records: deduped,
    verifiedRecords,
    unverifiedRecords,
    expiredRecords,
    conflicts,
    documents: docs,
    ledger: {
      companyId: cleanAuthorizedId,
      partnerCompanyId: effectivePartner?.companyId ?? null,
      criterionId: params.criterionId,
      searchedEvidenceCategories: categoryList,
      relevantRecordsFound: deduped.length,
      verifiedRecordsFound: verifiedRecords.length,
      unverifiedRecordsFound: unverifiedRecords.length,
      expiredRecordsFound: expiredRecords.length,
      conflictingRecordsFound: conflicts.length,
      relevantDocumentsInventoried: docs.length,
      documentsActuallyInspected,
      documentsNotIndexed,
      extractionFailures,
      unresolvedEvidenceCandidates: unverifiedRecords.length + expiredRecords.length + conflicts.length,
      structuredRetrievalComplete: true,
      documentRetrievalAvailable,
      documentRetrievalComplete,
      limitations,
      retrievalTimestamp: timestamp,
    },
  };
}

// ─── 5. ACTIONABLE CANNOT_CHECK REASON CLASSIFIER & EXPLAINER ───────────────

export function classifyCannotCheckReasonCode(params: {
  explicitCode?: CannotCheckReasonCode | null;
  reasoning: string;
  companyEvidenceSummary: string;
  ledger?: RetrievalCompletenessLedger | null;
}): CannotCheckReasonCode {
  if (params.explicitCode) return params.explicitCode;
  const combined = `${params.reasoning} ${params.companyEvidenceSummary}`.toLowerCase();

  if (/\b(?:jv\s+member\s+financial\s+stakes|jv\s+allocation|shareholding\s+percentage|pooling\s+formula|proportionate\s+jv)\b/i.test(combined)) {
    return 'JV_ALLOCATION_UNVERIFIED';
  }
  if ((params.ledger?.conflictingRecordsFound ?? 0) > 0 || /\bconflict(?:ing|s)?\b/i.test(combined)) {
    return 'SOURCE_CONFLICT';
  }
  if ((params.ledger?.expiredRecordsFound ?? 0) > 0 || /\bexpired\b/i.test(combined)) {
    return 'CERTIFICATE_EXPIRED';
  }
  if ((params.ledger?.extractionFailures ?? 0) > 0 || /\bextraction\s+fail/i.test(combined)) {
    return 'EXTRACTION_FAILED';
  }
  if (/\b(?:threshold\s+not\s+specified|missing\s+or\s+non-positive|ambiguous|undefined\s+threshold)\b/i.test(combined)) {
    return 'TENDER_REQUIREMENT_AMBIGUOUS';
  }
  if (/\b(?:revaluation\s+reserve|human\s+review|needs\s+review|cannot\s+confirm\s+unconditional)\b/i.test(combined)) {
    return 'HUMAN_REVIEW_REQUIRED';
  }
  if (params.ledger && !params.ledger.structuredRetrievalComplete) {
    return 'RETRIEVAL_INCOMPLETE';
  }
  if (/\b(?:credit\s*facilit|affidavit|certificate|undertaking|declaration|mou)\b/i.test(combined) && /\b(?:not\s+on\s+file|not\s+verified|not\s+stored|missing|unavailable|required)\b/i.test(combined)) {
    return 'DOCUMENT_NOT_FOUND';
  }
  if ((params.ledger?.unverifiedRecordsFound ?? 0) > 0 || /\bunverified\b/i.test(combined)) {
    return 'EVIDENCE_UNVERIFIED';
  }
  if ((params.ledger?.documentsNotIndexed ?? 0) > 0 && (params.ledger?.verifiedRecordsFound ?? 0) === 0) {
    return 'DOCUMENT_NOT_INDEXED';
  }
  return 'REQUIRED_FIELD_MISSING';
}

export function buildCannotCheckExplanation(params: {
  reasonCode: CannotCheckReasonCode;
  requirementLabel: string;
  searchedCategories: string[];
  foundSummary: string;
  missingOrBlocker: string;
  requiredNextEvidence: string;
}): string {
  return `[${params.reasonCode}] Tender requires ${params.requirementLabel}. Searched: ${params.searchedCategories.join(', ')}. Found: ${params.foundSummary}. Blocker: ${params.missingOrBlocker}. Next required evidence: ${params.requiredNextEvidence}.`;
}
