/**
 * Phase D4.4.45 — Production PDF Intelligence Analyser Tests
 *
 * Covers every Section 9 test requirement with ZERO Gemini API calls ($0 cost):
 *  - 1-page, 3-page, and 5-page PDFs
 *  - Scanned/image-only pages
 *  - Running headers & footers stripping vs. repeated meaningful tender clauses preservation
 *  - Legacy KrutiDev text & Unicode en-dash headings
 *  - Multi-page tables, embedded images vs. drawings, corrigenda, annexures, cross-references
 *  - Corrupted/unreadable pages without crashing
 *  - Strict inspection vs. local extraction vs. Gemini queued vs. visual/human review accounting
 *  - Full 684-page Final06.pdf verification & comparison against D4.4.44 PoC baseline
 */

import * as fs from 'fs';
import { PDFDocument } from 'pdf-lib';
import {
  analysePdfIntelligence,
  detectLegacyNonUnicodeFontEncoding,
  PDF_INTELLIGENCE_ANALYSIS_VERSION,
} from '../apps/web/src/lib/new-eligibility/pdfIntelligenceAnalyser';

const FINAL06_PATH = 'C:\\Users\\Garv Khandelwal\\Downloads\\Final06.pdf';

let passed = 0;
let failed = 0;

function check(name: string, cond: boolean, detail?: string) {
  if (cond) {
    passed++;
    console.log(`  [PASS] ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    failed++;
    console.error(`  [FAIL] ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

async function makeSyntheticPdfBuffer(pageCount: number, drawImageOnPages: number[] = []): Promise<Buffer> {
  const doc = await PDFDocument.create();
  // Valid 1x1 transparent PNG bytes
  const tinyPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
  );
  const embedded = drawImageOnPages.length > 0 ? await doc.embedPng(tinyPng) : null;

  for (let i = 1; i <= pageCount; i++) {
    const page = doc.addPage([595, 842]);
    if (embedded && drawImageOnPages.includes(i)) {
      page.drawImage(embedded, { x: 40, y: 700, width: 80, height: 80 });
    } else {
      page.drawText(`Synthetic Tender Page ${i}`, { x: 40, y: 780, size: 11 });
    }
  }
  return Buffer.from(await doc.save());
}

async function main() {
  console.log('=== PHASE D4.4.45 — PDF INTELLIGENCE ANALYSER TESTS ===');

  // 1. 1-page, 3-page, 5-page PDFs (boundary sizes, strict 1-indexed ledger, accounting separation)
  console.log('\n1. Small PDF Boundaries (1p, 3p, 5p)');
  for (const n of [1, 3, 5]) {
    const buf = await makeSyntheticPdfBuffer(n);
    const res = await analysePdfIntelligence(buf, {
      customPerPageExtractor: async (_b, count) =>
        Array.from({ length: count }, (_, idx) => ({
          pageNumber: idx + 1,
          text:
            idx === 0
              ? 'Minimum average annual turnover Rs. 25 Cr in last 5 financial years. Positive Net Worth required.'
              : `Clause ${idx + 1}: General administrative tender text spanning sufficient characters to test digital classification without false positives across boundaries. Additional boilerplate details for bidder reference and records.`,
        })),
    });
    check(
      `${n}-page PDF produces ${n} unique ledger records, all completeness assertions pass, resolved === 0`,
      res.analysisVersion === PDF_INTELLIGENCE_ANALYSIS_VERSION &&
        res.totalPages === n &&
        res.ledger.length === n &&
        res.accounting.pagesInspected === n &&
        res.accounting.pagesSuccessfullyResolved === 0 &&
        res.accounting.pagesUnresolved === n &&
        res.completenessAssertions.every((a) => a.pass),
      `batches=${res.extractionPlan.batches.length}, queued=${res.accounting.pagesQueuedForGemini}/${n}`
    );
  }

  // 2. Running header/footer stripping vs. repeated clauses + KrutiDev + Unicode dashes + images + drawings + tables + corrigenda + cross-refs + corrupted pages
  console.log('\n2. Rich Edge Cases (Headers/Footers, Repeated Clauses, KrutiDev, Unicode Dashes, Tables, Drawings, Corrupted Page)');
  const edgePdfBuf = await makeSyntheticPdfBuffer(24, [4, 10, 11]);
  const repeatedMarginHeader =
    'Public Tender Project Header with 5 years O&M and Defect Liability Period';
  const repeatedLegalClause =
    'Minimum average annual turnover shall be Rs. 20 Crore in preceding 3 financial years for joint venture lead partner.';

  const customPages = Array.from({ length: 24 }, (_, idx) => {
    const p = idx + 1;
    if (p === 4) {
      // Scanned page masked ONLY by running header + page number footer!
      return { pageNumber: p, text: `${repeatedMarginHeader}\n4 | P a g e` };
    }
    if (p === 5) {
      // Legacy KrutiDev Hindi + Unicode en-dash heading (Page 115 pattern)
      return {
        pageNumber: p,
        text: `${repeatedMarginHeader}\nANNEXURE – 2\nizi=& ^^l^^ 'kiFk&i= Ykksd fuekZ.k vf/kdkjh ds ifjf'k"B 16 fu;e fufonk lfonk ds fy;s\n5 | P a g e`,
      };
    }
    if (p === 6 || p === 7) {
      // Multi-page eligibility table (Page 7 only has continuation + numeric rows -> must link to Page 6 span!)
      return {
        pageNumber: p,
        text:
          p === 6
            ? `${repeatedMarginHeader}\nTable 1.1 Financial Eligibility Summary\nSr. No. | Criterion | Threshold\n1 | Annual Turnover | Rs. 30 Cr\n6 | P a g e`
            : `${repeatedMarginHeader}\nContinued from previous page\n2 | Solvency | Rs. 6 Cr\nSub-total verified rows across years 2021-2025\n7 | P a g e`,
      };
    }
    if (p === 10) {
      // Rich digital text page with a decorative embedded logo image — must NOT be misclassified as a scanned page or diagram!
      return {
        pageNumber: p,
        text: `${repeatedMarginHeader}\nThis general narrative chapter explains administrative submission rules, courier addresses, office hours, opening formalities, correspondence protocols, and standard procedural notes for bidders participating in public procurement tenders across state departments without any visual diagram or chart attached to this specific narrative sheet. Further administrative reminders continue in standard prose.\n10 | P a g e`,
      };
    }
    if (p === 11) {
      // Genuine layout plan / drawing page with low word count + embedded image
      return {
        pageNumber: p,
        text: `${repeatedMarginHeader}\nGA DRAWING LAYOUT PLAN\nScale: NTS\nDrg. No. WTP-01\n11 | P a g e`,
      };
    }
    if (p === 12) {
      // Corrigendum cross-referencing Page 21
      return {
        pageNumber: p,
        text: `${repeatedMarginHeader}\nCorrigendum-1: Refer Page 21 for revised qualification threshold amendment and read as Rs. 22 Crore.\n12 | P a g e`,
      };
    }
    if (p === 15 || p === 16 || p === 17 || p === 18 || p === 19 || p === 20 || p === 22) {
      // Meaningful legal clause repeating across pages -> MUST NOT be stripped as margin noise!
      return {
        pageNumber: p,
        text: `${repeatedMarginHeader}\n${repeatedLegalClause}\n${p} | P a g e`,
      };
    }
    if (p === 13) {
      // Corrupted page exception
      return { pageNumber: p, error: 'Corrupted stream object on page 13' };
    }
    if (p === 21) {
      // Low-signal target page promoted to CONTEXT_REQUIRED because Corrigendum Page 12 references "Page 21"
      return {
        pageNumber: p,
        text: `${repeatedMarginHeader}\nAdministrative reference sheet carrying supporting notes, explanatory schedule footnotes, supplementary office circulars, and record formatting conventions spanning more than two hundred and eighty characters of plain prose without explicit threshold keywords.\n21 | P a g e`,
      };
    }
    return {
      pageNumber: p,
      text: `${repeatedMarginHeader}\nStandard administrative condition prose explaining general office correspondence, archiving guidelines, dispatch instructions, and document binding instructions spanning over two hundred and eighty characters with zero eligibility criteria on this page.\n${p} | P a g e`,
    };
  });

  const edgeRes = await analysePdfIntelligence(edgePdfBuf, {
    customPerPageExtractor: async () => customPages,
  });
  const byPg = new Map(edgeRes.ledger.map((r) => [r.pageNumber, r]));

  check(
    'Running header & generic footer stripped while meaningful repeated financial clause is PROTECTED',
    edgeRes.headerFooterReport.repeatedMarginLines.some((e) => e.normalizedLine.includes('public tender project header')) &&
      edgeRes.headerFooterReport.genericPageNumberLinesStrippedCount >= 20 &&
      !edgeRes.headerFooterReport.repeatedMarginLines.some((e) => e.normalizedLine.includes('turnover')),
    `strippedMarginLines=${edgeRes.headerFooterReport.repeatedMarginLines.length}`
  );
  check(
    'Page 4 scanned page (masked by running header) exposed & escalated to GEMINI_VISION / VISUAL_REVIEW_REQUIRED / AUTOMATED_VISUAL_PROCESSING',
    byPg.get(4)?.isScannedOrImageOnly === true &&
      byPg.get(4)?.recommendedMethod === 'GEMINI_VISION' &&
      byPg.get(4)?.ledgerStatus === 'VISUAL_REVIEW_REQUIRED' &&
      byPg.get(4)?.reviewDisposition === 'AUTOMATED_VISUAL_PROCESSING',
    `p4Chars=${byPg.get(4)?.charCount}`
  );
  check(
    'Page 5 KrutiDev Hindi + Unicode en-dash (ANNEXURE – 2) escalated to GEMINI_VISION / VISUAL_REVIEW_REQUIRED',
    byPg.get(5)?.hasLegacyNonUnicodeFont === true &&
      byPg.get(5)?.annexureOrFormSignals.includes('annexure_appendix') &&
      byPg.get(5)?.recommendedMethod === 'GEMINI_VISION' &&
      byPg.get(5)?.ledgerStatus === 'VISUAL_REVIEW_REQUIRED',
    `p5Legacy=${byPg.get(5)?.hasLegacyNonUnicodeFont}`
  );
  check(
    'Pages 6-7 multi-page table linked & retained in Gemini extraction plan',
    edgeRes.multiPageTableSpans.some((s) => s.startPage === 6 && s.endPage >= 7 && s.hasEligibilityRelevance) &&
      edgeRes.extractionPlan.batches.some((b) => b.pageNumbers.includes(6) && b.pageNumbers.includes(7))
  );
  check(
    'Page 10 rich text with decorative logo image is NOT falsely flagged as scanned or drawing',
    byPg.get(10)?.embeddedImageCount === 1 &&
      byPg.get(10)?.isScannedOrImageOnly === false &&
      byPg.get(10)?.hasDrawingOrDiagramSignals === false &&
      byPg.get(10)?.ledgerStatus === 'LOW_RELEVANCE_REVIEWED',
    `p10Status=${byPg.get(10)?.ledgerStatus}`
  );
  check(
    'Page 11 GA drawing title block + embedded image IS flagged as drawing & routed to GEMINI_VISION',
    byPg.get(11)?.hasDrawingOrDiagramSignals === true &&
      byPg.get(11)?.recommendedMethod === 'GEMINI_VISION' &&
      byPg.get(11)?.ledgerStatus === 'VISUAL_REVIEW_REQUIRED'
  );
  check(
    'Page 12 Corrigendum promotes referenced Page 21 into CONTEXT_REQUIRED and prioritizes P1 batch',
    byPg.get(12)?.corrigendumSignals.length! > 0 &&
      byPg.get(21)?.ledgerStatus === 'CONTEXT_REQUIRED' &&
      edgeRes.extractionPlan.batches[0]?.priority === 'P1_CORRIGENDUM_AND_CRITICAL'
  );
  check(
    'Page 13 corrupted stream fails safely into UNREADABLE + HUMAN_REVIEW_REQUIRED without crashing analysis',
    byPg.get(13)?.ledgerStatus === 'UNREADABLE' &&
      byPg.get(13)?.reviewDisposition === 'HUMAN_REVIEW_REQUIRED' &&
      Boolean(byPg.get(13)?.extractionError?.includes('Corrupted stream')) &&
      edgeRes.accounting.pagesAwaitingHumanReview >= 1 &&
      edgeRes.completenessAssertions.every((a) => a.pass),
    `p13Err=${byPg.get(13)?.extractionError}`
  );

  // 3. Legacy KrutiDev detector unit check
  check(
    'detectLegacyNonUnicodeFontEncoding distinguishes KrutiDev text from clean English clauses',
    detectLegacyNonUnicodeFontEncoding("izi=& ^^l^^ 'kiFk&i= vf/kdkjh fu;e fufonk") === true &&
      detectLegacyNonUnicodeFontEncoding(
        'The bidder shall have minimum average annual turnover of Rs. 25 Crore during last three financial years.'
      ) === false
  );

  // 4. Real 684-Page Final06.pdf Production Verification
  console.log('\n3. Real 684-Page Final06.pdf Production Analyser Run');
  if (!fs.existsSync(FINAL06_PATH)) {
    console.log(`  [SKIP] Local ${FINAL06_PATH} not found on disk.`);
  } else {
    const final06Buf = fs.readFileSync(FINAL06_PATH);
    const heapBeforeMb = Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(1));
    const final06Res = await analysePdfIntelligence(final06Buf);
    const heapAfterMb = Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(1));
    const fMap = new Map(final06Res.ledger.map((r) => [r.pageNumber, r]));

    const batchPageSet = new Set(final06Res.extractionPlan.batches.flatMap((b) => b.pageNumbers));
    const scannedCount = final06Res.ledger.filter((r) => r.isScannedOrImageOnly).length;
    const corrigendaCount = final06Res.ledger.filter((r) => r.corrigendumSignals.length > 0).length;
    const relevantSpans = final06Res.multiPageTableSpans.filter((s) => s.hasEligibilityRelevance);
    const retainedRelevantSpans = relevantSpans.filter((s) => s.pages.every((p) => batchPageSet.has(p))).length;

    check(
      'Final06.pdf SHA-256 matches job_3d4647a4716c and 684/684 ledger records produced with 0 OOM',
      `job_${final06Res.documentSha256.slice(0, 12)}` === 'job_3d4647a4716c' &&
        final06Res.totalPages === 684 &&
        final06Res.ledger.length === 684 &&
        final06Res.completenessAssertions.every((a) => a.pass),
      `rss=${heapBeforeMb}MB->${heapAfterMb}MB, totalMs=${final06Res.timingsMs.totalMs}ms`
    );
    check(
      'Final06.pdf retains >= 28 corrigenda, >= 92 scanned pages escalated, all relevant multi-page table spans, and escalates Page 115 KrutiDev annexure',
      corrigendaCount >= 28 &&
        scannedCount >= 92 &&
        relevantSpans.length >= 32 &&
        retainedRelevantSpans === relevantSpans.length &&
        fMap.get(115)?.hasLegacyNonUnicodeFont === true &&
        fMap.get(115)?.recommendedMethod === 'GEMINI_VISION' &&
        fMap.get(115)?.ledgerStatus === 'VISUAL_REVIEW_REQUIRED',
      `corrigenda=${corrigendaCount}, scanned=${scannedCount}, spans=${retainedRelevantSpans}/${relevantSpans.length}, p115=${fMap.get(115)?.ledgerStatus}`
    );

    console.log('\n  [FINAL06 PRODUCTION METRICS]');
    console.log(
      JSON.stringify(
        {
          timingsMs: final06Res.timingsMs,
          headerFooterRepeatedCount: final06Res.headerFooterReport.repeatedMarginLines.length,
          genericFootersStripped: final06Res.headerFooterReport.genericPageNumberLinesStrippedCount,
          accounting: final06Res.accounting,
          ledgerStatusCounts: {
            RELEVANT_FOR_EXTRACTION: final06Res.ledger.filter((r) => r.ledgerStatus === 'RELEVANT_FOR_EXTRACTION').length,
            CONTEXT_REQUIRED: final06Res.ledger.filter((r) => r.ledgerStatus === 'CONTEXT_REQUIRED').length,
            VISUAL_REVIEW_REQUIRED: final06Res.ledger.filter((r) => r.ledgerStatus === 'VISUAL_REVIEW_REQUIRED').length,
            LOW_RELEVANCE_REVIEWED: final06Res.ledger.filter((r) => r.ledgerStatus === 'LOW_RELEVANCE_REVIEWED').length,
            UNREADABLE: final06Res.ledger.filter((r) => r.ledgerStatus === 'UNREADABLE').length,
            PENDING: final06Res.ledger.filter((r) => r.ledgerStatus === 'PENDING').length,
          },
          planSummary: {
            totalBatches: final06Res.extractionPlan.batches.length,
            visionBatches: final06Res.extractionPlan.batches.filter((b) => b.mode === 'VISION_MULTIMODAL').length,
            textBatches: final06Res.extractionPlan.batches.filter((b) => b.mode === 'TEXT_ONLY_SEMANTIC').length,
            legacyNonUnicodePages: final06Res.ledger.filter((r) => r.hasLegacyNonUnicodeFont).map((r) => r.pageNumber),
          },
        },
        null,
        2
      )
    );
  }

  console.log(`\n=== PHASE D4.4.45 SUMMARY: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('[FATAL]', err);
  process.exit(1);
});
