// Comparison Engine for BOQ vs SOR Module (Phase 3)
// Deterministic state-by-state comparison, KPIs, and chart data transformations.

import type {
  SorItemGroupRecord,
  SorItemGroupMemberRecord,
  SorItemRecord,
  SorFileRecord,
} from './types';

export interface ComparisonRow {
  group_id: string;
  canonical_name: string;
  category: string;
  canonical_unit: string;
  tier: 'Tier 1 (Strong)' | 'Tier 2 (Conditional)';
  match_class: 'Strong' | 'Conditional';
  states: Record<string, number>; // state_name -> rate_ex_gst
  state_details: Record<
    string,
    {
      source_row?: number;
      item_no?: string;
      rate_as_stated?: number | null;
      rate_ex_gst: number;
      raw_unit?: string;
      full_description?: string;
      file_name?: string;
      state_rate_status?: string;
    }
  >;
  highest_state: string;
  highest_rate: number;
  lowest_state: string;
  lowest_rate: number;
  pct_above_lowest: number; // ((highest - lowest) / lowest) * 100
  reference_diffs: Record<
    string,
    {
      diff: number; // rate - refRate
      pct_diff: number; // ((rate - refRate) / refRate) * 100
    }
  >;
}

export interface ComparisonKPIs {
  states_compared: string[];
  total_files: number;
  total_items_extracted: number;
  eligible_items_count: number;
  tier1_strong_approved_count: number;
  tier2_conditional_approved_count: number;
  pending_review_count: number;
  unresolved_conflicts_count: number;
  excluded_by_reason: Record<string, number>;
}

export interface CategorySummary {
  category: string;
  item_count: number;
  median_pct_above_lowest: number;
  mean_pct_above_lowest: number;
  max_variation_pct: number;
  highest_variation_item: string;
}

export interface SourceUnitRateStats {
  unit: string;
  count: number;
  min: number;
  median: number;
  avg: number;
  max: number;
}

export interface SourceCategoryAnalytics {
  category: string;
  item_count: number;
  group_count: number;
  multi_state_groups: number;
  conflict_groups: number;
  states: string[];
  source_file_ids?: string[];
  unit_breakdown: SourceUnitRateStats[];
}

export interface SourceFileCoverage {
  file_id: string;
  filename: string;
  file_origin: 'sample' | 'uploaded';
  state_name: string;
  authority_code: string;
  sor_year: string;
  gst_basis: string;
  extracted_items_count: number;
  eligible_items_count: number;
  categories_count: number;
}

export interface SourceStateDistribution {
  state_name: string;
  file_count: number;
  total_items: number;
  eligible_items: number;
  categories_count: number;
}

export interface SourceConflictRecord {
  group_id: string;
  canonical_name: string;
  category: string;
  unit: string;
  state_name: string;
  distinct_rates: number[];
  min_rate: number;
  max_rate: number;
  spread_pct: number;
  source_files: string[];
  source_rows: number[];
  authorities: string[];
  descriptions: string[];
}

export interface SourceRateOutlier {
  state_name: string;
  category: string;
  unit: string;
  canonical_name: string;
  rate_ex_gst: number;
  group_median_rate: number;
  ratio_to_median: number;
  source_file: string;
  authority_code: string;
  source_row: number;
}

export interface SourceAnalyticsSummary {
  reviewStatusCounts: {
    totalGroups: number;
    multiStateGroups: number;
    pendingMultiStateGroups: number;
    approvedMembers: number;
    pendingMembers: number;
    rejectedMembers: number;
    strongMembers: number;
    conditionalMembers: number;
    unresolvedConflictGroups: number;
  };
  sourceCoverage: SourceFileCoverage[];
  stateDistribution: SourceStateDistribution[];
  categoryDistribution: SourceCategoryAnalytics[];
  conflictRecords: SourceConflictRecord[];
  rateOutliers: SourceRateOutlier[];
  dataQualitySummary: {
    unknownGstFiles: string[];
    unconfirmedStateFiles: string[];
    excludedItemsCount: number;
    duplicateActiveFilePairs: {
      fileA: string;
      fileB: string;
      state: string;
      overlapPct: number;
      sharedItems: number;
    }[];
  };
}

export interface ComparisonDatasetResult {
  kpis: ComparisonKPIs;
  rows: ComparisonRow[];
  availableStates: string[];
  referenceState: string;
  categories: string[];
  categorySummaries: CategorySummary[];
  sourceAnalytics: SourceAnalyticsSummary;
}

function computeMedian(sortedAsc: number[]): number {
  if (sortedAsc.length === 0) return 0;
  const mid = Math.floor(sortedAsc.length / 2);
  if (sortedAsc.length % 2 === 1) return sortedAsc[mid];
  return (sortedAsc[mid - 1] + sortedAsc[mid]) / 2;
}

function createEmptySourceAnalytics(): SourceAnalyticsSummary {
  return {
    reviewStatusCounts: {
      totalGroups: 0,
      multiStateGroups: 0,
      pendingMultiStateGroups: 0,
      approvedMembers: 0,
      pendingMembers: 0,
      rejectedMembers: 0,
      strongMembers: 0,
      conditionalMembers: 0,
      unresolvedConflictGroups: 0,
    },
    sourceCoverage: [],
    stateDistribution: [],
    categoryDistribution: [],
    conflictRecords: [],
    rateOutliers: [],
    dataQualitySummary: {
      unknownGstFiles: [],
      unconfirmedStateFiles: [],
      excludedItemsCount: 0,
      duplicateActiveFilePairs: [],
    },
  };
}

export function buildComparisonDataset(
  groups: SorItemGroupRecord[],
  files: SorFileRecord[],
  options: {
    includeConditional?: boolean;
    referenceState?: string;
    exclusions?: Record<string, number>;
    activeItems?: SorItemRecord[];
  } = {},
): ComparisonDatasetResult {
  const includeConditional = options.includeConditional ?? false;

  const activeFiles = (files || []).filter(
    (f) => f.is_active !== false && f.is_test !== true && f.status !== 'pending_confirmation',
  );

  // If no active files are present, return an empty dataset with zeroed KPIs
  if (activeFiles.length === 0) {
    return {
      kpis: {
        states_compared: [],
        total_files: 0,
        total_items_extracted: 0,
        eligible_items_count: 0,
        tier1_strong_approved_count: 0,
        tier2_conditional_approved_count: 0,
        pending_review_count: 0,
        unresolved_conflicts_count: 0,
        excluded_by_reason: {
          'Add-on items': 0,
          'Percentage-based items': 0,
          'Lump-sum packages': 0,
          'Missing unit / headings': 0,
        },
      },
      rows: [],
      availableStates: [],
      referenceState: 'Select a reference state',
      categories: [],
      categorySummaries: [],
      sourceAnalytics: createEmptySourceAnalytics(),
    };
  }

  // 1. Gather active files info
  const filesMap = new Map<string, SorFileRecord>();
  for (const f of activeFiles) {
    filesMap.set(f.id, f);
  }

  // 2. Identify all states present and valid
  const allStatesSet = new Set<string>();
  for (const f of activeFiles) {
    if (f.state_name && f.state_confirmed && f.gst_basis !== 'unknown') {
      allStatesSet.add(f.state_name);
    }
  }
  const availableStates = Array.from(allStatesSet).sort();
  const referenceState =
    options.referenceState && availableStates.includes(options.referenceState)
      ? options.referenceState
      : availableStates[0] || 'Rajasthan';

  // 3. KPI Counters (never fabricate mock exclusion counts)
  let totalExtracted = 0;
  for (const f of activeFiles) {
    totalExtracted += f.extracted_items_count || 0;
  }

  const excludedByReason = options.exclusions || {
    'Add-on items': 0,
    'Percentage-based items': 0,
    'Lump-sum packages': 0,
    'Missing unit / headings': 0,
  };
  const totalExcluded = Object.values(excludedByReason).reduce((a, b) => a + b, 0);
  const eligibleCount = Math.max(0, totalExtracted - totalExcluded);

  let tier1Count = 0;
  let tier2Count = 0;
  let pendingCount = 0;
  let unresolvedConflictsCount = 0;

  let multiStateGroupsCount = 0;
  let approvedMembersCount = 0;
  let pendingMembersCount = 0;
  let rejectedMembersCount = 0;
  let strongMembersCount = 0;
  let conditionalMembersCount = 0;

  const comparisonRows: ComparisonRow[] = [];
  const categoriesSet = new Set<string>();
  const activeGroupsList: SorItemGroupRecord[] = [];
  const conflictRecords: SourceConflictRecord[] = [];

  for (const group of groups) {
    if (group.status === 'archived' || group.is_test === true) continue;
    const rawMembers = (group.members || []).filter((m) => !m.file_id || filesMap.has(m.file_id));
    if (rawMembers.length === 0) continue;

    activeGroupsList.push(group);
    const statesInProposal = new Set(rawMembers.map((m) => m.state_name));
    const isMultiStateProposal = statesInProposal.size >= 2;
    if (isMultiStateProposal) {
      multiStateGroupsCount++;
      if (rawMembers.some((m) => m.review_status === 'pending')) {
        pendingCount++;
      }
    }

    let groupHasConflict = false;
    for (const m of rawMembers) {
      if (m.review_status === 'approved' || m.review_status === 'promoted_strong') approvedMembersCount++;
      else if (m.review_status === 'rejected') rejectedMembersCount++;
      else pendingMembersCount++;

      if (m.match_class === 'Strong') strongMembersCount++;
      else if (m.match_class === 'Conditional') conditionalMembersCount++;

      if (m.state_rate_status === 'state_rate_conflict') {
        groupHasConflict = true;
        const rates = (m.distinct_state_rates || []).filter((r) => typeof r === 'number' && r > 0);
        if (rates.length >= 2) {
          const minR = Math.min(...rates);
          const maxR = Math.max(...rates);
          const spreadPct = minR > 0 ? Number((((maxR - minR) / minR) * 100).toFixed(2)) : 0;
          const fileNames = m.source_files && m.source_files.length > 0
            ? m.source_files
            : [filesMap.get(m.file_id)?.filename || 'Unknown'].filter(Boolean);
          const authorities = Array.from(
            new Set(
              rawMembers
                .filter((rm) => rm.state_name === m.state_name)
                .map((rm) => filesMap.get(rm.file_id)?.authority_code)
                .filter((a): a is string => Boolean(a)),
            ),
          );
          conflictRecords.push({
            group_id: group.id,
            canonical_name: group.canonical_name,
            category: group.category || 'Other',
            unit: group.canonical_unit || 'unit',
            state_name: m.state_name,
            distinct_rates: [...rates].sort((a, b) => a - b),
            min_rate: Number(minR.toFixed(2)),
            max_rate: Number(maxR.toFixed(2)),
            spread_pct: spreadPct,
            source_files: Array.from(new Set(fileNames)),
            source_rows: m.source_rows || (m.item?.source_row ? [m.item.source_row] : []),
            authorities,
            descriptions: m.description_variants || (m.item?.raw_description ? [m.item.raw_description] : []),
          });
        }
      }
    }
    if (groupHasConflict) {
      unresolvedConflictsCount++;
    }

    // Filter members: ONLY user-approved (or promoted_strong), files with confirmed GST basis, no unresolved conflict
    const approvedMembers = rawMembers.filter((m) => {
      const file = m.file_id ? filesMap.get(m.file_id) : undefined;
      const fileGstKnown = !file || file.gst_basis !== 'unknown';
      const noConflict = m.state_rate_status !== 'state_rate_conflict';
      const isApproved = m.review_status === 'approved' || m.review_status === 'promoted_strong';
      return isApproved && fileGstKnown && noConflict;
    });

    const qualifyingMembers = approvedMembers.filter((m) => {
      if (includeConditional) {
        return m.match_class === 'Strong' || m.match_class === 'Conditional';
      }
      return m.match_class === 'Strong';
    });

    const statesInGroup: Record<string, number> = {};
    const stateDetails: ComparisonRow['state_details'] = {};

    for (const qm of qualifyingMembers) {
      const rate = qm.selected_rate_ex_gst ?? qm.item?.rate_ex_gst;
      if (rate != null && rate > 0) {
        if (!statesInGroup[qm.state_name]) {
          statesInGroup[qm.state_name] = Number(rate.toFixed(2));
          stateDetails[qm.state_name] = {
            source_row: qm.item?.source_row,
            item_no: qm.item?.item_no || undefined,
            rate_as_stated: qm.item?.rate_as_stated,
            rate_ex_gst: Number(rate.toFixed(2)),
            raw_unit: qm.item?.unit || undefined,
            full_description: qm.item?.full_description,
            file_name: qm.source_files?.[0] || filesMap.get(qm.file_id)?.filename,
            state_rate_status: qm.state_rate_status,
          };
        }
      }
    }

    const stateKeys = Object.keys(statesInGroup);
    if (stateKeys.length >= 2) {
      const hasConditional = qualifyingMembers.some((m) => m.match_class === 'Conditional');
      if (hasConditional) tier2Count++;
      else tier1Count++;

      let highestRate = -Infinity;
      let highestState = '';
      let lowestRate = Infinity;
      let lowestState = '';

      for (const s of stateKeys) {
        const r = statesInGroup[s];
        if (r > highestRate) {
          highestRate = r;
          highestState = s;
        }
        if (r < lowestRate) {
          lowestRate = r;
          lowestState = s;
        }
      }

      const pctAboveLowest =
        lowestRate > 0 ? Number((((highestRate - lowestRate) / lowestRate) * 100).toFixed(2)) : 0;

      const refRate = statesInGroup[referenceState];
      const referenceDiffs: ComparisonRow['reference_diffs'] = {};
      for (const s of stateKeys) {
        if (refRate != null && refRate > 0) {
          const r = statesInGroup[s];
          const diff = Number((r - refRate).toFixed(2));
          const pct = Number((((r - refRate) / refRate) * 100).toFixed(2));
          referenceDiffs[s] = { diff, pct_diff: pct };
        }
      }

      const category = group.category || 'Civil';
      categoriesSet.add(category);

      comparisonRows.push({
        group_id: group.id,
        canonical_name: group.canonical_name,
        category,
        canonical_unit: group.canonical_unit,
        tier: hasConditional ? 'Tier 2 (Conditional)' : 'Tier 1 (Strong)',
        match_class: hasConditional ? 'Conditional' : 'Strong',
        states: statesInGroup,
        state_details: stateDetails,
        highest_state: highestState,
        highest_rate: highestRate,
        lowest_state: lowestState,
        lowest_rate: lowestRate,
        pct_above_lowest: pctAboveLowest,
        reference_diffs: referenceDiffs,
      });
    }
  }

  // 4. Category Summaries for Approved Cross-State Rows
  const categorySummaries: CategorySummary[] = [];
  for (const cat of Array.from(categoriesSet).sort()) {
    const catRows = comparisonRows.filter((r) => r.category === cat);
    if (catRows.length === 0) continue;

    const variations = catRows.map((r) => r.pct_above_lowest).sort((a, b) => a - b);
    const median = computeMedian(variations);
    const sum = variations.reduce((acc, v) => acc + v, 0);
    const mean = Number((sum / variations.length).toFixed(2));
    const maxVar = variations[variations.length - 1];
    const highestItem = catRows.find((r) => r.pct_above_lowest === maxVar)?.canonical_name || '';

    categorySummaries.push({
      category: cat,
      item_count: catRows.length,
      median_pct_above_lowest: Number(median.toFixed(2)),
      mean_pct_above_lowest: mean,
      max_variation_pct: maxVar,
      highest_variation_item: highestItem,
    });
  }

  // 5. Source-Level Analytics (ALWAYS computed from active groups & active files, even when approved === 0)
  conflictRecords.sort((a, b) => b.spread_pct - a.spread_pct);

  const fileItemsStats = new Map<string, { count: number; cats: Set<string>; keys: Set<string> }>();
  const stateEligibleCounts = new Map<string, { count: number; cats: Set<string> }>();
  const catBucket = new Map<
    string,
    {
      items: number;
      groups: number;
      multiState: number;
      conflicts: number;
      states: Set<string>;
      fileIds: Set<string>;
      unitRates: Map<string, number[]>;
      outliersCandidates: {
        state: string;
        unit: string;
        name: string;
        rate: number;
        file: string;
        auth: string;
        row: number;
      }[];
    }
  >();

  const filesByName = new Map<string, string[]>();
  for (const af of activeFiles) {
    const list = filesByName.get(af.filename) || [];
    list.push(af.id);
    filesByName.set(af.filename, list);
  }

  // Gather unit-consistent observations from active group members & active items
  for (const g of activeGroupsList) {
    const cat = g.category || 'Other';
    const b = catBucket.get(cat) || {
      items: 0,
      groups: 0,
      multiState: 0,
      conflicts: 0,
      states: new Set<string>(),
      fileIds: new Set<string>(),
      unitRates: new Map<string, number[]>(),
      outliersCandidates: [],
    };
    b.groups++;
    const mems = (g.members || []).filter((m) => !m.file_id || filesMap.has(m.file_id));
    const stSet = new Set(mems.map((m) => m.state_name));
    if (stSet.size >= 2) b.multiState++;
    if (mems.some((m) => m.state_rate_status === 'state_rate_conflict')) b.conflicts++;

    for (const m of mems) {
      b.states.add(m.state_name);
      if (Array.isArray(m.source_file_ids)) {
        for (const fid of m.source_file_ids) {
          if (fid && filesMap.has(fid)) b.fileIds.add(fid);
        }
      }
      if (m.file_id && filesMap.has(m.file_id)) {
        b.fileIds.add(m.file_id);
      }
      if (Array.isArray(m.source_files)) {
        for (const fn of m.source_files) {
          for (const fid of filesByName.get(fn) || []) {
            if (filesMap.has(fid)) b.fileIds.add(fid);
          }
        }
      }
      const f = m.file_id ? filesMap.get(m.file_id) : undefined;
      const gstKnown = !f || f.gst_basis !== 'unknown';
      const unit = g.canonical_unit || m.item?.unit_norm || m.item?.unit || 'unit';
      const ratesToAdd =
        m.distinct_state_rates && m.distinct_state_rates.length > 0
          ? m.distinct_state_rates
          : m.item?.rate_ex_gst != null
            ? [m.item.rate_ex_gst]
            : [];

      const rowsAdded = Math.max(1, m.source_rows?.length || 1);
      b.items += rowsAdded;

      if (gstKnown) {
        for (const r of ratesToAdd) {
          if (typeof r === 'number' && r > 0) {
            const arr = b.unitRates.get(unit) || [];
            arr.push(r);
            b.unitRates.set(unit, arr);
            b.outliersCandidates.push({
              state: m.state_name,
              unit,
              name: g.canonical_name,
              rate: r,
              file: m.source_files?.[0] || f?.filename || 'Unknown',
              auth: f?.authority_code || '—',
              row: m.source_rows?.[0] ?? m.item?.source_row ?? 0,
            });
          }
        }
      }

      if (f) {
        const fs = fileItemsStats.get(f.id) || { count: 0, cats: new Set<string>(), keys: new Set<string>() };
        fs.count += rowsAdded;
        fs.cats.add(cat);
        if (m.item?.full_description) {
          fs.keys.add(`${m.item.full_description.toLowerCase().trim()}||${unit}`);
        }
        fileItemsStats.set(f.id, fs);
      }

      const se = stateEligibleCounts.get(m.state_name) || { count: 0, cats: new Set<string>() };
      se.count += rowsAdded;
      se.cats.add(cat);
      stateEligibleCounts.set(m.state_name, se);
    }

    catBucket.set(cat, b);
  }

  // If caller also passed raw activeItems (e.g. direct route), build exact file fingerprint overlap keys
  if (options.activeItems && options.activeItems.length > 0) {
    for (const it of options.activeItems) {
      if (!filesMap.has(it.file_id)) continue;
      const fs = fileItemsStats.get(it.file_id) || { count: 0, cats: new Set<string>(), keys: new Set<string>() };
      fs.keys.add(`${(it.full_description || '').toLowerCase().trim()}||${it.unit_norm || it.unit || 'unit'}`);
      fileItemsStats.set(it.file_id, fs);
    }
  }

  const categoryDistribution: SourceCategoryAnalytics[] = [];
  const rateOutliers: SourceRateOutlier[] = [];

  for (const [category, b] of Array.from(catBucket.entries())) {
    const unit_breakdown: SourceUnitRateStats[] = [];
    for (const [unit, rates] of Array.from(b.unitRates.entries())) {
      const sorted = [...rates].sort((x, y) => x - y);
      const min = Number(sorted[0].toFixed(2));
      const max = Number(sorted[sorted.length - 1].toFixed(2));
      const median = Number(computeMedian(sorted).toFixed(2));
      const avg = Number((sorted.reduce((acc, v) => acc + v, 0) / sorted.length).toFixed(2));
      unit_breakdown.push({ unit, count: sorted.length, min, median, avg, max });

      if (sorted.length >= 4 && median > 0) {
        const candidates = b.outliersCandidates.filter((c) => c.unit === unit);
        const sortedForOutlier = candidates.sort((x, y) => y.rate - x.rate);
        const top = sortedForOutlier[0];
        if (top && top.rate / median >= 2.5) {
          rateOutliers.push({
            state_name: top.state,
            category,
            unit,
            canonical_name: top.name,
            rate_ex_gst: Number(top.rate.toFixed(2)),
            group_median_rate: median,
            ratio_to_median: Number((top.rate / median).toFixed(2)),
            source_file: top.file,
            authority_code: top.auth,
            source_row: top.row,
          });
        }
      }
    }
    unit_breakdown.sort((a, b2) => b2.count - a.count);

    categoryDistribution.push({
      category,
      item_count: b.items,
      group_count: b.groups,
      multi_state_groups: b.multiState,
      conflict_groups: b.conflicts,
      states: Array.from(b.states).sort(),
      source_file_ids: Array.from(b.fileIds),
      unit_breakdown,
    });
  }
  categoryDistribution.sort((a, b) => b.item_count - a.item_count);
  rateOutliers.sort((a, b) => b.ratio_to_median - a.ratio_to_median);

  const sourceCoverage: SourceFileCoverage[] = activeFiles.map((f) => {
    const fs = fileItemsStats.get(f.id);
    const origin: 'sample' | 'uploaded' =
      f.file_origin ||
      (!f.storage_path && ((f.document_key || '').includes('::historical::legacy_') || /^sample_/i.test(f.filename))
        ? 'sample'
        : 'uploaded');
    return {
      file_id: f.id,
      filename: f.filename,
      file_origin: origin,
      state_name: f.state_name || 'Unconfirmed',
      authority_code: f.authority_code || 'Unassigned',
      sor_year: f.sor_year || 'Unspecified',
      gst_basis: f.gst_basis,
      extracted_items_count: f.extracted_items_count || 0,
      eligible_items_count: fs?.count || 0,
      categories_count: fs?.cats.size || 0,
    };
  });

  const stateMapCounts = new Map<string, { file_count: number; total_items: number }>();
  for (const f of activeFiles) {
    const st = f.state_name || 'Unconfirmed';
    const cur = stateMapCounts.get(st) || { file_count: 0, total_items: 0 };
    cur.file_count++;
    cur.total_items += f.extracted_items_count || 0;
    stateMapCounts.set(st, cur);
  }
  const stateDistribution: SourceStateDistribution[] = Array.from(stateMapCounts.entries())
    .map(([state_name, val]) => {
      const se = stateEligibleCounts.get(state_name);
      return {
        state_name,
        file_count: val.file_count,
        total_items: val.total_items,
        eligible_items: se?.count || 0,
        categories_count: se?.cats.size || 0,
      };
    })
    .sort((a, b) => b.total_items - a.total_items);

  // Detect high-overlap duplicate active files in same state (e.g. seeded sample vs identical user upload)
  const duplicateActiveFilePairs: SourceAnalyticsSummary['dataQualitySummary']['duplicateActiveFilePairs'] = [];
  for (let i = 0; i < activeFiles.length; i++) {
    for (let j = i + 1; j < activeFiles.length; j++) {
      const fA = activeFiles[i];
      const fB = activeFiles[j];
      if (!fA.state_name || fA.state_name !== fB.state_name) continue;
      const keysA = fileItemsStats.get(fA.id)?.keys;
      const keysB = fileItemsStats.get(fB.id)?.keys;
      if (!keysA || !keysB || keysA.size === 0 || keysB.size === 0) continue;
      let shared = 0;
      keysA.forEach((k) => {
        if (keysB.has(k)) shared++;
      });
      const minSize = Math.min(keysA.size, keysB.size);
      const overlapPct = minSize > 0 ? Math.round((shared / minSize) * 100) : 0;
      if (overlapPct >= 75 && shared >= 5) {
        duplicateActiveFilePairs.push({
          fileA: fA.filename,
          fileB: fB.filename,
          state: fA.state_name,
          overlapPct,
          sharedItems: shared,
        });
      }
    }
  }

  const sourceAnalytics: SourceAnalyticsSummary = {
    reviewStatusCounts: {
      totalGroups: activeGroupsList.length,
      multiStateGroups: multiStateGroupsCount,
      pendingMultiStateGroups: pendingCount,
      approvedMembers: approvedMembersCount,
      pendingMembers: pendingMembersCount,
      rejectedMembers: rejectedMembersCount,
      strongMembers: strongMembersCount,
      conditionalMembers: conditionalMembersCount,
      unresolvedConflictGroups: unresolvedConflictsCount,
    },
    sourceCoverage,
    stateDistribution,
    categoryDistribution,
    conflictRecords,
    rateOutliers: rateOutliers.slice(0, 10),
    dataQualitySummary: {
      unknownGstFiles: activeFiles.filter((f) => f.gst_basis === 'unknown').map((f) => f.filename),
      unconfirmedStateFiles: activeFiles.filter((f) => !f.state_confirmed).map((f) => f.filename),
      excludedItemsCount: totalExcluded,
      duplicateActiveFilePairs,
    },
  };

  return {
    kpis: {
      states_compared: availableStates,
      total_files: activeFiles.length,
      total_items_extracted: totalExtracted,
      eligible_items_count: eligibleCount,
      tier1_strong_approved_count: tier1Count,
      tier2_conditional_approved_count: tier2Count,
      pending_review_count: pendingCount,
      unresolved_conflicts_count: unresolvedConflictsCount,
      excluded_by_reason: excludedByReason,
    },
    rows: comparisonRows,
    availableStates,
    referenceState,
    categories: Array.from(categoriesSet).sort(),
    categorySummaries,
    sourceAnalytics,
  };
}
