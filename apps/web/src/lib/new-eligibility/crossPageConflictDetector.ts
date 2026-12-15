/**
 * Cross-Page Conflict & Corrigendum Precedence Detector (Phase C Stage C3)
 *
 * Responsibilities:
 *  1. Detects conflicting financial, technical, and gate values across document pages.
 *  2. Normalizes cross-unit Indian currency values (e.g. Rs. 4.00 Cr === Rs. 400 Lakhs)
 *     so consistent multi-page restatements do not trigger false conflicts.
 *  3. Distinguishes authoritative corrigendum/addendum overrides (`CORRIGENDUM_SUPERSEDED`)
 *     from unresolved contradictions in the base tender document.
 *  4. Preserves explicit alternative qualification scenarios sharing an `alternativeGroupId`
 *     (`ALTERNATIVE_SCENARIO_PRESERVED`) without flagging them as conflicts.
 *  5. Flags unresolved contradictions as `CONFLICT_REQUIRES_HUMAN_REVIEW` with
 *     `effectiveClause: null` — NEVER choosing one conflicting value automatically.
 */

import type { CriterionType } from './dbTypes';
import { normalizeCurrencyToRupees } from './evidenceVerifier';

export type ConflictResolutionStatus =
  | 'CORRIGENDUM_SUPERSEDED'
  | 'CONFLICT_REQUIRES_HUMAN_REVIEW'
  | 'ALTERNATIVE_SCENARIO_PRESERVED';

export interface ConflictClauseInput {
  id?: string;
  criterionType: CriterionType;
  parameterKey?: string | null;
  clauseNumber?: string | null;
  sourcePage: number;
  title?: string;
  summary: string;
  verbatimQuote: string;
  extractedNumericValue?: number | null;
  extractedUnit?: string | null;
  normalizedPolicyValue?: string | null;
  alternativeGroupId?: string | null;
  isAddendum?: boolean;
  corrigendumSequence?: number | null;
}

export interface DetectedConflictRecord {
  conflictId: string;
  parameterKey: string;
  criterionType: CriterionType;
  status: ConflictResolutionStatus;
  clauses: ConflictClauseInput[];
  pages: number[];
  effectiveClause: ConflictClauseInput | null;
  supersededClauses: ConflictClauseInput[];
  explanation: string;
}

export interface CrossPageConflictReport {
  hasUnresolvedConflicts: boolean;
  unresolvedConflicts: DetectedConflictRecord[];
  corrigendumOverrides: DetectedConflictRecord[];
  preservedAlternatives: DetectedConflictRecord[];
  totalParametersChecked: number;
  auditNotes: string[];
}

function isCorrigendumClause(c: ConflictClauseInput): boolean {
  if (c.isAddendum) return true;
  const cn = String(c.clauseNumber || '').toLowerCase();
  const title = String(c.title || '').toLowerCase();
  return /corrigend|addend|amendment/.test(cn) || /^corrigend(?:um|a)\b|^addend(?:um|a)\b/.test(title);
}

function formatClauseValue(c: ConflictClauseInput): string {
  if (c.extractedNumericValue !== null && c.extractedNumericValue !== undefined) {
    return `${c.extractedNumericValue}${c.extractedUnit ? ` ${c.extractedUnit}` : ''}`;
  }
  if (c.normalizedPolicyValue) {
    return c.normalizedPolicyValue;
  }
  return c.summary;
}

/**
 * Checks whether two clause extractions represent the same requirement threshold/policy,
 * accounting for Indian currency conversion (Crores <-> Lakhs <-> INR).
 */
export function areConflictValuesEquivalent(a: ConflictClauseInput, b: ConflictClauseInput): boolean {
  // Policy value comparison if present
  if (a.normalizedPolicyValue || b.normalizedPolicyValue) {
    const pa = String(a.normalizedPolicyValue || '').trim().toLowerCase();
    const pb = String(b.normalizedPolicyValue || '').trim().toLowerCase();
    if (pa && pb) {
      if (pa !== pb) return false;
      if (
        (a.extractedNumericValue === null || a.extractedNumericValue === undefined) &&
        (b.extractedNumericValue === null || b.extractedNumericValue === undefined)
      ) {
        return true;
      }
    }
  }

  const aHasNum = a.extractedNumericValue !== null && a.extractedNumericValue !== undefined;
  const bHasNum = b.extractedNumericValue !== null && b.extractedNumericValue !== undefined;

  if (!aHasNum && !bHasNum) {
    // Compare normalized summary if neither carries numbers or policy codes
    return a.summary.trim().toLowerCase() === b.summary.trim().toLowerCase();
  }

  if (aHasNum !== bHasNum) {
    return false;
  }

  const aVal = Number(a.extractedNumericValue);
  const bVal = Number(b.extractedNumericValue);

  const aRupees = normalizeCurrencyToRupees(aVal, a.extractedUnit);
  const bRupees = normalizeCurrencyToRupees(bVal, b.extractedUnit);

  if (aRupees !== null && bRupees !== null) {
    const tol = Math.max(100, Math.max(aRupees, bRupees) * 0.005);
    return Math.abs(aRupees - bRupees) <= tol;
  }

  const unitA = String(a.extractedUnit || '').trim().toLowerCase();
  const unitB = String(b.extractedUnit || '').trim().toLowerCase();
  if (unitA && unitB && unitA !== unitB) {
    return false;
  }

  return Math.abs(aVal - bVal) < 0.05;
}

function clusterDistinctValues(clauses: ConflictClauseInput[]): ConflictClauseInput[][] {
  const clusters: ConflictClauseInput[][] = [];
  for (const c of clauses) {
    const existing = clusters.find(cl => areConflictValuesEquivalent(cl[0], c));
    if (existing) existing.push(c);
    else clusters.push([c]);
  }
  return clusters;
}

/**
 * Classifies measurement unit dimension so incompatible physical/monetary requirements
 * (e.g. INR similar-work value vs km pipeline length vs kW pumping vs MLD WTP) are never
 * flagged as contradicting each other even if they share a coarse parameterKey.
 */
function classifyUnitDimension(unit?: string | null): string {
  const u = String(unit || '').trim().toLowerCase();
  if (!u) return 'NONE';
  if (/^(?:inr|rs\.?|₹|cr(?:ore)?s?\.?|lakh(?:s)?|lac(?:s)?)$/.test(u)) return 'CURRENCY';
  if (/^(?:km|m|mm|meter|meters|metre|metres|rmt)$/.test(u)) return 'LENGTH';
  if (/^(?:kw|mw|hp|kva)$/.test(u)) return 'POWER';
  if (/^(?:mld|kld|lpd|m3\/d)$/.test(u)) return 'FLOW_CAPACITY';
  if (/^(?:ml|kl|lakh\s*litres?|litres?)$/.test(u)) return 'VOLUME';
  if (/^(?:years?|yrs?|months?|days?)$/.test(u)) return 'DURATION';
  if (/^(?:%|percent|percentage)$/.test(u)) return 'PERCENTAGE';
  return `UNIT_${u}`;
}

function isJvClauseProhibition(c: ConflictClauseInput): boolean {
  const txt = `${c.summary || ''} ${c.verbatimQuote || ''}`.toLowerCase();
  return (
    /\b(?:jv|joint\s*venture|consortium)\b[^.]{0,80}\b(?:not\s*(?:allowed|permitted|eligible|accepted)|prohibited|banned|disallowed)\b/i.test(txt) ||
    /\b(?:no|not\s*allowing)\s+(?:jv|joint\s*venture|consortium)\b/i.test(txt) ||
    /\b(?:single[- ]entity\s*(?:bid(?:der)?s?)?\s*only|only\s*single[- ]entity)\b/i.test(txt)
  );
}

function isJvClausePermission(c: ConflictClauseInput): boolean {
  if (isJvClauseProhibition(c)) return false;
  const txt = `${c.summary || ''} ${c.verbatimQuote || ''}`.toLowerCase();
  return (
    /\b(?:jv|joint\s*venture|consortium)\b[^.]{0,90}\b(?:allowed|permitted|eligible|shall\s*be\s*allowed|may\s*participate)\b/i.test(txt) ||
    /\b(?:maximum|max\.?)\s*(?:\d+|two|three|four|five|six)\s*(?:firms?|members?|partners?|companies)\b/i.test(txt) ||
    /\b(?:minimum|min\.?)\s*share\s*of\s*lead\s*(?:member|partner)\b/i.test(txt) ||
    /\bfinancial\s*strengths?\s*of\s*(?:all|each\s*of)\s*the\s*(?:jv|joint\s*venture)\s*members?\b/i.test(txt)
  );
}

/**
 * Analyzes verified or extracted clauses across all pages to detect cross-page conflicts,
 * corrigendum overrides, and alternative scenarios without auto-resolving base contradictions.
 */
export function detectCrossPageConflicts(clauses: ConflictClauseInput[]): CrossPageConflictReport {
  const rawGrouped = new Map<string, ConflictClauseInput[]>();

  for (const c of clauses) {
    const key = String(c.parameterKey || '').trim().toLowerCase();
    if (!key) continue;
    if (!rawGrouped.has(key)) rawGrouped.set(key, []);
    rawGrouped.get(key)!.push(c);
  }

  // Partition by incompatible unit dimensions when multiple explicit dimensions exist under one key
  // (e.g., INR currency value vs km length are distinct cumulative criteria, never a contradiction)
  const grouped = new Map<string, { displayKey: string; items: ConflictClauseInput[] }>();
  for (const [key, items] of rawGrouped.entries()) {
    const explicitDims = new Set(
      items.map(c => classifyUnitDimension(c.extractedUnit)).filter(d => d !== 'NONE')
    );
    if (explicitDims.size <= 1) {
      grouped.set(key, { displayKey: key, items });
    } else {
      for (const c of items) {
        const dim = classifyUnitDimension(c.extractedUnit);
        const dimKey = `${key}::${dim}`;
        if (!grouped.has(dimKey)) grouped.set(dimKey, { displayKey: key, items: [] });
        grouped.get(dimKey)!.items.push(c);
      }
    }
  }

  const unresolvedConflicts: DetectedConflictRecord[] = [];
  const corrigendumOverrides: DetectedConflictRecord[] = [];
  const preservedAlternatives: DetectedConflictRecord[] = [];
  const auditNotes: string[] = [];

  for (const { displayKey: paramKey, items: rawItems } of grouped.values()) {
    if (rawItems.length < 2) continue;

    // P1-1 (D4.4.57): Null-valued supporting forms (e.g. FORM-4 turnover reporting template)
    // must NOT conflict with numeric qualification thresholds under the same parameterKey.
    const numericItems = rawItems.filter(
      c => typeof c.extractedNumericValue === 'number' && Number.isFinite(c.extractedNumericValue)
    );
    const items = numericItems.length >= 1 ? numericItems : rawItems;
    if (items.length < 2) continue;

    // P1-1 (D4.4.57): Complementary JV policy clauses across different pages (e.g. Clause 34 p.46
    // + Clause 3.8(g) p.58) only conflict when one explicitly PROHIBITS JV and another explicitly
    // PERMITS JV (without a superseding corrigendum). Complementary permission/rule clauses are preserved.
    if (paramKey === 'jv_policy' && numericItems.length === 0) {
      const addendaJv = items.filter(isCorrigendumClause);
      const baseJv = items.filter(c => !isCorrigendumClause(c));
      const scopeJv = addendaJv.length > 0 ? addendaJv : baseJv;
      const hasProhibit = scopeJv.some(isJvClauseProhibition);
      const hasPermit = scopeJv.some(isJvClausePermission);
      if (!(hasProhibit && hasPermit)) {
        if (addendaJv.length > 0 && baseJv.length > 0) {
          const effectiveClause = addendaJv[addendaJv.length - 1];
          const supersededClauses = baseJv.filter(b => isJvClauseProhibition(b) !== isJvClauseProhibition(effectiveClause));
          if (supersededClauses.length > 0) {
            corrigendumOverrides.push({
              conflictId: `corr_${paramKey}_p${effectiveClause.sourcePage}`,
              parameterKey: paramKey,
              criterionType: effectiveClause.criterionType,
              status: 'CORRIGENDUM_SUPERSEDED',
              clauses: items,
              pages: Array.from(new Set(items.map(c => c.sourcePage))).sort((a, b) => a - b),
              effectiveClause,
              supersededClauses,
              explanation: `Corrigendum on page ${effectiveClause.sourcePage} supersedes prior JV policy clause(s).`,
            });
          }
        }
        continue;
      }
    }

    const addenda = items.filter(isCorrigendumClause);
    const baseItems = items.filter(c => !isCorrigendumClause(c));

    // Case A: Explicit alternative scenarios (e.g. Scenario 1 Rs. 4 Cr vs Scenario 2 Rs. 10 Cr)
    const altGroups = new Set(
      items.map(c => String(c.alternativeGroupId || '').trim()).filter(Boolean)
    );
    if (altGroups.size === 1 && items.every(c => Boolean(c.alternativeGroupId)) && addenda.length === 0) {
      const groupId = Array.from(altGroups)[0];
      const pages = Array.from(new Set(items.map(c => c.sourcePage))).sort((a, b) => a - b);
      preservedAlternatives.push({
        conflictId: `alt_${paramKey}_${groupId}`,
        parameterKey: paramKey,
        criterionType: items[0].criterionType,
        status: 'ALTERNATIVE_SCENARIO_PRESERVED',
        clauses: items,
        pages,
        effectiveClause: null,
        supersededClauses: [],
        explanation: `Preserved ${items.length} mutually alternative requirement options under group "${groupId}" across pages [${pages.join(', ')}].`
      });
      auditNotes.push(`Alternative scenario group "${groupId}" preserved for "${paramKey}".`);
      continue;
    }

    const allClusters = clusterDistinctValues(items);
    if (allClusters.length <= 1) {
      // Multi-page restatement with equivalent values (e.g. 4 Cr and 400 Lakhs) -> consistent!
      continue;
    }

    // Case B: Corrigendum / Addendum amendment present
    if (addenda.length > 0) {
      const sortedAddenda = [...addenda].sort((a, b) => {
        const seqDiff = (b.corrigendumSequence ?? 0) - (a.corrigendumSequence ?? 0);
        if (seqDiff !== 0) return seqDiff;
        return b.sourcePage - a.sourcePage;
      });

      const topSeq = sortedAddenda[0].corrigendumSequence ?? null;
      const topPage = sortedAddenda[0].sourcePage;
      const topAddenda = sortedAddenda.filter(a =>
        topSeq !== null ? a.corrigendumSequence === topSeq : a.sourcePage === topPage
      );
      const topClusters = clusterDistinctValues(topAddenda);

      if (topClusters.length === 1) {
        const effectiveClause = topAddenda[0];
        const supersededClauses = items.filter(c => c !== effectiveClause && !areConflictValuesEquivalent(c, effectiveClause));
        const pages = Array.from(new Set(items.map(c => c.sourcePage))).sort((a, b) => a - b);

        corrigendumOverrides.push({
          conflictId: `corr_${paramKey}_p${effectiveClause.sourcePage}`,
          parameterKey: paramKey,
          criterionType: effectiveClause.criterionType,
          status: 'CORRIGENDUM_SUPERSEDED',
          clauses: items,
          pages,
          effectiveClause,
          supersededClauses,
          explanation: `Corrigendum on page ${effectiveClause.sourcePage} supersedes earlier value(s) (${supersededClauses.map(s => `p.${s.sourcePage}: ${formatClauseValue(s)}`).join('; ')}) with "${formatClauseValue(effectiveClause)}".`
        });
        auditNotes.push(
          `Corrigendum on page ${effectiveClause.sourcePage} supersedes prior clause(s) for "${paramKey}".`
        );
        continue;
      }

      // Multiple top-rank addenda disagree -> cannot auto-resolve!
      const pages = Array.from(new Set(items.map(c => c.sourcePage))).sort((a, b) => a - b);
      unresolvedConflicts.push({
        conflictId: `conflict_${paramKey}_addenda`,
        parameterKey: paramKey,
        criterionType: items[0].criterionType,
        status: 'CONFLICT_REQUIRES_HUMAN_REVIEW',
        clauses: items,
        pages,
        effectiveClause: null,
        supersededClauses: [],
        explanation: `Conflicting corrigenda values for "${paramKey}" on pages [${pages.join(', ')}]; human review required before choosing any value.`
      });
      auditNotes.push(`CONFLICT_REQUIRES_HUMAN_REVIEW: Corrigenda disagree for "${paramKey}".`);
      continue;
    }

    // Case C: Base tender contains conflicting values across pages (excluding same alternative group)
    const baseClusters = clusterDistinctValues(baseItems);
    if (baseClusters.length > 1) {
      const pages = Array.from(new Set(baseItems.map(c => c.sourcePage))).sort((a, b) => a - b);
      const desc = baseClusters
        .map(cl => `p.${cl[0].sourcePage}: ${formatClauseValue(cl[0])}`)
        .join(' vs ');
      unresolvedConflicts.push({
        conflictId: `conflict_${paramKey}_${pages.join('_')}`,
        parameterKey: paramKey,
        criterionType: baseItems[0].criterionType,
        status: 'CONFLICT_REQUIRES_HUMAN_REVIEW',
        clauses: baseItems,
        pages,
        effectiveClause: null, // Strictly NEVER auto-select one conflicting value!
        supersededClauses: [],
        explanation: `Unresolved base-tender conflict for "${paramKey}" across pages [${pages.join(', ')}] (${desc}). Human review required.`
      });
      auditNotes.push(`CONFLICT_REQUIRES_HUMAN_REVIEW: "${paramKey}" conflicts across pages [${pages.join(', ')}] (${desc}).`);
    }
  }

  return {
    hasUnresolvedConflicts: unresolvedConflicts.length > 0,
    unresolvedConflicts,
    corrigendumOverrides,
    preservedAlternatives,
    totalParametersChecked: grouped.size,
    auditNotes
  };
}

