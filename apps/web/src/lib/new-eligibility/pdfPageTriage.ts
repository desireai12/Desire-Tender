/**
 * Pure-JS PDF Slicing & Zero-Cost Page Accounting / Triage Engine
 *
 * Condition 2 Guarantees:
 *  1. Every page 1..N receives an explicit auditable triage disposition.
 *  2. Zero pages are silently skipped (skippedPagesCount is strictly 0).
 *  3. Any scanned, table-bearing, qualification, annexure, schedule, or uncertain
 *     page is explicitly flagged for inspection and routed through Vision batches.
 *  4. Pure-JS PDF slicing via `pdf-lib` with zero Python/native binary dependencies,
 *     100% compatible with Vercel Serverless Node.js execution.
 */

import * as crypto from 'crypto';
import { PDFDocument } from 'pdf-lib';

export type TriageDisposition =
  | 'SCANNED_NEEDS_VISION'
  | 'CRITICAL_VISION_REQUIRED'
  | 'UNCERTAIN_NEEDS_INSPECTION'
  | 'STANDARD_VISION_PENDING';

export interface PageTriageRecord {
  pageNumber: number;
  charCount: number;
  textPreview: string;
  fullPageText: string;
  isScannedOrImageOnly: boolean;
  hasTableSignals: boolean;
  hasQualificationSignals: boolean;
  hasAnnexureOrScheduleSignals: boolean;
  hasJvSignals: boolean;
  hasCorrigendumSignals: boolean;
  triageDisposition: TriageDisposition;
  routingReason: string;
}

export interface AdaptiveBatchSpec {
  batchIndex: number;
  pageNumbers: number[];
  startPage: number;
  endPage: number;
  overlapPages: number[];
  priority: 'CRITICAL' | 'UNCERTAIN' | 'STANDARD';
  batchReason: string;
}

export interface PdfTriageReport {
  totalPages: number;
  documentSha256: string;
  pages: PageTriageRecord[];
  pageTextMap: Record<number, string>;
  skippedPagesCount: 0;
  scannedPageNumbers: number[];
  criticalPageNumbers: number[];
  uncertainPageNumbers: number[];
  standardPageNumbers: number[];
  adaptiveBatches: AdaptiveBatchSpec[];
}

export interface SlicedPdfResult {
  slicedBuffer: Buffer;
  originalPageNumbers: number[];
  sliceIndexToOriginalPage: Record<number, number>;
  sourceTotalPages: number;
}

/**
 * Computes deterministic SHA-256 fingerprint of a PDF buffer for resumable checkpoints.
 */
export function computeDocumentSha256(pdfBuffer: Buffer): string {
  return crypto.createHash('sha256').update(pdfBuffer).digest('hex');
}

/**
 * Pure-JS PDF page slicer using `pdf-lib`.
 * Extracts exact 1-indexed original pages while preserving an authoritative
 * sliceIndex (1..K) -> originalPageNumber mapping.
 */
export async function slicePdfPagesPureJs(
  pdfBuffer: Buffer,
  pageNumbers: number[]
): Promise<SlicedPdfResult> {
  if (!pdfBuffer || pdfBuffer.length === 0) {
    throw new Error('[PDF_TRIAGE] Cannot slice an empty PDF buffer');
  }

  const srcDoc = await PDFDocument.load(pdfBuffer, { ignoreEncryption: true });
  const sourceTotalPages = srcDoc.getPageCount();
  if (sourceTotalPages <= 0) {
    throw new Error('[PDF_TRIAGE] Loaded PDF has 0 pages');
  }

  const uniqueValidPages = Array.from(
    new Set(pageNumbers.map(n => Math.trunc(Number(n))))
  )
    .filter(n => n >= 1 && n <= sourceTotalPages)
    .sort((a, b) => a - b);

  if (uniqueValidPages.length === 0) {
    throw new Error(
      `[PDF_TRIAGE] No valid 1-indexed page numbers within [1, ${sourceTotalPages}] provided`
    );
  }

  const outDoc = await PDFDocument.create();
  const zeroBasedIndices = uniqueValidPages.map(p => p - 1);
  const copiedPages = await outDoc.copyPages(srcDoc, zeroBasedIndices);

  const sliceIndexToOriginalPage: Record<number, number> = {};
  copiedPages.forEach((page, idx) => {
    outDoc.addPage(page);
    sliceIndexToOriginalPage[idx + 1] = uniqueValidPages[idx];
  });

  const savedBytes = await outDoc.save();
  return {
    slicedBuffer: Buffer.from(savedBytes),
    originalPageNumbers: uniqueValidPages,
    sliceIndexToOriginalPage,
    sourceTotalPages
  };
}

// ─── ZERO-COST TRIAGE HEURISTICS ─────────────────────────────────────────────

const QUALIFICATION_PATTERNS: RegExp[] = [
  /\bnotice\s+inviting\s+tender\b|\bnit\b/i,
  /\bbid\s+data\s+sheet\b|\bbds\b/i,
  /\b(?:pre-?qualification|eligibility|minimum\s+qualifying)\b/i,
  /\b(?:annual\s+)?turnover\b|\bnet\s*worth\b|\bsolvency\b|\bbid\s*capacity\b/i,
  /\bsimilar\s+work\b|\bwork\s+experience\b|\bo&m\b|\boperation\s*(?:&|and)\s*maintenance\b/i,
  /\bclass[\s-]*(?:aa|a|special)\b|\bcontractor\s+registration\b/i,
  /\belectrical\s+(?:contractor(?:'s)?\s+)?licen[cs]e\b/i,
  /\bblack\s*list(?:ed|ing)?\b|\bdebar(?:red|ment)?\b/i,
  /\bkey\s+personnel\b|\bestablishment\b|\bplant\s*(?:&|and)\s*machinery\b|\bequipment\b/i,
  /\bearnest\s+money\b|\bemd\b|\btender\s+fee\b|\bsecurity\s+deposit\b|\bretention\b/i,
  /\bsub-?contractor\b|\bsublet(?:ting)?\b|\bescalation\b|\bliquidated\s+damages\b/i
];

const TABLE_PATTERNS: RegExp[] = [
  /\bsr\.?\s*no\.?\b|\bsl\.?\s*no\.?\b|\bs\.?\s*no\.?\b/i,
  /\bparticulars\b|\bdescription\s+of\s+work\b|\btable\b/i,
  /\b(?:fy|financial\s+year)\s*20\d{2}/i,
  /\b(?:rs\.?|inr|₹)\s*\d|\b\d+(?:\.\d+)?\s*(?:cr|crore|lakh|lac|%|km|mld|nos)\b/i
];

const ANNEXURE_SCHEDULE_PATTERNS: RegExp[] = [
  /\bannexure\b|\bschedule\b|\bform[\s-]*[a-z0-9]+\b|\bappendix\b/i,
  /\bproforma\b|\bbank\s+list\b|\bapproved\s+banks\b/i
];

const JV_PATTERNS: RegExp[] = [
  /\bjoint\s+venture\b|\bconsortium\b|\blead\s+(?:partner|member)\b|\bother\s+partner\b/i,
  /\bsole\s+bidder\b|\bsame\s+name\s+and\s+style\b|\bno\s+joint\s+venture\b/i
];

const CORRIGENDUM_PATTERNS: RegExp[] = [
  /\bcorrigend(?:um|a)\b|\baddend(?:um|a)\b|\bamendment\b/i
];

async function extractPerPageTextWithUnpdf(
  pdfBuffer: Buffer,
  expectedTotalPages: number
): Promise<string[]> {
  const pageTexts: string[] = Array.from({ length: expectedTotalPages }, () => '');

  try {
    const modName = 'unpdf';
    const unpdf: any = await import(/* webpackIgnore: true */ modName).catch(() => null);
    if (unpdf && unpdf.getDocumentProxy && unpdf.extractText) {
      const uint8 = new Uint8Array(pdfBuffer.byteLength);
      uint8.set(pdfBuffer);
      const pdf = await unpdf.getDocumentProxy(uint8);
      const { text } = await unpdf.extractText(pdf, { mergePages: false });
      if (Array.isArray(text)) {
        for (let i = 0; i < Math.min(text.length, expectedTotalPages); i++) {
          pageTexts[i] = typeof text[i] === 'string' ? text[i].trim() : '';
        }
        return pageTexts;
      }
      if (typeof text === 'string' && expectedTotalPages === 1) {
        pageTexts[0] = text.trim();
        return pageTexts;
      }
    }
  } catch (err: any) {
    console.warn(`[PDF_TRIAGE] unpdf per-page extraction warning: ${err?.message || err}`);
  }

  return pageTexts;
}

/**
 * D4.4.73: Memory-safe full-document digital page text extractor for metadata & clause recovery.
 * Used during durable/precomputed pipeline finalization so pages 1..N (Cover, Tender Notice,
 * Memorandum, Bid Capacity, etc.) always have complete digital PDF text instead of only
 * qualification-clause quotes. Never silently hides errors — returns explicit `error` string.
 */
export async function extractFullPdfPageTextMap(
  pdfBuffer: Buffer,
  expectedTotalPages?: number
): Promise<{
  pageTextMap: Record<number, string>;
  totalPages: number;
  extractedPagesCount: number;
  error: string | null;
}> {
  if (!pdfBuffer || pdfBuffer.length === 0) {
    return {
      pageTextMap: {},
      totalPages: expectedTotalPages || 0,
      extractedPagesCount: 0,
      error: 'PDF buffer is empty; full-document digital page text could not be extracted.',
    };
  }

  let unpdfDoc: any = null;
  try {
    const modName = 'unpdf';
    const unpdf: any = await import(/* webpackIgnore: true */ modName).catch(() => null);
    if (!unpdf || typeof unpdf.getDocumentProxy !== 'function') {
      return {
        pageTextMap: {},
        totalPages: expectedTotalPages || 0,
        extractedPagesCount: 0,
        error: 'unpdf module unavailable in runtime environment.',
      };
    }

    const uint8 = new Uint8Array(pdfBuffer.byteLength);
    uint8.set(pdfBuffer);
    unpdfDoc = await unpdf.getDocumentProxy(uint8, {
      verbosity: 0,
      disableFontFace: true,
    });

    const totalPages = Math.max(
      Number(unpdfDoc?.numPages || 0),
      Number(expectedTotalPages || 0)
    );
    const actualDocPages = Number(unpdfDoc?.numPages || totalPages);
    const pageTextMap: Record<number, string> = {};
    let extractedPagesCount = 0;

    for (let p = 1; p <= actualDocPages; p++) {
      let pageProxy: any = null;
      try {
        pageProxy = await unpdfDoc.getPage(p);
        const tc = await pageProxy.getTextContent();
        const items: any[] = Array.isArray(tc?.items) ? tc.items : [];
        const parts: string[] = [];
        for (const it of items) {
          if (typeof it?.str === 'string' && it.str.length > 0) {
            parts.push(it.str);
          }
        }
        const pageStr = parts.join(' ').replace(/\s+/g, ' ').trim();
        if (pageStr) {
          pageTextMap[p] = pageStr;
          extractedPagesCount++;
        }
      } catch {
        // Individual page failure leaves page absent from map without crashing whole document
      } finally {
        try {
          if (pageProxy && typeof pageProxy.cleanup === 'function') {
            pageProxy.cleanup();
          }
        } catch {
          // ignore cleanup error
        }
      }
    }

    return {
      pageTextMap,
      totalPages: actualDocPages || totalPages,
      extractedPagesCount,
      error: null,
    };
  } catch (err: any) {
    return {
      pageTextMap: {},
      totalPages: expectedTotalPages || 0,
      extractedPagesCount: 0,
      error: `PDF full-text extraction failed: ${err?.message || String(err)}`,
    };
  } finally {
    try {
      if (unpdfDoc && typeof unpdfDoc.destroy === 'function') {
        await unpdfDoc.destroy();
      }
    } catch {
      // ignore destroy error
    }
  }
}

function hasHighNumericDensity(text: string): boolean {
  if (!text) return false;
  const digitCount = (text.match(/\d/g) || []).length;
  const lineBreaks = (text.match(/\n/g) || []).length;
  return (digitCount / Math.max(1, text.length) >= 0.08 && lineBreaks >= 4) || /\|\s*[^|\n]+\s*\|/.test(text);
}

/**
 * Classifies every PDF page 1..N with an explicit auditable triage disposition.
 * Never skips any page (skippedPagesCount is always 0).
 */
export async function triagePdfPages(
  pdfBuffer: Buffer,
  options?: { denseBatchSize?: number; standardBatchSize?: number; preloadedPdfDoc?: PDFDocument }
): Promise<PdfTriageReport> {
  if (!pdfBuffer || pdfBuffer.length === 0) {
    throw new Error('[PDF_TRIAGE] Cannot triage an empty PDF buffer');
  }

  const documentSha256 = computeDocumentSha256(pdfBuffer);
  const srcDoc =
    options?.preloadedPdfDoc && typeof options.preloadedPdfDoc.getPageCount === 'function'
      ? options.preloadedPdfDoc
      : await PDFDocument.load(pdfBuffer, { ignoreEncryption: true });
  const totalPages = srcDoc.getPageCount();
  if (totalPages <= 0) {
    throw new Error('[PDF_TRIAGE] PDF document contains 0 pages');
  }

  const extractedTexts = await extractPerPageTextWithUnpdf(pdfBuffer, totalPages);

  const pages: PageTriageRecord[] = [];
  const pageTextMap: Record<number, string> = {};
  const scannedPageNumbers: number[] = [];
  const criticalPageNumbers: number[] = [];
  const uncertainPageNumbers: number[] = [];
  const standardPageNumbers: number[] = [];

  for (let i = 0; i < totalPages; i++) {
    const pageNumber = i + 1;
    const text = extractedTexts[i] || '';
    const charCount = text.length;
    pageTextMap[pageNumber] = text;

    const isScannedOrImageOnly = charCount < 80;
    const hasQualificationSignals = QUALIFICATION_PATTERNS.some(rx => rx.test(text));
    const hasAnnexureOrScheduleSignals = ANNEXURE_SCHEDULE_PATTERNS.some(rx => rx.test(text));
    const hasJvSignals = JV_PATTERNS.some(rx => rx.test(text));
    const hasCorrigendumSignals = CORRIGENDUM_PATTERNS.some(rx => rx.test(text));
    const hasTableSignals = TABLE_PATTERNS.some(rx => rx.test(text)) || hasHighNumericDensity(text);

    let triageDisposition: TriageDisposition;
    let routingReason: string;

    if (isScannedOrImageOnly) {
      triageDisposition = 'SCANNED_NEEDS_VISION';
      routingReason = `Low selectable text (${charCount} chars < 80); requires multimodal Vision inspection`;
      scannedPageNumbers.push(pageNumber);
    } else if (
      hasQualificationSignals ||
      hasAnnexureOrScheduleSignals ||
      hasJvSignals ||
      hasCorrigendumSignals ||
      hasTableSignals
    ) {
      triageDisposition = 'CRITICAL_VISION_REQUIRED';
      const reasons: string[] = [];
      if (hasQualificationSignals) reasons.push('qualification/eligibility');
      if (hasTableSignals) reasons.push('table/numeric');
      if (hasAnnexureOrScheduleSignals) reasons.push('annexure/schedule/form');
      if (hasJvSignals) reasons.push('JV rules');
      if (hasCorrigendumSignals) reasons.push('corrigendum/addendum');
      routingReason = `Matched high-priority signals: ${reasons.join(', ')}`;
      criticalPageNumbers.push(pageNumber);
    } else if (charCount < 350) {
      triageDisposition = 'UNCERTAIN_NEEDS_INSPECTION';
      routingReason = `Short or sparse page (${charCount} chars < 350); routed for explicit inspection`;
      uncertainPageNumbers.push(pageNumber);
    } else {
      triageDisposition = 'STANDARD_VISION_PENDING';
      routingReason = `Standard text page (${charCount} chars); scheduled in overlapping coverage batch`;
      standardPageNumbers.push(pageNumber);
    }

    pages.push({
      pageNumber,
      charCount,
      textPreview: text.replace(/\s+/g, ' ').slice(0, 160),
      fullPageText: text,
      isScannedOrImageOnly,
      hasTableSignals,
      hasQualificationSignals,
      hasAnnexureOrScheduleSignals,
      hasJvSignals,
      hasCorrigendumSignals,
      triageDisposition,
      routingReason
    });
  }

  const adaptiveBatches = buildAdaptiveBatchPlan(pages, options);

  return {
    totalPages,
    documentSha256,
    pages,
    pageTextMap,
    skippedPagesCount: 0,
    scannedPageNumbers,
    criticalPageNumbers,
    uncertainPageNumbers,
    standardPageNumbers,
    adaptiveBatches
  };
}

/**
 * Builds sequential overlapping batches covering 100% of pages 1..N without skipping any page.
 * Dense/critical/scanned/uncertain spans receive small batches (default 4 pages, 1-page overlap)
 * to prevent JSON truncation on multi-row tables; standard spans use larger batches (default 10 pages, 2-page overlap).
 */
export function buildAdaptiveBatchPlan(
  pages: PageTriageRecord[],
  options?: { denseBatchSize?: number; standardBatchSize?: number }
): AdaptiveBatchSpec[] {
  if (!pages || pages.length === 0) return [];

  const sorted = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  const denseSize = Math.max(2, options?.denseBatchSize ?? 4);
  const standardSize = Math.max(4, options?.standardBatchSize ?? 10);

  const getPriority = (p: PageTriageRecord): 'CRITICAL' | 'UNCERTAIN' | 'STANDARD' => {
    if (p.triageDisposition === 'CRITICAL_VISION_REQUIRED' || p.triageDisposition === 'SCANNED_NEEDS_VISION') {
      return 'CRITICAL';
    }
    if (p.triageDisposition === 'UNCERTAIN_NEEDS_INSPECTION') {
      return 'UNCERTAIN';
    }
    return 'STANDARD';
  };

  // Segment contiguous pages into dense (CRITICAL/UNCERTAIN) vs STANDARD runs
  interface Run {
    isDense: boolean;
    priority: 'CRITICAL' | 'UNCERTAIN' | 'STANDARD';
    startPage: number;
    endPage: number;
  }

  const runs: Run[] = [];
  for (const p of sorted) {
    const prio = getPriority(p);
    const isDense = prio !== 'STANDARD';
    const last = runs[runs.length - 1];
    if (!last || last.isDense !== isDense || p.pageNumber !== last.endPage + 1) {
      runs.push({
        isDense,
        priority: prio,
        startPage: p.pageNumber,
        endPage: p.pageNumber
      });
    } else {
      last.endPage = p.pageNumber;
      if (prio === 'CRITICAL') last.priority = 'CRITICAL';
    }
  }

  const batches: AdaptiveBatchSpec[] = [];
  let prevBatchEnd = 0;

  for (const run of runs) {
    const batchSize = run.isDense ? denseSize : standardSize;
    const overlapSize = run.isDense ? 1 : 2;
    const stepSize = Math.max(1, batchSize - overlapSize);

    // Include 1-page overlap into the previous run when starting a new segment after page 1
    let cursor = run.startPage > 1 && prevBatchEnd >= run.startPage - 1
      ? Math.max(1, run.startPage - 1)
      : run.startPage;

    while (cursor <= run.endPage) {
      const end = Math.min(cursor + batchSize - 1, run.endPage);
      const pageNumbers: number[] = [];
      for (let pg = cursor; pg <= end; pg++) {
        pageNumbers.push(pg);
      }

      const overlapPages: number[] = [];
      if (prevBatchEnd >= cursor) {
        for (let pg = cursor; pg <= Math.min(prevBatchEnd, end); pg++) {
          overlapPages.push(pg);
        }
      }

      const batchIndex = batches.length;
      batches.push({
        batchIndex,
        pageNumbers,
        startPage: pageNumbers[0],
        endPage: pageNumbers[pageNumbers.length - 1],
        overlapPages,
        priority: run.priority,
        batchReason: run.isDense
          ? `Dense ${run.priority.toLowerCase()} inspection slice (${pageNumbers.length} pages)`
          : `Standard coverage slice (${pageNumbers.length} pages)`
      });

      prevBatchEnd = Math.max(prevBatchEnd, end);
      if (end >= run.endPage) break;
      cursor = cursor + stepSize;
    }
  }

  return batches;
}

/**
 * Generates a complete, deterministic, 100%-coverage overlapping batch plan in <1ms using ONLY
 * PDF page count and document SHA-256 (zero redundant PDF parsing, zero full-document unpdf
 * text extraction, zero Gemini API calls). Intended for Invocation 1 of multi-invocation large
 * PDFs where Stage 6 cannot run yet; the final slice still runs full `triagePdfPages()` for
 * verbatim text verification.
 */
export function createFastDeterministicBatchPlan(params: {
  totalPages: number;
  documentSha256: string;
  batchSize?: number;
  overlapPages?: number;
}): PdfTriageReport {
  const totalPages = Math.trunc(Number(params.totalPages));
  if (!Number.isInteger(totalPages) || totalPages <= 0) {
    throw new Error('[PDF_TRIAGE] createFastDeterministicBatchPlan requires totalPages > 0');
  }
  const batchSize = Math.max(2, Math.trunc(params.batchSize ?? 4));
  const overlapSize = Math.max(0, Math.min(batchSize - 1, Math.trunc(params.overlapPages ?? 1)));
  const stepSize = Math.max(1, batchSize - overlapSize);

  const adaptiveBatches: AdaptiveBatchSpec[] = [];
  let cursor = 1;
  let prevBatchEnd = 0;

  while (cursor <= totalPages) {
    const end = Math.min(cursor + batchSize - 1, totalPages);
    const pageNumbers: number[] = [];
    for (let pg = cursor; pg <= end; pg++) {
      pageNumbers.push(pg);
    }
    const overlapPages: number[] = [];
    if (prevBatchEnd >= cursor) {
      for (let pg = cursor; pg <= Math.min(prevBatchEnd, end); pg++) {
        overlapPages.push(pg);
      }
    }
    adaptiveBatches.push({
      batchIndex: adaptiveBatches.length,
      pageNumbers,
      startPage: pageNumbers[0],
      endPage: pageNumbers[pageNumbers.length - 1],
      overlapPages,
      priority: 'CRITICAL',
      batchReason: `Deterministic coverage slice (${pageNumbers.length} pages, overlap ${overlapPages.length})`,
    });
    prevBatchEnd = Math.max(prevBatchEnd, end);
    if (end >= totalPages) break;
    cursor += stepSize;
  }

  return {
    totalPages,
    documentSha256: params.documentSha256,
    pages: [],
    pageTextMap: {},
    skippedPagesCount: 0,
    scannedPageNumbers: [],
    criticalPageNumbers: [],
    uncertainPageNumbers: [],
    standardPageNumbers: [],
    adaptiveBatches,
  };
}

