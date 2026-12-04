/**
 * Multi-Page Table Reconstruction & Quality Control Engine
 *
 * Requirements:
 *  1. Preserves original row and column matrices (2D grid with colSpan/rowSpan).
 *  2. Preserves multi-level stacked headers and sub-headers.
 *  3. Preserves structurally empty cells (never drops blank cells that preserve column alignment).
 *  4. Preserves units, normalized INR values, dates, footnotes, and uncertainty flags.
 *  5. Stitches tables continuing across ADJACENT page boundaries and batch overlaps only.
 *  6. Strips repeated headers on continuation pages.
 *  7. Preserves genuine duplicate-value rows; deduplicates only batch-overlap duplicates.
 *  8. Provides detailed `validateTableQuality()` missing-cell, column-shift & unreadable diagnostics.
 */

export type CellUncertaintyFlag =
  | 'NONE'
  | 'UNCLEAR_SCAN'
  | 'AMBIGUOUS_VALUE'
  | 'PARTIAL_CUTOFF'
  | 'ESTIMATED_ALIGNMENT';

export interface TableCell {
  value: string;
  rawValue?: string;
  colIndex?: number;
  colSpan?: number;
  rowSpan?: number;
  isHeader?: boolean;
  isSpanned?: boolean;
  isEmptyStructural?: boolean;
  parentAddress?: string;
  numericValue?: number | null;
  normalizedRupees?: number | null;
  unit?: string | null;
  dateIso?: string | null;
  cellAddress?: string; // e.g. "R2C3"
  exceptionNotes?: string | null;
  uncertaintyFlag?: CellUncertaintyFlag;
  uncertaintyReason?: string | null;
  footnoteRefs?: string[];
  sourcePage?: number;
}

export interface TableRow {
  rowIndex: number;
  cells: TableCell[];
  isHeaderRow?: boolean;
  isSubtotalOrTotalRow?: boolean;
  sourcePage?: number;
  batchIndex?: number;
}

export interface TableHeaderLevel {
  level: number;
  headers: Array<{
    title: string;
    colIndex?: number;
    colSpan?: number;
    rowSpan?: number;
    subHeaders?: string[];
  }>;
}

export interface TableQualityReport {
  reliabilityStatus: 'RELIABLE' | 'NEEDS_REVIEW' | 'UNRELIABLE';
  expectedColumnCount: number;
  totalRows: number;
  dataRowsCount: number;
  expandedGridRows: number;
  inconsistentColumnRows: number[];
  missingOrShiftedCells: Array<{
    rowIndex: number;
    colIndex?: number;
    reason: string;
  }>;
  unreadableCells: Array<{
    rowIndex: number;
    colIndex: number;
    flag: CellUncertaintyFlag;
    value: string;
    reason?: string;
  }>;
  financialTotalChecks?: Array<{
    totalRowIndex: number;
    colIndex: number;
    declaredTotal: number;
    computedSum: number;
    unit: string | null;
    matches: boolean;
    reason: string;
  }>;
  emptyTableOrMissingRows: boolean;
  requiresHumanReview: boolean;
  issues: string[];
}

export interface StructuredTablePayload {
  tableIdentifier: string;
  category: 'FINANCIAL' | 'TECHNICAL' | 'OTHERS' | 'OTHER_ELIGIBILITY' | 'BID_SUBMISSION' | 'CONTRACT_TERMS' | 'GENERAL';
  title?: string;
  startPage: number;
  endPage: number;
  isMultiPage: boolean;
  expectedColumnCount?: number;
  continuesFromPreviousPage?: boolean;
  continuesToNextPage?: boolean;
  repeatedHeaderDetected?: boolean;
  stitchedFromPages?: number[];
  headers: TableHeaderLevel[];
  rows: TableRow[];
  footnotes: string[];
  reconstructionConfidence: number;
  qualityReport?: TableQualityReport;
}

/**
 * Normalizes numerical values, INR rupees, dates, units, and exceptions from raw cell text.
 */
export function parseCellNumericalValue(text: string): {
  numericValue: number | null;
  normalizedRupees?: number | null;
  unit: string | null;
  dateIso?: string | null;
  exceptionNotes?: string | null;
} {
  if (!text || typeof text !== 'string') {
    return { numericValue: null, normalizedRupees: null, unit: null, dateIso: null };
  }

  const cleaned = text.trim();

  // Check for parenthetical exceptions e.g. "(exclusive of GST)", "(audited figures only)"
  let exceptionNotes: string | null = null;
  const exceptionMatch = cleaned.match(/\(([^)]+)\)/);
  if (exceptionMatch) {
    exceptionNotes = exceptionMatch[1].trim();
  }

  // Detect DD/MM/YYYY or DD-MM-YYYY or YYYY-MM-DD dates first so dates aren't misread as quantities
  let dateIso: string | null = null;
  const dmyMatch = cleaned.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if (dmyMatch) {
    const dd = dmyMatch[1].padStart(2, '0');
    const mm = dmyMatch[2].padStart(2, '0');
    const yyyy = dmyMatch[3];
    dateIso = `${yyyy}-${mm}-${dd}`;
    return { numericValue: null, normalizedRupees: null, unit: 'Date', dateIso, exceptionNotes };
  }

  // Handle Indian EPC currency and physical units pattern
  const match = cleaned.match(
    /(?:(?:INR|Rs\.?|₹)\s*)?([0-9]+(?:,[0-9]{2,3})*(?:\.[0-9]+)?)\s*(Cr(?:ore)?s?|Lakh?s?|Lacs?|MLD|km|Mtr|HP|kWp|MW|kV|Nos?|Years?|Months?|Days?|%|\/-\b)?/i
  );

  if (match) {
    const rawNum = match[1].replace(/,/g, '');
    const num = parseFloat(rawNum);
    const unit = match[2] ? match[2].trim() : null;

    if (!isNaN(num)) {
      let normalizedRupees: number | null = null;
      if (unit && /^cr/i.test(unit)) {
        normalizedRupees = Math.round(num * 10_000_000);
      } else if (unit && /^(lakh|lac)/i.test(unit)) {
        normalizedRupees = Math.round(num * 100_000);
      } else if (/^(?:INR|Rs\.?|₹)/i.test(cleaned)) {
        normalizedRupees = Math.round(num);
      }
      return { numericValue: num, normalizedRupees, unit, dateIso: null, exceptionNotes };
    }
  }

  return { numericValue: null, normalizedRupees: null, unit: null, dateIso: null, exceptionNotes };
}

/**
 * Computes flat normalized header titles across all header levels (including subHeaders).
 */
export function flattenHeaderTitles(headers: TableHeaderLevel[]): string[] {
  const flat: string[] = [];
  for (const hLevel of headers || []) {
    for (const h of hLevel.headers || []) {
      const t = String(h.title || '').toLowerCase().trim();
      if (t) flat.push(t);
      if (h.subHeaders) {
        for (const s of h.subHeaders) {
          const st = String(s || '').toLowerCase().trim();
          if (st) flat.push(st);
        }
      }
    }
  }
  return flat;
}

/**
 * Checks if a table row represents a repeated header row on a continuation page.
 */
export function isRepeatedHeaderRow(row: TableRow, previousTable: StructuredTablePayload): boolean {
  if (row.isHeaderRow) {
    return true;
  }

  const flatPrevHeaders = flattenHeaderTitles(previousTable.headers);
  if (flatPrevHeaders.length === 0) return false;

  const rowCellTexts = row.cells.map(c => String(c.value || '').toLowerCase().trim()).filter(t => t.length > 0);
  if (rowCellTexts.length === 0) return false;

  // If >= 70% of row cells match known header titles, it is a repeated header row
  const matchingCells = rowCellTexts.filter(t =>
    flatPrevHeaders.some(h => h === t || h.includes(t) || t.includes(h))
  );

  return matchingCells.length / rowCellTexts.length >= 0.7;
}

/**
 * Expands merged cells (colSpan & rowSpan) into a 2D matrix of coordinates [row][col].
 * Preserves structurally empty cells and ensures subsequent cells are placed at their true
 * matrix coordinates, preventing column shifting.
 */
export function expandTableGrid(table: StructuredTablePayload): TableCell[][] {
  if (!table.rows || table.rows.length === 0) {
    return [];
  }

  const grid: TableCell[][] = [];

  for (let r = 0; r < table.rows.length; r++) {
    if (!grid[r]) {
      grid[r] = [];
    }

    const row = table.rows[r];
    let colCursor = 0;

    for (let c = 0; c < row.cells.length; c++) {
      // Advance past cells already occupied by a rowSpan from an earlier row
      while (grid[r][colCursor] !== undefined) {
        colCursor++;
      }

      const cell = row.cells[c];
      const colSpan = Math.max(cell.colSpan || 1, 1);
      const rowSpan = Math.max(cell.rowSpan || 1, 1);
      const rootAddress = `R${r + 1}C${colCursor + 1}`;
      const valStr = cell.value !== undefined && cell.value !== null ? String(cell.value) : '';
      const isEmptyStructural = Boolean(cell.isEmptyStructural || valStr.trim() === '');

      const primaryCell: TableCell = {
        ...cell,
        value: valStr,
        colIndex: colCursor,
        cellAddress: rootAddress,
        colSpan,
        rowSpan,
        isSpanned: false,
        isEmptyStructural,
        sourcePage: cell.sourcePage ?? row.sourcePage
      };

      for (let rs = 0; rs < rowSpan; rs++) {
        const targetRow = r + rs;
        if (!grid[targetRow]) {
          grid[targetRow] = [];
        }

        for (let cs = 0; cs < colSpan; cs++) {
          const targetCol = colCursor + cs;
          if (rs === 0 && cs === 0) {
            grid[targetRow][targetCol] = primaryCell;
          } else {
            grid[targetRow][targetCol] = {
              value: valStr,
              rawValue: cell.rawValue,
              numericValue: cell.numericValue,
              normalizedRupees: cell.normalizedRupees,
              unit: cell.unit,
              dateIso: cell.dateIso,
              colIndex: targetCol,
              isSpanned: true,
              isEmptyStructural,
              parentAddress: rootAddress,
              cellAddress: `R${targetRow + 1}C${targetCol + 1}`,
              uncertaintyFlag: cell.uncertaintyFlag,
              uncertaintyReason: cell.uncertaintyReason,
              sourcePage: cell.sourcePage ?? row.sourcePage
            };
          }
        }
      }

      colCursor += colSpan;
    }
  }

  return grid;
}

function normalizeTableTitle(title?: string): string {
  return String(title || '')
    .toLowerCase()
    .replace(/\(\s*cont(?:d|inued)?\.?\s*\)/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function computeHeaderSignature(table: StructuredTablePayload): string {
  return flattenHeaderTitles(table.headers).join('|');
}

function getRowEffectiveColWidth(row: TableRow): number {
  return (row.cells || []).reduce((sum, c) => sum + Math.max(c.colSpan || 1, 1), 0);
}

function computeRowTextSignature(row: TableRow): string {
  return (row.cells || [])
    .map(c => `${String(c.value ?? '').trim()}|${c.numericValue ?? ''}|${c.unit ?? ''}`)
    .join('::');
}

/**
 * Stitches two table fragments ONLY when they are page-adjacent (startPage <= endPage + 1)
 * and exhibit matching continuation signals. Strips repeated header rows and deduplicates
 * only batch-overlap duplicate rows on shared overlap pages.
 */
export function stitchTableContinuation(
  previousTable: StructuredTablePayload,
  nextFragment: StructuredTablePayload
): StructuredTablePayload {
  // Enforce strict page adjacency: tables separated by a gap page (e.g. p.14 vs p.17) must NEVER merge
  const isPageAdjacent =
    nextFragment.startPage <= previousTable.endPage + 1 &&
    nextFragment.endPage >= previousTable.startPage;

  if (!isPageAdjacent) {
    return nextFragment;
  }

  const prevNormTitle = normalizeTableTitle(previousTable.title);
  const nextNormTitle = normalizeTableTitle(nextFragment.title);
  const hasExplicitContinuation =
    Boolean(nextFragment.continuesFromPreviousPage) ||
    Boolean(previousTable.continuesToNextPage) ||
    /cont(?:d|inued)?/i.test(nextFragment.title || '');

  const sameTitle = Boolean(prevNormTitle && nextNormTitle && prevNormTitle === nextNormTitle);

  const prevHeaderSig = computeHeaderSignature(previousTable);
  const nextHeaderSig = computeHeaderSignature(nextFragment);
  const sameHeaders = Boolean(prevHeaderSig && nextHeaderSig && prevHeaderSig === nextHeaderSig);

  const prevColWidth =
    previousTable.expectedColumnCount ||
    (previousTable.rows.length > 0 ? getRowEffectiveColWidth(previousTable.rows[0]) : 0);
  const nextColWidth =
    nextFragment.expectedColumnCount ||
    (nextFragment.rows.length > 0 ? getRowEffectiveColWidth(nextFragment.rows[0]) : 0);
  const matchingWidth = prevColWidth > 0 && prevColWidth === nextColWidth;

  const isSameCategory = previousTable.category === nextFragment.category;
  const isContinuation =
    isSameCategory &&
    (hasExplicitContinuation || sameTitle || (sameHeaders && matchingWidth));

  if (!isContinuation) {
    return nextFragment;
  }

  // Strip repeated header rows from continuation fragment
  let repeatedHeaderDetected = Boolean(previousTable.repeatedHeaderDetected);
  const candidateNextRows = nextFragment.rows.filter(row => {
    const repeated = isRepeatedHeaderRow(row, previousTable);
    if (repeated) repeatedHeaderDetected = true;
    return !repeated;
  });

  // Deduplicate ONLY rows coming from an overlapping batch page already covered by previousTable
  const existingOnOverlapPage = new Set<string>();
  if (nextFragment.startPage <= previousTable.endPage) {
    for (const r of previousTable.rows) {
      const pg = r.sourcePage ?? previousTable.endPage;
      if (pg >= nextFragment.startPage && pg <= previousTable.endPage) {
        existingOnOverlapPage.add(`${pg}::${computeRowTextSignature(r)}`);
      }
    }
  }

  const filteredNextRows = candidateNextRows.filter(row => {
    const pg = row.sourcePage ?? nextFragment.startPage;
    if (pg <= previousTable.endPage) {
      const key = `${pg}::${computeRowTextSignature(row)}`;
      if (existingOnOverlapPage.has(key)) {
        return false; // Duplicate emitted by overlapping batch boundary
      }
    }
    return true;
  });

  // Reindex continuation rows cleanly
  const baseIndex = previousTable.rows.length;
  const reindexedNextRows: TableRow[] = filteredNextRows.map((row, idx) => {
    const newRowIndex = baseIndex + idx + 1;
    return {
      ...row,
      rowIndex: newRowIndex,
      cells: row.cells.map((cell, cIdx) => ({
        ...cell,
        cellAddress: `R${newRowIndex}C${cIdx + 1}`
      }))
    };
  });

  const combinedRows = [...previousTable.rows, ...reindexedNextRows];
  const combinedFootnotes = Array.from(
    new Set([...(previousTable.footnotes || []), ...(nextFragment.footnotes || [])])
  );

  const pagesSet = new Set<number>([
    ...(previousTable.stitchedFromPages || rangePages(previousTable.startPage, previousTable.endPage)),
    ...(nextFragment.stitchedFromPages || rangePages(nextFragment.startPage, nextFragment.endPage))
  ]);

  const merged: StructuredTablePayload = {
    ...previousTable,
    endPage: Math.max(previousTable.endPage, nextFragment.endPage),
    isMultiPage:
      Math.max(previousTable.endPage, nextFragment.endPage) >
      Math.min(previousTable.startPage, nextFragment.startPage),
    continuesToNextPage: Boolean(nextFragment.continuesToNextPage),
    repeatedHeaderDetected,
    stitchedFromPages: Array.from(pagesSet).sort((a, b) => a - b),
    rows: combinedRows,
    footnotes: combinedFootnotes,
    reconstructionConfidence: Math.min(
      previousTable.reconstructionConfidence,
      nextFragment.reconstructionConfidence
    )
  };

  merged.qualityReport = validateTableQuality(merged);
  return merged;
}

function rangePages(startPage: number, endPage: number): number[] {
  const out: number[] = [];
  for (let p = startPage; p <= endPage; p++) out.push(p);
  return out;
}

/**
 * Overlap-only row deduplication.
 * NEVER removes genuine duplicate-value rows within the same batch/page
 * (for example, two separate lots or years with identical Rs. 50.00 Cr amounts).
 * Deduplicates ONLY when an overlapping batch (`batchIndex` differs on an overlap page)
 * re-emits the exact same `(sourcePage, rowSignature)` pair.
 */
export function deduplicateTableRows(rows: TableRow[], overlapPages?: number[]): TableRow[] {
  const overlapSet = overlapPages && overlapPages.length > 0 ? new Set(overlapPages) : null;
  const seenOverlapSignatures = new Map<string, number>(); // key -> first batchIndex
  const result: TableRow[] = [];

  for (const row of rows) {
    const pg = row.sourcePage;
    const bIdx = row.batchIndex;

    // Only consider overlap deduplication when batch attribution and page indicate a cross-batch overlap
    const canBeOverlapDup =
      pg !== undefined &&
      bIdx !== undefined &&
      (overlapSet ? overlapSet.has(pg) : true);

    if (canBeOverlapDup) {
      const sigKey = `${pg}::${computeRowTextSignature(row)}`;
      const firstBatch = seenOverlapSignatures.get(sigKey);
      if (firstBatch !== undefined && firstBatch !== bIdx) {
        continue; // Cross-batch overlap duplicate — drop safely
      }
      if (firstBatch === undefined) {
        seenOverlapSignatures.set(sigKey, bIdx);
      }
    }

    result.push(row);
  }

  return result;
}

/**
 * Estimates expected column count from explicit metadata, header levels, or modal row width.
 */
export function inferExpectedColumnCount(table: StructuredTablePayload): number {
  if (table.expectedColumnCount && table.expectedColumnCount > 0) {
    return table.expectedColumnCount;
  }

  let headerWidth = 0;
  for (const hLevel of table.headers || []) {
    const levelWidth = (hLevel.headers || []).reduce((acc, h) => {
      if (h.subHeaders && h.subHeaders.length > 0) {
        return acc + Math.max(h.colSpan || 1, h.subHeaders.length);
      }
      return acc + Math.max(h.colSpan || 1, 1);
    }, 0);
    if (levelWidth > headerWidth) headerWidth = levelWidth;
  }

  const widthCounts = new Map<number, number>();
  const grid = expandTableGrid(table);
  for (const row of grid) {
    widthCounts.set(row.length, (widthCounts.get(row.length) || 0) + 1);
  }

  let modalWidth = 0;
  let bestCount = -1;
  for (const [w, cnt] of widthCounts.entries()) {
    if (cnt > bestCount || (cnt === bestCount && w > modalWidth)) {
      bestCount = cnt;
      modalWidth = w;
    }
  }

  return Math.max(headerWidth, modalWidth);
}

/**
 * Produces comprehensive table quality diagnostics:
 *  - inconsistentColumnRows (expanded column width mismatches -> column shifts)
 *  - missingOrShiftedCells (dropped blank structural cells, trailing numeric shifts)
 *  - unreadableCells (uncertainty flags or illegible text markers)
 *  - emptyTableOrMissingRows
 */
export function validateTableQuality(table: StructuredTablePayload): TableQualityReport {
  const issues: string[] = [];
  const totalRows = (table.rows || []).length;
  const dataRows = (table.rows || []).filter(r => !r.isHeaderRow);
  const dataRowsCount = dataRows.length;

  if (!table.rows || table.rows.length === 0 || dataRowsCount === 0) {
    issues.push(
      totalRows === 0
        ? 'Table has 0 extracted rows (empty or truncated table).'
        : 'Table contains only header rows and 0 data rows.'
    );
    return {
      reliabilityStatus: 'UNRELIABLE',
      expectedColumnCount: inferExpectedColumnCount(table),
      totalRows,
      dataRowsCount,
      expandedGridRows: 0,
      inconsistentColumnRows: [],
      missingOrShiftedCells: [],
      unreadableCells: [],
      emptyTableOrMissingRows: true,
      requiresHumanReview: true,
      issues
    };
  }

  const grid = expandTableGrid(table);
  const expectedColumnCount = inferExpectedColumnCount(table);

  const inconsistentColumnRows: number[] = [];
  const missingOrShiftedCells: TableQualityReport['missingOrShiftedCells'] = [];
  const unreadableCells: TableQualityReport['unreadableCells'] = [];

  for (let r = 0; r < grid.length; r++) {
    const rowCells = grid[r];
    const rowIdx1 = table.rows[r]?.rowIndex || r + 1;

    if (expectedColumnCount > 0 && rowCells.length !== expectedColumnCount) {
      inconsistentColumnRows.push(rowIdx1);
      missingOrShiftedCells.push({
        rowIndex: rowIdx1,
        reason: `Row ${rowIdx1} has ${rowCells.length} expanded column(s) vs expected ${expectedColumnCount} (possible missing blank cell or column shift)`
      });
    }

    for (let c = 0; c < rowCells.length; c++) {
      const cell = rowCells[c];
      if (!cell || cell.isSpanned) continue;

      const flag: CellUncertaintyFlag = cell.uncertaintyFlag || 'NONE';
      const valTrim = String(cell.value || '').trim();
      const hasIllegiblePattern = /\[\?\]|\?\?\?|\billegible\b|\bunreadable\b|\bblurry\b/i.test(valTrim);

      if (flag !== 'NONE' || hasIllegiblePattern) {
        unreadableCells.push({
          rowIndex: rowIdx1,
          colIndex: c,
          flag: flag !== 'NONE' ? flag : 'UNCLEAR_SCAN',
          value: valTrim,
          reason: cell.uncertaintyReason || (hasIllegiblePattern ? 'Illegible or uncertain marker in cell text' : undefined)
        });
      }
    }
  }

  // Detect column-shift pattern even when padding makes length equal:
  // If a column is numeric in >= 70% of data rows, check if a row has empty in that col & numeric shifted into col - 1
  if (expectedColumnCount >= 2 && grid.length >= 3) {
    for (let c = 1; c < expectedColumnCount; c++) {
      let numericInCol = 0;
      let checkedInCol = 0;
      for (let r = 0; r < grid.length; r++) {
        if (table.rows[r]?.isHeaderRow) continue;
        const cell = grid[r]?.[c];
        if (!cell) continue;
        checkedInCol++;
        if (cell.numericValue !== undefined && cell.numericValue !== null) {
          numericInCol++;
        } else if (parseCellNumericalValue(cell.value).numericValue !== null) {
          numericInCol++;
        }
      }
      if (checkedInCol >= 3 && numericInCol / checkedInCol >= 0.7) {
        for (let r = 0; r < grid.length; r++) {
          if (table.rows[r]?.isHeaderRow) continue;
          const cell = grid[r]?.[c];
          const prevCell = grid[r]?.[c - 1];
          const cellEmpty = !cell || cell.isEmptyStructural || String(cell.value || '').trim() === '';
          const prevHasUnitOrNum =
            prevCell &&
            !prevCell.isSpanned &&
            Boolean(parseCellNumericalValue(prevCell.value).unit);
          const colPrevNormallyText =
            grid.filter(
              (gr, gi) =>
                !table.rows[gi]?.isHeaderRow &&
                gr[c - 1] &&
                parseCellNumericalValue(gr[c - 1].value).unit === null
            ).length >= Math.ceil(checkedInCol * 0.6);

          if (cellEmpty && prevHasUnitOrNum && colPrevNormallyText) {
            const rowIdx1 = table.rows[r]?.rowIndex || r + 1;
            missingOrShiftedCells.push({
              rowIndex: rowIdx1,
              colIndex: c,
              reason: `Possible left column shift at R${rowIdx1}C${c + 1}: expected numeric value appears shifted into column ${c}`
            });
          }
        }
      }
    }
  }

  if (inconsistentColumnRows.length > 0) {
    issues.push(
      `${inconsistentColumnRows.length} row(s) have column-count mismatch against expected width ${expectedColumnCount}.`
    );
  }
  if (unreadableCells.length > 0) {
    issues.push(`${unreadableCells.length} cell(s) flagged uncertain or unreadable.`);
  }
  if (missingOrShiftedCells.length > inconsistentColumnRows.length) {
    issues.push('Potential shifted numeric values across adjacent columns detected.');
  }
  if (table.reconstructionConfidence < 0.7) {
    issues.push(`Low reconstruction confidence (${table.reconstructionConfidence.toFixed(2)}).`);
  }

  // Cross-check financial/numeric Total/Subtotal rows against detail rows in the same column
  const financialTotalChecks: NonNullable<TableQualityReport['financialTotalChecks']> = [];
  const normalizeUnitKey = (u: string | null): string => {
    const clean = (u || '').trim().toLowerCase();
    if (!clean) return '';
    if (/^cr/.test(clean)) return 'cr';
    if (/^(?:lakh|lac)/.test(clean)) return 'lakh';
    return clean;
  };
  let sectionStartRow = 0;
  for (let r = 0; r < grid.length; r++) {
    const rowObj = table.rows[r];
    if (!rowObj || rowObj.isHeaderRow) continue;
    const firstNonEmpty = grid[r]?.find(cell => !cell.isSpanned && String(cell.value || '').trim() !== '');
    const firstLabel = String(firstNonEmpty?.value || '').trim();
    const isGrandTotal = /^grand\s+total\b/i.test(firstLabel);
    const isTotalRow = Boolean(rowObj.isSubtotalOrTotalRow || /^(?:grand\s+|sub[\s-]*)?total\b/i.test(firstLabel));
    if (!isTotalRow) continue;

    const rowIdx1 = rowObj.rowIndex || r + 1;
    const lookbackStart = isGrandTotal ? 0 : sectionStartRow;
    const colLimit = grid[r]?.length || 0;

    for (let c = 0; c < colLimit; c++) {
      const totalCell = grid[r]?.[c];
      if (!totalCell || totalCell.isSpanned || totalCell.isEmptyStructural) continue;
      const parsedTotal =
        totalCell.numericValue !== undefined && totalCell.numericValue !== null
          ? { numericValue: totalCell.numericValue, unit: totalCell.unit ?? parseCellNumericalValue(totalCell.value).unit }
          : parseCellNumericalValue(totalCell.value);
      if (parsedTotal.numericValue === null) continue;

      const totalUnitKey = normalizeUnitKey(parsedTotal.unit);
      const detailVals: number[] = [];
      for (let pr = lookbackStart; pr < r; pr++) {
        const prevRowObj = table.rows[pr];
        if (!prevRowObj || prevRowObj.isHeaderRow) continue;
        const prevFirst = grid[pr]?.find(cell => !cell.isSpanned && String(cell.value || '').trim() !== '');
        const prevIsTotal = Boolean(
          prevRowObj.isSubtotalOrTotalRow || /^(?:grand\s+|sub[\s-]*)?total\b/i.test(String(prevFirst?.value || '').trim())
        );
        if (prevIsTotal) continue;
        const detailCell = grid[pr]?.[c];
        if (!detailCell || detailCell.isSpanned || detailCell.isEmptyStructural) continue;
        const parsedDetail =
          detailCell.numericValue !== undefined && detailCell.numericValue !== null
            ? { numericValue: detailCell.numericValue, unit: detailCell.unit ?? parseCellNumericalValue(detailCell.value).unit }
            : parseCellNumericalValue(detailCell.value);
        if (parsedDetail.numericValue === null) continue;
        if (normalizeUnitKey(parsedDetail.unit) !== totalUnitKey) continue;
        detailVals.push(parsedDetail.numericValue);
      }

      if (detailVals.length >= 2) {
        const computedSum = Number(detailVals.reduce((acc, v) => acc + v, 0).toFixed(4));
        const declaredTotal = parsedTotal.numericValue;
        const tolerance = Math.max(0.05, Math.abs(declaredTotal) * 0.01);
        const matches = Math.abs(computedSum - declaredTotal) <= tolerance;
        const reason = matches
          ? `Column ${c + 1} total (${declaredTotal}) matches sum of ${detailVals.length} rows (${computedSum}).`
          : `Financial total mismatch in column ${c + 1} at row ${rowIdx1}: declared ${declaredTotal}${parsedTotal.unit ? ` ${parsedTotal.unit}` : ''} vs computed sum ${computedSum}.`;
        financialTotalChecks.push({
          totalRowIndex: rowIdx1,
          colIndex: c,
          declaredTotal,
          computedSum,
          unit: parsedTotal.unit,
          matches,
          reason
        });
        if (!matches) {
          issues.push(reason);
        }
      }
    }
    sectionStartRow = r + 1;
  }

  let reliabilityStatus: TableQualityReport['reliabilityStatus'] = 'RELIABLE';
  const totalDataCells = Math.max(1, dataRowsCount * Math.max(1, expectedColumnCount));
  const hasFinancialTotalMismatch = financialTotalChecks.some(check => !check.matches);
  if (
    inconsistentColumnRows.length >= Math.ceil(grid.length * 0.5) ||
    unreadableCells.length / totalDataCells > 0.3
  ) {
    reliabilityStatus = 'UNRELIABLE';
  } else if (
    inconsistentColumnRows.length > 0 ||
    missingOrShiftedCells.length > 0 ||
    unreadableCells.length > 0 ||
    hasFinancialTotalMismatch ||
    table.reconstructionConfidence < 0.75
  ) {
    reliabilityStatus = 'NEEDS_REVIEW';
  }

  return {
    reliabilityStatus,
    expectedColumnCount,
    totalRows,
    dataRowsCount,
    expandedGridRows: grid.length,
    inconsistentColumnRows,
    missingOrShiftedCells,
    unreadableCells,
    ...(financialTotalChecks.length > 0 ? { financialTotalChecks } : {}),
    emptyTableOrMissingRows: false,
    requiresHumanReview: reliabilityStatus !== 'RELIABLE',
    issues
  };
}

/**
 * Validates table cell coordinates against expected matrix structure.
 */
export function validateTableMatrixIntegrity(table: StructuredTablePayload): boolean {
  if (!table.rows || table.rows.length === 0) {
    return false;
  }

  const grid = expandTableGrid(table);
  if (grid.length === 0) return false;

  const expectedColCount = grid[0].length;
  for (let r = 0; r < grid.length; r++) {
    if (grid[r].length !== expectedColCount) {
      return false;
    }
  }

  return true;
}

/**
 * Converts raw Gemini Vision table JSON items (supporting rich multi-level headers, cell spans,
 * empty structural cells, uncertainty flags, and legacy flat arrays) into normalized
 * `StructuredTablePayload` structures, stitches adjacent multi-page tables, deduplicates overlap
 * boundaries safely, and computes `validateTableQuality()` for every table.
 */
export function reconstructTablesFromVision(
  rawTables: any[],
  overlapPages?: number[]
): StructuredTablePayload[] {
  if (!Array.isArray(rawTables) || rawTables.length === 0) {
    return [];
  }

  const normalized: StructuredTablePayload[] = rawTables.map((raw, idx) => {
    const startPage = Number(raw.start_page ?? raw.startPage) || 1;
    const endPage = Math.max(startPage, Number(raw.end_page ?? raw.endPage) || startPage);
    const batchIndex = typeof raw._batchIndex === 'number' ? raw._batchIndex : raw.batchIndex;

    // Normalize headers (either rich `header_levels` or flat `headers`)
    const headerLevels: TableHeaderLevel[] = [];
    if (Array.isArray(raw.header_levels) && raw.header_levels.length > 0) {
      for (let li = 0; li < raw.header_levels.length; li++) {
        const lvl = raw.header_levels[li];
        const rawCells = Array.isArray(lvl?.cells) ? lvl.cells : Array.isArray(lvl?.headers) ? lvl.headers : [];
        headerLevels.push({
          level: Number(lvl?.level) || li + 1,
          headers: rawCells.map((h: any) =>
            typeof h === 'string'
              ? { title: h, colSpan: 1, rowSpan: 1 }
              : {
                  title: String(h?.title ?? h?.value ?? ''),
                  colIndex: typeof h?.colIndex === 'number' ? h.colIndex : h?.col_index,
                  colSpan: Math.max(1, Number(h?.colSpan ?? h?.col_span) || 1),
                  rowSpan: Math.max(1, Number(h?.rowSpan ?? h?.row_span) || 1),
                  subHeaders: Array.isArray(h?.subHeaders ?? h?.sub_headers)
                    ? (h.subHeaders ?? h.sub_headers).map((s: any) => String(s))
                    : undefined
                }
          )
        });
      }
    } else if (Array.isArray(raw.headers) && raw.headers.length > 0) {
      if (typeof raw.headers[0] === 'object' && raw.headers[0] !== null && Array.isArray(raw.headers[0].headers)) {
        for (const lvl of raw.headers) {
          headerLevels.push(lvl);
        }
      } else {
        headerLevels.push({
          level: 1,
          headers: raw.headers.map((h: any) =>
            typeof h === 'string'
              ? { title: h, colSpan: 1, rowSpan: 1 }
              : {
                  title: String(h?.title ?? h?.value ?? ''),
                  colSpan: Math.max(1, Number(h?.colSpan ?? h?.col_span) || 1),
                  rowSpan: Math.max(1, Number(h?.rowSpan ?? h?.row_span) || 1),
                  subHeaders: Array.isArray(h?.subHeaders) ? h.subHeaders : undefined
                }
          )
        });
      }
    }

    // Normalize rows (preserving empty cells and spans)
    const rawRows = Array.isArray(raw.rows) ? raw.rows : [];
    const rows: TableRow[] = rawRows.map((rr: any, rIdx: number) => {
      const rowSourcePage = Number(rr?.source_page ?? rr?.sourcePage) || startPage;
      let cellList: any[] = [];
      let isHeaderRow = false;
      let isSubtotalOrTotalRow = false;

      if (Array.isArray(rr)) {
        cellList = rr;
      } else if (rr && typeof rr === 'object') {
        isHeaderRow = Boolean(rr.isHeaderRow ?? rr.is_header_row);
        isSubtotalOrTotalRow = Boolean(rr.isSubtotalOrTotalRow ?? rr.is_subtotal_or_total_row);
        if (Array.isArray(rr.cells)) {
          cellList = rr.cells;
        } else {
          // Object row keyed by header names -> align strictly to level-1 header order
          const leafKeys = flattenHeaderTitles(headerLevels);
          if (leafKeys.length > 0) {
            const objEntries = Object.entries(rr).map(([k, v]) => [k.toLowerCase().trim(), v] as const);
            cellList = leafKeys.map(lk => {
              const found = objEntries.find(([k]) => k === lk || k.includes(lk) || lk.includes(k));
              return found ? found[1] : '';
            });
          } else {
            cellList = Object.values(rr);
          }
        }
      }

      const cells: TableCell[] = cellList.map((rc: any, cIdx: number) => {
        if (rc !== null && typeof rc === 'object') {
          const valStr = rc.value !== undefined && rc.value !== null
            ? String(rc.value)
            : (rc.rawText !== undefined && rc.rawText !== null ? String(rc.rawText) : '');
          const parsed = parseCellNumericalValue(valStr);
          const flag = (rc.uncertaintyFlag ?? rc.uncertainty_flag ?? 'NONE') as CellUncertaintyFlag;
          return {
            value: valStr,
            rawValue: rc.rawValue ?? rc.raw_value ?? valStr,
            colIndex: typeof rc.colIndex === 'number' ? rc.colIndex : (typeof rc.col_index === 'number' ? rc.col_index : cIdx),
            colSpan: Math.max(1, Number(rc.colSpan ?? rc.col_span) || 1),
            rowSpan: Math.max(1, Number(rc.rowSpan ?? rc.row_span) || 1),
            isHeader: Boolean(rc.isHeader ?? rc.is_header ?? isHeaderRow),
            isEmptyStructural: Boolean(rc.isEmptyStructural ?? rc.is_empty_structural) || valStr.trim() === '',
            numericValue: rc.numericValue ?? parsed.numericValue,
            normalizedRupees: rc.normalizedRupees ?? parsed.normalizedRupees,
            unit: rc.unit ?? parsed.unit,
            dateIso: rc.dateIso ?? parsed.dateIso,
            exceptionNotes: rc.exceptionNotes ?? parsed.exceptionNotes,
            uncertaintyFlag: flag,
            uncertaintyReason: rc.uncertaintyReason ?? rc.uncertainty_reason ?? null,
            footnoteRefs: Array.isArray(rc.footnoteRefs ?? rc.footnote_refs) ? (rc.footnoteRefs ?? rc.footnote_refs) : undefined,
            sourcePage: Number(rc.sourcePage ?? rc.source_page) || rowSourcePage,
            cellAddress: `R${rIdx + 1}C${cIdx + 1}`
          };
        }

        const valStr = rc !== undefined && rc !== null ? String(rc) : '';
        const parsed = parseCellNumericalValue(valStr);
        return {
          value: valStr,
          rawValue: valStr,
          colIndex: cIdx,
          colSpan: 1,
          rowSpan: 1,
          isHeader: isHeaderRow,
          isEmptyStructural: valStr.trim() === '',
          numericValue: parsed.numericValue,
          normalizedRupees: parsed.normalizedRupees,
          unit: parsed.unit,
          dateIso: parsed.dateIso,
          exceptionNotes: parsed.exceptionNotes,
          uncertaintyFlag: 'NONE',
          sourcePage: rowSourcePage,
          cellAddress: `R${rIdx + 1}C${cIdx + 1}`
        };
      });

      return {
        rowIndex: Number(rr?.rowIndex ?? rr?.row_index) || rIdx + 1,
        cells,
        isHeaderRow,
        isSubtotalOrTotalRow,
        sourcePage: rowSourcePage,
        batchIndex
      };
    });

    const validCats = new Set(['FINANCIAL', 'TECHNICAL', 'OTHERS', 'OTHER_ELIGIBILITY', 'BID_SUBMISSION', 'CONTRACT_TERMS', 'GENERAL']);
    const cat = validCats.has(raw.category) ? raw.category : 'GENERAL';

    const payload: StructuredTablePayload = {
      tableIdentifier: String(raw.table_identifier ?? raw.tableIdentifier ?? `table_p${startPage}_${idx + 1}`),
      category: cat,
      title: typeof raw.title === 'string' ? raw.title : undefined,
      startPage,
      endPage,
      isMultiPage: Boolean(raw.is_multi_page ?? raw.isMultiPage) || endPage > startPage,
      expectedColumnCount: Number(raw.expected_column_count ?? raw.expectedColumnCount) || undefined,
      continuesFromPreviousPage: Boolean(raw.continues_from_previous_page ?? raw.continuesFromPreviousPage),
      continuesToNextPage: Boolean(raw.continues_to_next_page ?? raw.continuesToNextPage),
      headers: headerLevels,
      rows,
      footnotes: Array.isArray(raw.footnotes)
        ? raw.footnotes.map((fn: any) => (typeof fn === 'string' ? fn : String(fn?.text || '')))
        : [],
      reconstructionConfidence:
        typeof (raw.reconstruction_confidence ?? raw.reconstructionConfidence) === 'number'
          ? Math.min(1.0, Math.max(0.0, Number(raw.reconstruction_confidence ?? raw.reconstructionConfidence)))
          : 0.85
    };

    return payload;
  });

  // Sort fragments chronologically by startPage, endPage
  normalized.sort((a, b) => a.startPage - b.startPage || a.endPage - b.endPage);

  // Sequentially stitch page-adjacent continuations
  const stitched: StructuredTablePayload[] = [];
  for (const frag of normalized) {
    if (stitched.length === 0) {
      stitched.push(frag);
      continue;
    }
    const prev = stitched[stitched.length - 1];
    const combined = stitchTableContinuation(prev, frag);
    if (combined !== frag) {
      stitched[stitched.length - 1] = combined;
    } else {
      stitched.push(frag);
    }
  }

  // Apply safe overlap-only row deduplication and attach final TableQualityReport to every table
  return stitched.map(tbl => {
    const dedupedRows = deduplicateTableRows(tbl.rows, overlapPages).map((r, idx) => ({
      ...r,
      rowIndex: idx + 1
    }));
    const finalTable: StructuredTablePayload = {
      ...tbl,
      rows: dedupedRows,
      stitchedFromPages: tbl.stitchedFromPages || rangePages(tbl.startPage, tbl.endPage)
    };
    finalTable.qualityReport = validateTableQuality(finalTable);
    return finalTable;
  });
}
