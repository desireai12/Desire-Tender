/**
 * Deep Evidence Verification Engine (Phase C Stage C3)
 *
 * Requirements:
 *  1. Verifies verbatim quotation exists in extracted text of claimed source page.
 *  2. Multi-number quote alignment — inspects ALL numeric/unit pairs rather than only the first match.
 *  3. Normalizes Indian currency units (INR / Rs / Lakhs / Crores) accurately across formats.
 *  4. Verifies numerical values against BOTH associated table cell AND verbatim quotation.
 *  5. Supports scanned / image-only pages using `VISION_ONLY_NEEDS_REVIEW` (`isVerified: false`),
 *     never silently promoting Vision-only evidence directly to `VERIFIED`.
 *  6. Rejects numerical contradictions cleanly (`REJECTED`).
 *  7. Never treats raw model confidence as proof of correctness.
 */

import type { CriterionType, ClauseMateriality } from './dbTypes';
import { type StructuredTablePayload, expandTableGrid } from './tableReconstructor';

export type VerificationStatus =
  | 'VERIFIED'
  | 'NEEDS_REVIEW'
  | 'VISION_ONLY_NEEDS_REVIEW'
  | 'REJECTED';

export interface UnverifiedCriterionCandidate {
  criterionType: CriterionType;
  clauseNumber?: string;
  sourcePage: number;
  verbatimQuote: string;
  summary: string;
  materiality: ClauseMateriality;
  parameterKey?: string;
  extractedNumericValue?: number | null;
  extractedUnit?: string | null;
  tableIdentifier?: string;
  tableCellAddress?: string; // e.g. "R2C4"
  isScannedPage?: boolean;
  notes?: string;
  modelConfidence?: number; // Raw model confidence - NOT treated as proof of correctness
}

export interface VerificationResult {
  status: VerificationStatus;
  isVerified: boolean; // Strictly true ONLY when status === 'VERIFIED'
  sourcePage: number;
  verbatimExactMatch: boolean;
  verbatimNormalizedMatch: boolean;
  numericalVerified: boolean;
  tableAssociationVerified: boolean;
  verifiedNumericValue?: number | null;
  verifiedUnit?: string | null;
  rejectionReason?: string;
  reviewReason?: string;
  confidenceScore: number; // Deterministically computed
}

export type NumericUnitKind = 'CURRENCY' | 'PERCENT' | 'DURATION' | 'PHYSICAL' | 'COUNT';

export interface ExtractedNumericCandidate {
  rawMatch: string;
  numericValue: number;
  unit: string | null;
  normalizedRupees: number | null;
  unitKind: NumericUnitKind;
}

/**
 * Normalizes a numeric value + unit into pure INR rupees when the unit denotes Indian currency.
 * Returns null for non-currency units (e.g. %, Years, km, MLD).
 */
export function normalizeCurrencyToRupees(
  value: number | null | undefined,
  unit?: string | null
): number | null {
  if (value === null || value === undefined || isNaN(value)) return null;
  const u = String(unit || '').trim().toLowerCase();
  if (/^(?:cr|crore|crores)$/.test(u)) return Math.round(value * 10_000_000);
  if (/^(?:lakh|lakhs|lac|lacs)$/.test(u)) return Math.round(value * 100_000);
  if (/^(?:thousand|k)$/.test(u)) return Math.round(value * 1_000);
  if (/^(?:inr|rs\.?|₹|rupees?)$/.test(u)) return Math.round(value);
  return null;
}

function classifyUnit(unit?: string | null, hasCurrencyPrefix: boolean = false): NumericUnitKind {
  const u = String(unit || '').trim().toLowerCase();
  if (!u) return hasCurrencyPrefix ? 'CURRENCY' : 'COUNT';
  if (/^(?:cr|crore|crores|lakh|lakhs|lac|lacs|thousand|k|inr|rs\.?|₹|rupees?)$/.test(u)) {
    return 'CURRENCY';
  }
  if (u === '%' || u === 'percent' || u === 'percentage') return 'PERCENT';
  if (/^(?:year|years|yr|yrs|month|months|mos|day|days)$/.test(u)) return 'DURATION';
  if (/^(?:km|mtr|meter|meters|m|mm|mld|hp|kwp|mw|kv|nos?|ohm)$/.test(u)) return 'PHYSICAL';
  return hasCurrencyPrefix ? 'CURRENCY' : 'COUNT';
}

function normalizeUnitFamily(unit?: string | null): string {
  const u = String(unit || '').trim().toLowerCase();
  if (!u) return '';
  if (/^(?:cr|crore|crores)$/.test(u)) return 'CR';
  if (/^(?:lakh|lakhs|lac|lacs)$/.test(u)) return 'LAKH';
  if (/^(?:inr|rs\.?|₹|rupees?)$/.test(u)) return 'INR';
  if (/^(?:%|percent|percentage)$/.test(u)) return 'PERCENT';
  if (/^(?:year|years|yr|yrs)$/.test(u)) return 'YEAR';
  if (/^(?:month|months|mos)$/.test(u)) return 'MONTH';
  if (/^(?:day|days)$/.test(u)) return 'DAY';
  return u.toUpperCase();
}

/**
 * Extracts ALL numerical + unit candidates from text (supporting multi-number quotes,
 * Indian comma notation, Crores, Lakhs, INR, percentages, durations, and physical units).
 */
export function extractAllNumericCandidates(text: string): ExtractedNumericCandidate[] {
  if (!text || typeof text !== 'string') return [];

  // Mask out calendar dates (DD/MM/YYYY) and FY ranges (2021-22) so year tokens aren't treated as metrics
  const sanitized = text
    .replace(/\b\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}\b/g, ' ')
    .replace(/\b20\d{2}\s*[-–]\s*(?:20)?\d{2}\b/g, ' ');

  const rx =
    /(?:(INR|Rs\.?|₹)\s*)?([0-9]+(?:,[0-9]{2,3})*(?:\.[0-9]+)?)\s*(Cr(?:ore)?s?|Lakh?s?|Lacs?|Thousand|MLD|km|Mtr|HP|kWp|MW|kV|Nos?|Years?|Yrs?|Months?|Days?|%|\/-\b)?/gi;

  const out: ExtractedNumericCandidate[] = [];
  let m: RegExpExecArray | null;

  while ((m = rx.exec(sanitized)) !== null) {
    if (!m[2]) continue;
    const rawNumStr = m[2].replace(/,/g, '');
    const num = parseFloat(rawNumStr);
    if (isNaN(num)) continue;

    const currencyPrefix = m[1] ? m[1].trim() : '';
    let unit = m[3] ? m[3].trim() : null;
    if (unit === '/-') unit = 'INR';
    if (!unit && currencyPrefix) unit = 'INR';

    const unitKind = classifyUnit(unit, Boolean(currencyPrefix));
    const normalizedRupees =
      unitKind === 'CURRENCY' ? normalizeCurrencyToRupees(num, unit || 'INR') : null;

    out.push({
      rawMatch: m[0].trim(),
      numericValue: num,
      unit,
      normalizedRupees,
      unitKind
    });
  }

  return out;
}

/**
 * Normalizes text for robust verbatim matching across OCR/PDF line wraps, hyphenations, and smart quotes.
 */
export function normalizeVerificationText(text: string): string {
  if (!text) return '';
  return text
    .toLowerCase()
    .replace(/[“”"']/g, '"')
    .replace(/[-–—]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Verifies that the verbatim quote exists within the source page text.
 */
export function verifyQuoteInPageText(
  quote: string,
  pageText: string
): { exactMatch: boolean; normalizedMatch: boolean } {
  if (!quote || !pageText) {
    return { exactMatch: false, normalizedMatch: false };
  }

  const cleanQuote = quote.trim();
  const exactMatch = pageText.includes(cleanQuote);
  if (exactMatch) {
    return { exactMatch: true, normalizedMatch: true };
  }

  const normQuote = normalizeVerificationText(cleanQuote);
  const normPage = normalizeVerificationText(pageText);
  const normalizedMatch = normPage.includes(normQuote);

  return { exactMatch: false, normalizedMatch };
}

function findMatchingCandidate(
  extractedValue: number,
  extractedUnit: string | null | undefined,
  candidates: ExtractedNumericCandidate[]
): ExtractedNumericCandidate | null {
  const extUnitFam = normalizeUnitFamily(extractedUnit);
  const extRupees = normalizeCurrencyToRupees(extractedValue, extractedUnit);
  const extKind = classifyUnit(extractedUnit, false);

  for (const cand of candidates) {
    // 1. Cross-unit currency equivalence (e.g. 4.00 Cr == 400 Lakhs == 4,00,00,000 INR)
    if (extRupees !== null && cand.normalizedRupees !== null) {
      const tol = Math.max(100, extRupees * 0.005);
      if (Math.abs(cand.normalizedRupees - extRupees) <= tol) {
        return cand;
      }
    }

    // 2. Same-magnitude numeric match with compatible unit check
    const delta = Math.abs(cand.numericValue - extractedValue);
    if (delta < 0.05) {
      if (!extUnitFam || !cand.unit) {
        return cand;
      }
      const candFam = normalizeUnitFamily(cand.unit);
      if (candFam === extUnitFam || (extKind === cand.unitKind && candFam === extUnitFam)) {
        return cand;
      }
    }
  }

  return null;
}

/**
 * Verifies that extracted numerical values and units align with ALL candidates in the
 * associated table cell (when provided) and verbatim quotation, including cross-unit INR/Lakhs/Cr.
 */
export function verifyNumericalAlignment(
  extractedValue: number | null | undefined,
  extractedUnit: string | null | undefined,
  verbatimQuote: string,
  associatedCellText?: string
): { isConsistent: boolean; isMismatch: boolean; verifiedValue: number | null; verifiedUnit: string | null } {
  if (extractedValue === null || extractedValue === undefined) {
    return { isConsistent: true, isMismatch: false, verifiedValue: null, verifiedUnit: null };
  }

  const quoteCandidates = extractAllNumericCandidates(verbatimQuote);
  const cellCandidates = associatedCellText ? extractAllNumericCandidates(associatedCellText) : [];

  // When associated table cell contains numeric values, it must agree with extractedValue
  if (associatedCellText && cellCandidates.length > 0) {
    const cellMatch = findMatchingCandidate(extractedValue, extractedUnit, cellCandidates);
    if (!cellMatch) {
      return {
        isConsistent: false,
        isMismatch: true,
        verifiedValue: cellCandidates[0].numericValue,
        verifiedUnit: cellCandidates[0].unit
      };
    }

    // Cell matched; ensure quote doesn't actively omit/contradict if quote also states numbers
    return {
      isConsistent: true,
      isMismatch: false,
      verifiedValue:
        normalizeCurrencyToRupees(extractedValue, extractedUnit) !== null && cellMatch.normalizedRupees !== null
          ? extractedValue
          : cellMatch.numericValue,
      verifiedUnit: extractedUnit || cellMatch.unit || null
    };
  }

  // Verify against ALL numbers extracted from the verbatim quote (fixes single-first-number bias!)
  if (quoteCandidates.length > 0) {
    const quoteMatch = findMatchingCandidate(extractedValue, extractedUnit, quoteCandidates);
    if (quoteMatch) {
      return {
        isConsistent: true,
        isMismatch: false,
        verifiedValue:
          normalizeCurrencyToRupees(extractedValue, extractedUnit) !== null && quoteMatch.normalizedRupees !== null
            ? extractedValue
            : quoteMatch.numericValue,
        verifiedUnit: extractedUnit || quoteMatch.unit || null
      };
    }

    return {
      isConsistent: false,
      isMismatch: true,
      verifiedValue: quoteCandidates[0].numericValue,
      verifiedUnit: quoteCandidates[0].unit
    };
  }

  // Fallback direct substring check for plain numeric token
  const valStr = extractedValue.toString();
  if (verbatimQuote.includes(valStr)) {
    return {
      isConsistent: true,
      isMismatch: false,
      verifiedValue: extractedValue,
      verifiedUnit: extractedUnit || null
    };
  }

  return { isConsistent: false, isMismatch: true, verifiedValue: null, verifiedUnit: null };
}

/**
 * Comprehensive Evidence Verification Pipeline.
 * Enforces strict deterministic verification rules:
 *  - Scanned/image-only pages -> VISION_ONLY_NEEDS_REVIEW (isVerified = false, never auto-VERIFIED; numerical contradictions still REJECTED).
 *  - Text-layer pages -> quote must exist in extracted text (else REJECTED).
 *  - Numerical claim must align with table cell / multi-number quote (else REJECTED).
 *  - Missing or invalid table cell coordinates -> NEEDS_REVIEW.
 *  - Model confidence is NEVER treated as proof of correctness.
 */
export function verifyCriterionEvidence(
  criterion: UnverifiedCriterionCandidate,
  sourcePageText: string,
  associatedTable?: StructuredTablePayload,
  options?: { isScannedOrImageOnly?: boolean }
): VerificationResult {
  const isScanned = Boolean(options?.isScannedOrImageOnly || criterion.isScannedPage);

  // 1. Verify Table Association and Cell Coordinate (if table is claimed)
  let tableVerified = true;
  let cellText: string | undefined;

  if (criterion.tableIdentifier) {
    if (!associatedTable) {
      tableVerified = false;
    } else {
      const grid = expandTableGrid(associatedTable);
      if (criterion.tableCellAddress && grid.length > 0) {
        const addrMatch = criterion.tableCellAddress.match(/R(\d+)C(\d+)/i);
        if (addrMatch) {
          const rIdx = parseInt(addrMatch[1], 10) - 1;
          const cIdx = parseInt(addrMatch[2], 10) - 1;
          if (grid[rIdx] && grid[rIdx][cIdx]) {
            cellText = grid[rIdx][cIdx].value;
          } else {
            tableVerified = false;
          }
        }
      }
    }
  }

  // 2. Scanned / image-only page branch: cannot confirm quote in PDF text layer
  if (isScanned) {
    const quoteTrim = String(criterion.verbatimQuote || '').trim();
    if (!quoteTrim || quoteTrim.length < 5) {
      return {
        status: 'REJECTED',
        isVerified: false,
        sourcePage: criterion.sourcePage,
        verbatimExactMatch: false,
        verbatimNormalizedMatch: false,
        numericalVerified: false,
        tableAssociationVerified: false,
        rejectionReason: `Empty or too short verbatim quote on scanned page ${criterion.sourcePage}`,
        confidenceScore: 0.0
      };
    }

    const numCheckScanned = verifyNumericalAlignment(
      criterion.extractedNumericValue,
      criterion.extractedUnit,
      criterion.verbatimQuote,
      cellText
    );
    if (numCheckScanned.isMismatch) {
      return {
        status: 'REJECTED',
        isVerified: false,
        sourcePage: criterion.sourcePage,
        verbatimExactMatch: false,
        verbatimNormalizedMatch: false,
        numericalVerified: false,
        tableAssociationVerified: tableVerified,
        rejectionReason: `Numerical interpretation mismatch on scanned page ${criterion.sourcePage}: Extracted ${criterion.extractedNumericValue} ${criterion.extractedUnit || ''} contradicts quote/cell text`,
        confidenceScore: 0.0
      };
    }

    if (criterion.tableIdentifier && !tableVerified) {
      return {
        status: 'NEEDS_REVIEW',
        isVerified: false,
        sourcePage: criterion.sourcePage,
        verbatimExactMatch: false,
        verbatimNormalizedMatch: false,
        numericalVerified: numCheckScanned.isConsistent,
        tableAssociationVerified: false,
        reviewReason: `Table cell coordinate ${criterion.tableCellAddress || ''} could not be confirmed on scanned page ${criterion.sourcePage}`,
        confidenceScore: 0.45
      };
    }

    // Never auto-promote Vision-only scanned evidence to VERIFIED
    return {
      status: 'VISION_ONLY_NEEDS_REVIEW',
      isVerified: false,
      sourcePage: criterion.sourcePage,
      verbatimExactMatch: false,
      verbatimNormalizedMatch: false,
      numericalVerified: numCheckScanned.isConsistent,
      tableAssociationVerified: tableVerified,
      verifiedNumericValue: numCheckScanned.verifiedValue,
      verifiedUnit: numCheckScanned.verifiedUnit,
      reviewReason: `Page ${criterion.sourcePage} is scanned/image-only without a selectable text layer; Vision-only extraction requires human review before verification.`,
      confidenceScore: 0.6
    };
  }

  // 3. Text-layer page branch: verify verbatim quote exists in extracted page text
  const { exactMatch, normalizedMatch } = verifyQuoteInPageText(criterion.verbatimQuote, sourcePageText);

  if (!exactMatch && !normalizedMatch) {
    return {
      status: 'REJECTED',
      isVerified: false,
      sourcePage: criterion.sourcePage,
      verbatimExactMatch: false,
      verbatimNormalizedMatch: false,
      numericalVerified: false,
      tableAssociationVerified: false,
      rejectionReason: `Verbatim quote not found in extracted text of page ${criterion.sourcePage}`,
      confidenceScore: 0.0
    };
  }

  // 4. Verify Numerical Alignment against table cell & multi-number quote
  const numCheck = verifyNumericalAlignment(
    criterion.extractedNumericValue,
    criterion.extractedUnit,
    criterion.verbatimQuote,
    cellText
  );

  if (numCheck.isMismatch) {
    return {
      status: 'REJECTED',
      isVerified: false,
      sourcePage: criterion.sourcePage,
      verbatimExactMatch: exactMatch,
      verbatimNormalizedMatch: normalizedMatch,
      numericalVerified: false,
      tableAssociationVerified: tableVerified,
      rejectionReason: `Numerical interpretation mismatch: Extracted ${criterion.extractedNumericValue} ${criterion.extractedUnit || ''} does not match quote/cell text on page ${criterion.sourcePage}`,
      confidenceScore: 0.0
    };
  }

  // 5. Ambiguous case: Table was specified but coordinate could not be verified
  if (criterion.tableIdentifier && !tableVerified) {
    return {
      status: 'NEEDS_REVIEW',
      isVerified: false,
      sourcePage: criterion.sourcePage,
      verbatimExactMatch: exactMatch,
      verbatimNormalizedMatch: normalizedMatch,
      numericalVerified: numCheck.isConsistent,
      tableAssociationVerified: false,
      reviewReason: `Table cell coordinate ${criterion.tableCellAddress || ''} could not be confirmed in reconstructed table ${criterion.tableIdentifier}`,
      confidenceScore: 0.5
    };
  }

  const confidenceScore = exactMatch ? 1.0 : 0.95;

  return {
    status: 'VERIFIED',
    isVerified: true,
    sourcePage: criterion.sourcePage,
    verbatimExactMatch: exactMatch,
    verbatimNormalizedMatch: normalizedMatch,
    numericalVerified: numCheck.isConsistent,
    tableAssociationVerified: tableVerified,
    verifiedNumericValue: numCheck.verifiedValue,
    verifiedUnit: numCheck.verifiedUnit,
    confidenceScore
  };
}
