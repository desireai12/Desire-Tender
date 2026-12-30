/**
 * Real `.xlsx` Workbook Exporter using ExcelJS.
 *
 * Generates a two-sheet Excel workbook directly from `EligibilityExcelViewModel`
 * (the exact same single source of truth rendered by the spreadsheet web UI):
 *   Sheet 1: `Eligibility Result` (Sections 1-10, 11-column criteria tables,
 *            real numeric cells, and live Excel formulas `=F{r}-E{r}` for Margin)
 *   Sheet 2: `Company Data Used` (Verified financials with `=IF(B{r}="","",B{r}*C{r})`
 *            formula, project register, and cited evidence records)
 *
 * Server-side Node.js only (`exceljs` is listed in `serverComponentsExternalPackages`).
 */

import ExcelJS from 'exceljs';
import {
  buildEligibilityExcelViewModel,
  EXCEL_CRITERIA_COLUMNS,
  type EligibilityExcelViewModel,
  type ExcelCriterionStatus,
} from './eligibilityExcelModel';
import {
  deriveVisionPerspectiveData,
  isVisionPipelineReport,
  resolveJvSelection,
} from './eligibilityUiAdapter';
import { handleDurableJobResultLookup } from './durableHybridOrchestration';
import type { ScopedTenderStorageService } from './tenderStorageIsolation';

// Palette matching reference workbook (`GWSSB_Ankleshwar - Eligibility Result.xlsx`)
const COLOR_NAVY = 'FF1F3864';
const COLOR_SECTION_BG = 'FFD9E1F2';
const COLOR_SUBHEADER_BG = 'FFEDF2F7';
const COLOR_ZEBRA_BG = 'FFF8FAFC';
const COLOR_BORDER = 'FFCBD5E1';
const COLOR_WHITE = 'FFFFFFFF';
const COLOR_TEXT_DARK = 'FF0F172A';
const COLOR_TEXT_MUTED = 'FF475569';

const STATUS_STYLES: Record<
  string,
  { fill: string; font: string }
> = {
  PASS: { fill: 'FFC6EFCE', font: 'FF006100' },
  ELIGIBLE: { fill: 'FFC6EFCE', font: 'FF006100' },
  Y: { fill: 'FFC6EFCE', font: 'FF006100' },
  FAIL: { fill: 'FFFFC7CE', font: 'FF9C0006' },
  'NOT ELIGIBLE': { fill: 'FFFFC7CE', font: 'FF9C0006' },
  N: { fill: 'FFFFC7CE', font: 'FF9C0006' },
  'CANNOT CHECK': { fill: 'FFFFEB9C', font: 'FF9C6500' },
  'CANNOT DETERMINE': { fill: 'FFFFEB9C', font: 'FF9C6500' },
  INCOMPLETE: { fill: 'FFFFEB9C', font: 'FF9C6500' },
  CHECK: { fill: 'FFFFEB9C', font: 'FF9C6500' },
  INFO: { fill: 'FFE2E8F0', font: 'FF334155' },
};

const NUM_FORMAT_DEC2 = '#,##0.00;[RED]-#,##0.00;"-"';
const THIN_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: COLOR_BORDER } },
  left: { style: 'thin', color: { argb: COLOR_BORDER } },
  bottom: { style: 'thin', color: { argb: COLOR_BORDER } },
  right: { style: 'thin', color: { argb: COLOR_BORDER } },
};

function applyStatusStyle(cell: ExcelJS.Cell, statusKey?: string) {
  if (!statusKey) return;
  const st = STATUS_STYLES[statusKey.trim().toUpperCase()];
  if (!st) return;
  cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: st.fill } };
  cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: st.font } };
}

function estimateRowHeight(texts: Array<string | number | null | undefined>, colWidths: number[], minHeight = 20): number {
  let maxLines = 1;
  texts.forEach((val, idx) => {
    if (val === null || val === undefined) return;
    const s = String(val);
    if (!s) return;
    const width = Math.max(colWidths[idx] || 14, 10);
    const charsPerLine = Math.max(Math.floor(width * 0.92), 8);
    const explicitLines = s.split('\n');
    let totalLines = 0;
    for (const line of explicitLines) {
      totalLines += Math.max(1, Math.ceil(line.length / charsPerLine));
    }
    if (totalLines > maxLines) maxLines = totalLines;
  });
  return Math.min(Math.max(minHeight, maxLines * 14.5 + 6), 240);
}

function addSectionBanner(ws: ExcelJS.Worksheet, title: string, totalCols: number): number {
  const row = ws.addRow([title]);
  const r = row.number;
  ws.mergeCells(r, 1, r, totalCols);
  row.height = 24;
  for (let c = 1; c <= totalCols; c++) {
    const cell = row.getCell(c);
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLOR_SECTION_BG } };
    cell.border = THIN_BORDER;
  }
  const titleCell = row.getCell(1);
  titleCell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: COLOR_NAVY } };
  titleCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  return r;
}

function addKeyValueRow(
  ws: ExcelJS.Worksheet,
  label: string,
  value: string,
  totalCols: number,
  highlightStatus?: string
): number {
  const row = ws.addRow([label, '', value]);
  const r = row.number;
  ws.mergeCells(r, 1, r, 2);
  ws.mergeCells(r, 3, r, totalCols);

  const labelCell = row.getCell(1);
  labelCell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: COLOR_TEXT_DARK } };
  labelCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLOR_ZEBRA_BG } };
  labelCell.alignment = { vertical: 'top', horizontal: 'left', wrapText: true };

  const valCell = row.getCell(3);
  valCell.font = { name: 'Calibri', size: 10, color: { argb: COLOR_TEXT_DARK } };
  valCell.alignment = { vertical: 'top', horizontal: 'left', wrapText: true };
  if (highlightStatus) {
    applyStatusStyle(valCell, highlightStatus);
  }

  for (let c = 1; c <= totalCols; c++) {
    row.getCell(c).border = THIN_BORDER;
  }

  row.height = estimateRowHeight([label, value], [34, 140], 20);
  return r;
}

function addTableHeaderRow(ws: ExcelJS.Worksheet, headers: readonly string[]): number {
  const row = ws.addRow([...headers]);
  row.height = 26;
  headers.forEach((_, idx) => {
    const cell = row.getCell(idx + 1);
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLOR_NAVY } };
    cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: COLOR_WHITE } };
    cell.alignment = { vertical: 'middle', horizontal: idx >= 4 && idx <= 8 ? 'center' : 'left', wrapText: true };
    cell.border = THIN_BORDER;
  });
  return row.number;
}

export async function generateEligibilityExcelBuffer(
  viewModel: EligibilityExcelViewModel
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Desire Tender Eligibility Engine';
  wb.created = new Date();
  wb.modified = new Date();

  // ═══════════════════════════════════════════════════════════════════════════
  // SHEET 1: Eligibility Result
  // ═══════════════════════════════════════════════════════════════════════════
  const ws = wb.addWorksheet('Eligibility Result', {
    views: [{ state: 'frozen', ySplit: 4, showGridLines: true }],
    pageSetup: {
      orientation: 'landscape',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
    },
  });

  const COL_WIDTHS = [12, 28, 18, 44, 14, 14, 12, 14, 15, 42, 42];
  ws.columns = COL_WIDTHS.map((width) => ({ width }));
  const TOTAL_COLS = 11;

  // Rows 1-3: Workbook Banner
  const r1 = ws.addRow([viewModel.header.title]);
  ws.mergeCells(1, 1, 1, TOTAL_COLS);
  r1.height = 28;
  r1.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLOR_NAVY } };
  r1.getCell(1).font = { name: 'Calibri', size: 14, bold: true, color: { argb: COLOR_WHITE } };
  r1.getCell(1).alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };

  const r2 = ws.addRow([viewModel.header.subtitle]);
  ws.mergeCells(2, 1, 2, TOTAL_COLS);
  r2.height = 20;
  r2.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLOR_SECTION_BG } };
  r2.getCell(1).font = { name: 'Calibri', size: 10, bold: true, color: { argb: COLOR_NAVY } };
  r2.getCell(1).alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };

  const r3 = ws.addRow([viewModel.header.notice]);
  ws.mergeCells(3, 1, 3, TOTAL_COLS);
  r3.height = 20;
  r3.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLOR_ZEBRA_BG } };
  r3.getCell(1).font = { name: 'Calibri', size: 9, italic: true, color: { argb: COLOR_TEXT_MUTED } };
  r3.getCell(1).alignment = { vertical: 'middle', horizontal: 'left', indent: 1, wrapText: true };

  // Row 4: Frozen spacer / quick status bar
  const r4 = ws.addRow([
    `Verdict: ${viewModel.header.overallVerdict}`,
    '',
    `Corp. Qualification: ${viewModel.header.corporateQualification}`,
    `Proposal Readiness: ${viewModel.header.proposalReadiness}`,
    `PASS: ${viewModel.criteriaCounts.pass}`,
    `FAIL: ${viewModel.criteriaCounts.fail}`,
    `CHECK: ${viewModel.criteriaCounts.cannotCheck}`,
    `INFO: ${viewModel.criteriaCounts.info}`,
    `TOTAL: ${viewModel.criteriaCounts.total}`,
    '',
    '',
  ]);
  ws.mergeCells(4, 1, 4, 2);
  ws.mergeCells(4, 9, 4, 11);
  r4.height = 22;
  for (let c = 1; c <= TOTAL_COLS; c++) {
    const cell = r4.getCell(c);
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLOR_SUBHEADER_BG } };
    cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: COLOR_TEXT_DARK } };
    cell.alignment = { vertical: 'middle', horizontal: c >= 5 && c <= 8 ? 'center' : 'left' };
    cell.border = THIN_BORDER;
  }
  applyStatusStyle(r4.getCell(1), viewModel.header.overallVerdict);

  ws.addRow([]);

  // Section 1: Tender Overview
  addSectionBanner(ws, '1. Tender overview', TOTAL_COLS);
  for (const kv of viewModel.tenderOverview) {
    addKeyValueRow(ws, kv.label, kv.value, TOTAL_COLS, kv.highlightStatus);
  }
  ws.addRow([]);

  // Section 2: Result Summary
  addSectionBanner(ws, '2. Result', TOTAL_COLS);
  for (const kv of viewModel.resultSummary) {
    addKeyValueRow(ws, kv.label, kv.value, TOTAL_COLS, kv.highlightStatus);
  }
  ws.addRow([]);

  // Sections 3-6: Criteria Tables (exact 11-column layout)
  for (const section of viewModel.sections) {
    addSectionBanner(
      ws,
      `${section.title}  —  ${section.counts.total} item(s) (${section.counts.pass} PASS · ${section.counts.fail} FAIL · ${section.counts.cannotCheck} CANNOT CHECK${section.counts.info > 0 ? ` · ${section.counts.info} INFO` : ''})`,
      TOTAL_COLS
    );
    addTableHeaderRow(ws, EXCEL_CRITERIA_COLUMNS);

    if (section.rows.length === 0) {
      const emptyRow = ws.addRow(['No criteria extracted in this category for this tender.']);
      ws.mergeCells(emptyRow.number, 1, emptyRow.number, TOTAL_COLS);
      emptyRow.getCell(1).font = { name: 'Calibri', size: 10, italic: true, color: { argb: COLOR_TEXT_MUTED } };
      emptyRow.getCell(1).alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
      emptyRow.height = 20;
      for (let c = 1; c <= TOTAL_COLS; c++) emptyRow.getCell(c).border = THIN_BORDER;
    } else {
      section.rows.forEach((item, idx) => {
        const row = ws.addRow([
          item.id,
          item.criterion,
          item.clausePage,
          item.tenderRequirement,
          item.requiredValue !== null ? item.requiredValue : '',
          item.companyHasValue !== null ? item.companyHasValue : '',
          item.unit || '',
          '', // Margin populated below as formula or blank
          item.status,
          item.howItWasWorkedOut,
          item.notesAndCaveats,
        ]);

        const r = row.number;
        const isZebra = idx % 2 === 1;

        for (let c = 1; c <= TOTAL_COLS; c++) {
          const cell = row.getCell(c);
          cell.font = { name: 'Calibri', size: 10, color: { argb: COLOR_TEXT_DARK } };
          cell.border = THIN_BORDER;
          if (isZebra) {
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLOR_ZEBRA_BG } };
          }
          cell.alignment = {
            vertical: 'top',
            horizontal: c === 1 || c === 7 || c === 9 ? 'center' : c === 5 || c === 6 || c === 8 ? 'right' : 'left',
            wrapText: true,
          };
        }

        // Bold ID & Criterion title
        row.getCell(1).font = { name: 'Calibri', size: 10, bold: true, color: { argb: COLOR_NAVY } };
        row.getCell(2).font = { name: 'Calibri', size: 10, bold: true, color: { argb: COLOR_TEXT_DARK } };

        // Preserve numeric formatting for Required (E), Company Has (F), Margin (H)
        if (typeof item.requiredValue === 'number') {
          row.getCell(5).numFmt = NUM_FORMAT_DEC2;
        }
        if (typeof item.companyHasValue === 'number') {
          row.getCell(6).numFmt = NUM_FORMAT_DEC2;
        }
        if (item.hasNumericMarginFormula && item.margin !== null) {
          row.getCell(8).value = { formula: `F${r}-E${r}`, result: item.margin };
          row.getCell(8).numFmt = NUM_FORMAT_DEC2;
          row.getCell(8).font = {
            name: 'Calibri',
            size: 10,
            bold: true,
            color: { argb: item.margin >= 0 ? 'FF006100' : 'FF9C0006' },
          };
        }

        // Status cell styling
        applyStatusStyle(row.getCell(9), item.status as ExcelCriterionStatus);

        row.height = estimateRowHeight(
          [
            item.id,
            item.criterion,
            item.clausePage,
            item.tenderRequirement,
            item.requiredValue,
            item.companyHasValue,
            item.unit,
            item.margin,
            item.status,
            item.howItWasWorkedOut,
            item.notesAndCaveats,
          ],
          COL_WIDTHS,
          22
        );
      });
    }

    ws.addRow([]);
  }

  // Section 7: Joint Venture
  addSectionBanner(ws, '7. Joint venture', TOTAL_COLS);
  addKeyValueRow(ws, 'JV policy status', viewModel.jointVenture.policyStatus, TOTAL_COLS);
  addKeyValueRow(ws, 'JV policy summary', viewModel.jointVenture.policySummary, TOTAL_COLS);
  addKeyValueRow(ws, 'Source page', viewModel.jointVenture.sourcePage, TOTAL_COLS);

  if (viewModel.jointVenture.rules.length > 0) {
    const jvHdr = ws.addRow(['JV Rule', '', 'Tender Requirement', '', '', 'Actual / Company Position', '', '', 'Status', '', '']);
    ws.mergeCells(jvHdr.number, 1, jvHdr.number, 2);
    ws.mergeCells(jvHdr.number, 3, jvHdr.number, 5);
    ws.mergeCells(jvHdr.number, 6, jvHdr.number, 8);
    ws.mergeCells(jvHdr.number, 9, jvHdr.number, 11);
    jvHdr.height = 22;
    for (let c = 1; c <= TOTAL_COLS; c++) {
      const cell = jvHdr.getCell(c);
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLOR_NAVY } };
      cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: COLOR_WHITE } };
      cell.border = THIN_BORDER;
      cell.alignment = { vertical: 'middle', horizontal: 'left' };
    }

    for (const rule of viewModel.jointVenture.rules) {
      const rRow = ws.addRow([rule.rule, '', rule.requirement, '', '', rule.actual, '', '', rule.status, '', '']);
      ws.mergeCells(rRow.number, 1, rRow.number, 2);
      ws.mergeCells(rRow.number, 3, rRow.number, 5);
      ws.mergeCells(rRow.number, 6, rRow.number, 8);
      ws.mergeCells(rRow.number, 9, rRow.number, 11);
      for (let c = 1; c <= TOTAL_COLS; c++) {
        rRow.getCell(c).border = THIN_BORDER;
        rRow.getCell(c).font = { name: 'Calibri', size: 10, color: { argb: COLOR_TEXT_DARK } };
        rRow.getCell(c).alignment = { vertical: 'top', horizontal: 'left', wrapText: true };
      }
      applyStatusStyle(rRow.getCell(9), rule.status);
      rRow.height = estimateRowHeight([rule.rule, rule.requirement, rule.actual], [36, 60, 60], 20);
    }
  }

  // Partner Gaps sub-table
  const gapSubBanner = ws.addRow(['Gaps a JV Partner Must Cover (Failed Criteria)']);
  ws.mergeCells(gapSubBanner.number, 1, gapSubBanner.number, TOTAL_COLS);
  gapSubBanner.height = 21;
  gapSubBanner.getCell(1).font = { name: 'Calibri', size: 10, bold: true, color: { argb: COLOR_NAVY } };
  for (let c = 1; c <= TOTAL_COLS; c++) {
    gapSubBanner.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLOR_SUBHEADER_BG } };
    gapSubBanner.getCell(c).border = THIN_BORDER;
  }

  if (viewModel.jointVenture.partnerGaps.length === 0) {
    const noneRow = ws.addRow(['No failed criteria requiring JV partner coverage.']);
    ws.mergeCells(noneRow.number, 1, noneRow.number, TOTAL_COLS);
    noneRow.getCell(1).font = { name: 'Calibri', size: 10, italic: true, color: { argb: COLOR_TEXT_MUTED } };
    for (let c = 1; c <= TOTAL_COLS; c++) noneRow.getCell(c).border = THIN_BORDER;
  } else {
    const gapHdr = ws.addRow(['ID', 'Criterion', 'Clause / Page', 'Required', '', 'Company Has', '', 'Gap / Deficit', '', 'Notes', '']);
    ws.mergeCells(gapHdr.number, 4, gapHdr.number, 5);
    ws.mergeCells(gapHdr.number, 6, gapHdr.number, 7);
    ws.mergeCells(gapHdr.number, 8, gapHdr.number, 9);
    ws.mergeCells(gapHdr.number, 10, gapHdr.number, 11);
    gapHdr.height = 22;
    for (let c = 1; c <= TOTAL_COLS; c++) {
      const cell = gapHdr.getCell(c);
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLOR_NAVY } };
      cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: COLOR_WHITE } };
      cell.border = THIN_BORDER;
    }

    for (const g of viewModel.jointVenture.partnerGaps) {
      const gRow = ws.addRow([g.id, g.criterion, g.clausePage, g.required, '', g.companyHas, '', g.gapSummary, '', g.notes, '']);
      ws.mergeCells(gRow.number, 4, gRow.number, 5);
      ws.mergeCells(gRow.number, 6, gRow.number, 7);
      ws.mergeCells(gRow.number, 8, gRow.number, 9);
      ws.mergeCells(gRow.number, 10, gRow.number, 11);
      for (let c = 1; c <= TOTAL_COLS; c++) {
        gRow.getCell(c).border = THIN_BORDER;
        gRow.getCell(c).font = { name: 'Calibri', size: 10, color: { argb: COLOR_TEXT_DARK } };
        gRow.getCell(c).alignment = { vertical: 'top', horizontal: 'left', wrapText: true };
      }
      gRow.height = estimateRowHeight([g.criterion, g.required, g.gapSummary, g.notes], [28, 30, 30, 60], 20);
    }
  }
  ws.addRow([]);

  // Section 8: Documents Required Checklist
  addSectionBanner(ws, `8. Documents required by the tender (${viewModel.documentsChecklist.length} item(s))`, TOTAL_COLS);
  const docHdr = ws.addRow(['#', 'Document', '', '', 'Clause / Page', '', 'Mandatory', 'Ready? (Y/N)', 'Remarks', '', '']);
  ws.mergeCells(docHdr.number, 2, docHdr.number, 4);
  ws.mergeCells(docHdr.number, 5, docHdr.number, 6);
  ws.mergeCells(docHdr.number, 9, docHdr.number, 11);
  docHdr.height = 22;
  for (let c = 1; c <= TOTAL_COLS; c++) {
    const cell = docHdr.getCell(c);
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLOR_NAVY } };
    cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: COLOR_WHITE } };
    cell.border = THIN_BORDER;
  }

  if (viewModel.documentsChecklist.length === 0) {
    const emptyDoc = ws.addRow(['No explicit submission documents extracted.']);
    ws.mergeCells(emptyDoc.number, 1, emptyDoc.number, TOTAL_COLS);
    emptyDoc.getCell(1).font = { name: 'Calibri', size: 10, italic: true, color: { argb: COLOR_TEXT_MUTED } };
    for (let c = 1; c <= TOTAL_COLS; c++) emptyDoc.getCell(c).border = THIN_BORDER;
  } else {
    for (const d of viewModel.documentsChecklist) {
      const dRow = ws.addRow([d.index, d.document, '', '', d.clausePage, '', d.mandatory, d.ready, d.remarks, '', '']);
      ws.mergeCells(dRow.number, 2, dRow.number, 4);
      ws.mergeCells(dRow.number, 5, dRow.number, 6);
      ws.mergeCells(dRow.number, 9, dRow.number, 11);
      for (let c = 1; c <= TOTAL_COLS; c++) {
        dRow.getCell(c).border = THIN_BORDER;
        dRow.getCell(c).font = { name: 'Calibri', size: 10, color: { argb: COLOR_TEXT_DARK } };
        dRow.getCell(c).alignment = { vertical: 'top', horizontal: c === 1 || c === 8 ? 'center' : 'left', wrapText: true };
      }
      applyStatusStyle(dRow.getCell(8), d.ready);
      dRow.height = estimateRowHeight([d.document, d.remarks], [70, 80], 20);
    }
  }
  ws.addRow([]);

  // Section 9: Unclear Clauses & Audit
  addSectionBanner(ws, `9. Unclear clauses & audit (${viewModel.unclearAndAudit.length} note(s))`, TOTAL_COLS);
  for (const note of viewModel.unclearAndAudit) {
    const aRow = ws.addRow([note.tag, '', note.detail]);
    ws.mergeCells(aRow.number, 1, aRow.number, 2);
    ws.mergeCells(aRow.number, 3, aRow.number, TOTAL_COLS);
    for (let c = 1; c <= TOTAL_COLS; c++) {
      aRow.getCell(c).border = THIN_BORDER;
      aRow.getCell(c).font = { name: 'Calibri', size: 10, color: { argb: COLOR_TEXT_DARK } };
      aRow.getCell(c).alignment = { vertical: 'top', horizontal: c === 1 ? 'center' : 'left', wrapText: true };
    }
    applyStatusStyle(aRow.getCell(1), note.tag === 'CONFLICT' ? 'FAIL' : note.tag === 'COMPLETENESS' ? 'CANNOT CHECK' : 'INFO');
    aRow.height = estimateRowHeight([note.detail], [140], 20);
  }
  ws.addRow([]);

  // Section 10: Run Information
  addSectionBanner(ws, '10. Run information', TOTAL_COLS);
  for (const kv of viewModel.runInformation) {
    addKeyValueRow(ws, kv.label, kv.value, TOTAL_COLS);
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // SHEET 2: Company Data Used
  // ═══════════════════════════════════════════════════════════════════════════
  const ws2 = wb.addWorksheet('Company Data Used', {
    views: [{ state: 'frozen', ySplit: 3, showGridLines: true }],
    pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });

  const WS2_COLS = 11;
  const WS2_WIDTHS = [16, 36, 26, 22, 16, 16, 16, 16, 16, 24, 40];
  ws2.columns = WS2_WIDTHS.map((width) => ({ width }));

  const companySections =
    Array.isArray(viewModel.companyDataUsed.companies) && viewModel.companyDataUsed.companies.length > 0
      ? viewModel.companyDataUsed.companies
      : [
          {
            companyId: 'primary',
            companyName: viewModel.companyDataUsed.companyName,
            roleLabel: 'Evaluated Entity',
            cin: viewModel.companyDataUsed.cin,
            pan: viewModel.companyDataUsed.pan,
            gst: viewModel.companyDataUsed.gst,
            profileAvailable: true,
            financialYears: viewModel.companyDataUsed.financialYears,
            financialHighlights: viewModel.companyDataUsed.financialHighlights,
            projects: viewModel.companyDataUsed.projects,
            registrations: [],
          },
        ];

  const isMultiCompany = companySections.length > 1;
  const s2r1 = ws2.addRow([`Company Data Used — ${viewModel.companyDataUsed.companyName}`]);
  ws2.mergeCells(1, 1, 1, WS2_COLS);
  s2r1.height = 26;
  s2r1.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLOR_NAVY } };
  s2r1.getCell(1).font = { name: 'Calibri', size: 13, bold: true, color: { argb: COLOR_WHITE } };
  s2r1.getCell(1).alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };

  const s2r2 = ws2.addRow([
    isMultiCompany
      ? companySections.map((cs) => `${cs.roleLabel}: ${cs.companyName} (CIN: ${cs.cin})`).join('  |  ')
      : `CIN: ${companySections[0].cin} · PAN: ${companySections[0].pan} · GST: ${companySections[0].gst}`,
  ]);
  ws2.mergeCells(2, 1, 2, WS2_COLS);
  s2r2.height = 20;
  s2r2.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLOR_SECTION_BG } };
  s2r2.getCell(1).font = { name: 'Calibri', size: 10, bold: true, color: { argb: COLOR_NAVY } };
  s2r2.getCell(1).alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };

  ws2.addRow([]);

  for (let compIdx = 0; compIdx < companySections.length; compIdx++) {
    const cs = companySections[compIdx];
    const sectionPrefix = isMultiCompany ? `Company ${compIdx + 1} (${cs.roleLabel}) — ${cs.companyName}` : cs.companyName;

    if (isMultiCompany) {
      const compHdr = ws2.addRow([
        `${sectionPrefix}  |  CIN: ${cs.cin} · PAN: ${cs.pan} · GST: ${cs.gst}`,
      ]);
      ws2.mergeCells(compHdr.number, 1, compHdr.number, WS2_COLS);
      compHdr.height = 23;
      compHdr.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLOR_NAVY } };
      compHdr.getCell(1).font = { name: 'Calibri', size: 11, bold: true, color: { argb: COLOR_WHITE } };
      compHdr.getCell(1).alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
    }

    if (!cs.profileAvailable && cs.availabilityNotice) {
      const noticeRow = ws2.addRow([cs.availabilityNotice]);
      ws2.mergeCells(noticeRow.number, 1, noticeRow.number, WS2_COLS);
      noticeRow.getCell(1).font = { name: 'Calibri', size: 10, italic: true, color: { argb: COLOR_TEXT_MUTED } };
      for (let c = 1; c <= WS2_COLS; c++) noticeRow.getCell(c).border = THIN_BORDER;
      noticeRow.height = 24;
    }

    // Table 1: Year-wise Financials
    addSectionBanner(
      ws2,
      isMultiCompany
        ? `${compIdx + 1}.1 Audited Year-Wise Financials — ${cs.companyName} (Rs Cr)`
        : '1. Audited Year-Wise Financials (Rs Cr)',
      WS2_COLS
    );
    addTableHeaderRow(ws2, [
      'Financial Year',
      'Turnover (Rs Cr)',
      'Escalation Factor',
      'Escalated Turnover (Rs Cr)',
      'Net Worth (Rs Cr)',
      'Source / Verification Status',
    ]);
    const finHdrRowNum = ws2.lastRow!.number;
    ws2.mergeCells(finHdrRowNum, 6, finHdrRowNum, WS2_COLS);

    if (cs.financialYears.length === 0) {
      const emptyFin = ws2.addRow([`No verified year-wise financial records available for ${cs.companyName}.`]);
      ws2.mergeCells(emptyFin.number, 1, emptyFin.number, WS2_COLS);
      emptyFin.getCell(1).font = { name: 'Calibri', size: 10, italic: true, color: { argb: COLOR_TEXT_MUTED } };
      for (let c = 1; c <= WS2_COLS; c++) emptyFin.getCell(c).border = THIN_BORDER;
    } else {
      for (const fy of cs.financialYears) {
        const row = ws2.addRow([
          fy.financialYear,
          fy.turnoverCr !== null ? fy.turnoverCr : '',
          fy.escalationFactor,
          '', // formula below
          fy.netWorthCr !== null ? fy.netWorthCr : '',
          fy.source,
        ]);
        const r = row.number;
        ws2.mergeCells(r, 6, r, WS2_COLS);
        for (let c = 1; c <= WS2_COLS; c++) {
          row.getCell(c).border = THIN_BORDER;
          row.getCell(c).font = { name: 'Calibri', size: 10, color: { argb: COLOR_TEXT_DARK } };
          row.getCell(c).alignment = { vertical: 'middle', horizontal: c >= 2 && c <= 5 ? 'right' : 'left', wrapText: true };
        }
        row.getCell(2).numFmt = NUM_FORMAT_DEC2;
        row.getCell(3).numFmt = '0.00"x"';
        row.getCell(4).value = {
          formula: `IF(B${r}="","",B${r}*C${r})`,
          result: fy.escalatedTurnoverCr ?? '',
        };
        row.getCell(4).numFmt = NUM_FORMAT_DEC2;
        row.getCell(5).numFmt = NUM_FORMAT_DEC2;
        row.height = 20;
      }
    }

    for (const hl of cs.financialHighlights) {
      addKeyValueRow(ws2, hl.label, hl.value, WS2_COLS);
    }

    if (Array.isArray(cs.registrations) && cs.registrations.length > 0) {
      for (const reg of cs.registrations) {
        addKeyValueRow(ws2, `Registration — ${reg.label}`, reg.value, WS2_COLS);
      }
    }
    ws2.addRow([]);

    // Table 2: Verified Work Certificates / Project Register
    addSectionBanner(
      ws2,
      isMultiCompany
        ? `${compIdx + 1}.2 Verified Work Certificates & Project Register — ${cs.companyName} (${cs.projects.length} project(s))`
        : `2. Verified Work Certificates & Project Register (${cs.projects.length} project(s))`,
      WS2_COLS
    );
    addTableHeaderRow(ws2, [
      'Project ID',
      'Project Name',
      'Client',
      'Role / Share',
      'Contract Value (Rs Cr)',
      'Entity Value (Rs Cr)',
      'Execution (Rs Cr)',
      'O&M (Rs Cr)',
      'Completed',
      'Category',
      'Certificate & Source File',
    ]);

    if (cs.projects.length === 0) {
      const emptyProj = ws2.addRow([`No verified project certificates available for ${cs.companyName}.`]);
      ws2.mergeCells(emptyProj.number, 1, emptyProj.number, WS2_COLS);
      emptyProj.getCell(1).font = { name: 'Calibri', size: 10, italic: true, color: { argb: COLOR_TEXT_MUTED } };
      for (let c = 1; c <= WS2_COLS; c++) emptyProj.getCell(c).border = THIN_BORDER;
    } else {
      for (const p of cs.projects) {
        const row = ws2.addRow([
          p.projectId,
          p.projectName,
          p.client,
          p.roleAndShare,
          p.contractValueCr !== null ? p.contractValueCr : '',
          p.desireValueCr !== null ? p.desireValueCr : '',
          p.executionValueCr !== null ? p.executionValueCr : '',
          p.omValueCr !== null ? p.omValueCr : '',
          p.completionDate,
          p.category,
          p.certificateAndSource,
        ]);
        for (let c = 1; c <= WS2_COLS; c++) {
          row.getCell(c).border = THIN_BORDER;
          row.getCell(c).font = { name: 'Calibri', size: 10, color: { argb: COLOR_TEXT_DARK } };
          row.getCell(c).alignment = { vertical: 'top', horizontal: c >= 5 && c <= 8 ? 'right' : 'left', wrapText: true };
        }
        [5, 6, 7, 8].forEach((colIdx) => {
          row.getCell(colIdx).numFmt = NUM_FORMAT_DEC2;
        });
        row.height = estimateRowHeight([p.projectName, p.client, p.certificateAndSource], [36, 26, 40], 22);
      }
    }
    ws2.addRow([]);
  }

  // Table 3: Evidence Records Cited in This Assessment
  addSectionBanner(
    ws2,
    `3. Company Evidence Records Cited in This Assessment (${viewModel.companyDataUsed.citedEvidence.length} record(s))`,
    WS2_COLS
  );
  if (viewModel.companyDataUsed.citedEvidence.length === 0) {
    const emptyEv = ws2.addRow(['No individual company_evidence_refs attached to criteria in this report.']);
    ws2.mergeCells(emptyEv.number, 1, emptyEv.number, WS2_COLS);
    emptyEv.getCell(1).font = { name: 'Calibri', size: 10, italic: true, color: { argb: COLOR_TEXT_MUTED } };
    for (let c = 1; c <= WS2_COLS; c++) emptyEv.getCell(c).border = THIN_BORDER;
  } else {
    const evHdr = ws2.addRow([
      'Record ID',
      'Label',
      'Source Document',
      '',
      'Page / Ref',
      'Value Used',
      '',
      'Status',
      'Valid Upto',
      '',
      '',
    ]);
    ws2.mergeCells(evHdr.number, 3, evHdr.number, 4);
    ws2.mergeCells(evHdr.number, 6, evHdr.number, 7);
    ws2.mergeCells(evHdr.number, 9, evHdr.number, 11);
    evHdr.height = 22;
    for (let c = 1; c <= WS2_COLS; c++) {
      const cell = evHdr.getCell(c);
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLOR_NAVY } };
      cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: COLOR_WHITE } };
      cell.border = THIN_BORDER;
    }

    for (const ev of viewModel.companyDataUsed.citedEvidence) {
      const evRow = ws2.addRow([
        ev.recordId,
        ev.label,
        ev.sourceDocument,
        '',
        ev.sourcePageOrRef,
        ev.valueUsed,
        '',
        ev.verificationStatus,
        ev.validUpto,
        '',
        '',
      ]);
      ws2.mergeCells(evRow.number, 3, evRow.number, 4);
      ws2.mergeCells(evRow.number, 6, evRow.number, 7);
      ws2.mergeCells(evRow.number, 9, evRow.number, 11);
      for (let c = 1; c <= WS2_COLS; c++) {
        evRow.getCell(c).border = THIN_BORDER;
        evRow.getCell(c).font = { name: 'Calibri', size: 10, color: { argb: COLOR_TEXT_DARK } };
        evRow.getCell(c).alignment = { vertical: 'top', horizontal: 'left', wrapText: true };
      }
      evRow.height = estimateRowHeight([ev.label, ev.sourceDocument, ev.valueUsed], [36, 48, 32], 20);
    }
  }

  const arrayBuffer = await wb.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}

/**
 * Unwraps a persisted durable job result payload into the normalized report object
 * expected by `deriveVisionPerspectiveData` and `buildEligibilityExcelViewModel`,
 * mirroring `EligibilityChecker.applyCompletedReport()`.
 */
export function unwrapPersistedAssessmentReport(rawResult: any): Record<string, any> | null {
  if (!rawResult || typeof rawResult !== 'object') return null;
  const inner = rawResult.evaluation_report || rawResult.report;
  if (inner && typeof inner === 'object') {
    const rep: Record<string, any> = { ...inner };
    if (rawResult.pipeline && !rep.pipeline) rep.pipeline = rawResult.pipeline;
    if (rawResult.top_card && !rep.top_card) rep.top_card = rawResult.top_card;
    if (rawResult.sections && !rep.sections) rep.sections = rawResult.sections;
    if (rawResult.rendered_text && !rep.rendered_text) rep.rendered_text = rawResult.rendered_text;
    if (rawResult.verdict && !rep.verdict) rep.verdict = rawResult.verdict;
    return rep;
  }
  return rawResult as Record<string, any>;
}

export interface EligibilityExcelExportRequestParams {
  userId: string;
  body: Record<string, any> | null | undefined;
  storage: ScopedTenderStorageService | null;
}

export type EligibilityExcelExportResult =
  | {
      ok: true;
      httpStatus: 200;
      buffer: Buffer;
      filename: string;
      viewModel: EligibilityExcelViewModel;
      sourceMode: 'storage_job_id' | 'direct_payload';
    }
  | {
      ok: false;
      httpStatus: 400 | 401 | 403 | 404 | 409 | 500;
      errorType: string;
      message: string;
    };

/**
 * Authoritative server-side Excel export handler.
 *
 * Supports lightweight ID-based requests (`{ job_id, active_analysis_option, selected_jv_partner_id }`, ~200 bytes)
 * that load the full persisted assessment from employee-scoped Storage (eliminating HTTP 413 on large tenders
 * such as 684-page / 453-criterion assessments), while preserving backward compatibility for small direct-payload
 * exports without a persisted durable job_id.
 */
export async function handleEligibilityExcelExportRequest(
  params: EligibilityExcelExportRequestParams
): Promise<EligibilityExcelExportResult> {
  const cleanUserId = String(params.userId || '').trim();
  if (!cleanUserId) {
    return {
      ok: false,
      httpStatus: 401,
      errorType: 'AUTH_SESSION_INVALID',
      message: 'Authenticated session is missing employee identity.',
    };
  }

  const body = params.body || {};
  const cleanJobId = String(body.job_id || '').trim();
  let reportPayload: Record<string, any> | null = null;
  let perspectivePayload: any = null;
  let sourceMode: 'storage_job_id' | 'direct_payload' = 'direct_payload';

  // Authoritative lookup precedence: when `job_id` is supplied, ALWAYS load the persisted
  // assessment from employee-scoped private Storage and NEVER allow client-supplied `body.report`
  // or `body.perspective` to override it.
  if (cleanJobId) {
    if (!params.storage) {
      return {
        ok: false,
        httpStatus: 500,
        errorType: 'STORAGE_NOT_CONFIGURED',
        message: 'Private tender storage is not configured on this server for job-based Excel export.',
      };
    }

    const resultRes = await handleDurableJobResultLookup({
      storage: params.storage,
      userId: cleanUserId,
      jobId: cleanJobId,
    });

    if (resultRes.httpStatus !== 200) {
      const errBody = (resultRes.body || {}) as Record<string, any>;
      const status = (
        resultRes.httpStatus === 400 ||
        resultRes.httpStatus === 401 ||
        resultRes.httpStatus === 403 ||
        resultRes.httpStatus === 404 ||
        resultRes.httpStatus === 409
          ? resultRes.httpStatus
          : 500
      ) as 400 | 401 | 403 | 404 | 409 | 500;
      return {
        ok: false,
        httpStatus: status,
        errorType: String(errBody.error_type || 'JOB_RESULT_LOOKUP_FAILED'),
        message: String(errBody.message || `Unable to load persisted assessment result for job ${cleanJobId}.`),
      };
    }

    const rawLookupPayload = (resultRes.body as any)?.result ?? (resultRes.body as any)?.report ?? null;
    reportPayload = unwrapPersistedAssessmentReport(rawLookupPayload);
    perspectivePayload = null;
    sourceMode = 'storage_job_id';
  } else {
    reportPayload = body.report && typeof body.report === 'object' ? body.report : null;
    perspectivePayload = body.perspective && typeof body.perspective === 'object' ? body.perspective : null;
    sourceMode = 'direct_payload';
  }

  if (!reportPayload || typeof reportPayload !== 'object') {
    return {
      ok: false,
      httpStatus: 400,
      errorType: 'INVALID_PAYLOAD',
      message: 'Structured eligibility report payload or valid job_id is required for Excel export.',
    };
  }

  // Derive the exact requested perspective server-side strictly from persisted assessment data.
  // Never trust client-supplied `selected_jv_partner_summary` or unvalidated partner IDs.
  if (!perspectivePayload && isVisionPipelineReport(reportPayload)) {
    const rawOption = String(body.active_analysis_option || 'desire').trim().toLowerCase();
    const activeOption: 'desire' | 'jv' | 'combined' =
      rawOption === 'jv' || rawOption === 'combined' ? rawOption : 'desire';

    const profilePartnerId = String(
      reportPayload?.company_profiles?.partner?.companyId || ''
    ).trim();
    const jvEvalPartnerId = String(
      reportPayload?.jv_evaluation?.partnerId || ''
    ).trim();
    const requestedPartnerId = String(body.selected_jv_partner_id || '').trim();
    const needsPartnerValidation =
      activeOption === 'jv' || activeOption === 'combined' || Boolean(requestedPartnerId);

    // Reject conflicting persisted JV partner IDs rather than silently choosing one
    if (
      needsPartnerValidation &&
      profilePartnerId &&
      jvEvalPartnerId &&
      profilePartnerId !== jvEvalPartnerId
    ) {
      return {
        ok: false,
        httpStatus: 409,
        errorType: 'JV_PARTNER_DATA_CONFLICT',
        message:
          'Persisted assessment contains conflicting JV partner identifiers between company_profiles and jv_evaluation.',
      };
    }

    const persistedPartnerId = profilePartnerId || jvEvalPartnerId;
    const persistedPartnerName = profilePartnerId
      ? String(reportPayload?.company_profiles?.partner?.companyName || profilePartnerId).trim()
      : String(reportPayload?.jv_evaluation?.partnerName || jvEvalPartnerId).trim();

    if (requestedPartnerId) {
      if (!persistedPartnerId) {
        return {
          ok: false,
          httpStatus: 403,
          errorType: 'JV_PARTNER_NOT_AUTHORIZED',
          message: 'Requested JV partner is not authorized for this standalone assessment.',
        };
      }
      if (requestedPartnerId !== persistedPartnerId) {
        return {
          ok: false,
          httpStatus: 403,
          errorType: 'JV_PARTNER_MISMATCH',
          message: 'Requested JV partner does not match the authorized partner persisted in this assessment.',
        };
      }
    }

    if ((activeOption === 'jv' || activeOption === 'combined') && !persistedPartnerId) {
      return {
        ok: false,
        httpStatus: 400,
        errorType: 'JV_PARTNER_NOT_AVAILABLE',
        message: `Cannot export "${activeOption}" perspective because this assessment does not contain an authorized JV partner.`,
      };
    }

    const partnerCompanies: Array<{
      id: string;
      name: string;
      type?: string;
      average_turnover?: number;
      net_worth?: number;
    }> = persistedPartnerId
      ? [
          {
            id: persistedPartnerId,
            name: persistedPartnerName,
            type: 'JV Partner',
          },
        ]
      : [];

    const effectivePartnerId =
      activeOption === 'desire' && !requestedPartnerId ? '' : persistedPartnerId;
    const jvResolution = resolveJvSelection(effectivePartnerId, partnerCompanies, reportPayload);
    perspectivePayload = deriveVisionPerspectiveData(reportPayload, jvResolution, activeOption);
  }

  try {
    const viewModel = buildEligibilityExcelViewModel(reportPayload, perspectivePayload);
    const buffer = await generateEligibilityExcelBuffer(viewModel);
    const filename = `${viewModel.filenameSlug}_Eligibility_Result.xlsx`;
    return {
      ok: true,
      httpStatus: 200,
      buffer,
      filename,
      viewModel,
      sourceMode,
    };
  } catch (excelErr: any) {
    return {
      ok: false,
      httpStatus: 500,
      errorType: 'EXCEL_EXPORT_FAILED',
      message: `Failed to generate Excel workbook: ${excelErr?.message || 'Unknown error'}`,
    };
  }
}
