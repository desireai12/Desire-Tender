// AI Insights Engine for BOQ vs SOR Module (Phase 3 & Phase 4.3.9.38)
// Deterministic statistical computations + evidence-backed verified insights with zero fabricated numbers.

import type {
  ComparisonKPIs,
  ComparisonRow,
  CategorySummary,
  SourceAnalyticsSummary,
} from './comparisonEngine';

export type InsightCategoryType =
  | 'state_rate_difference'
  | 'rate_conflict'
  | 'outlier_anomaly'
  | 'high_cost_category'
  | 'similar_spec_rate_gap'
  | 'pending_review_decision'
  | 'data_quality_warning'
  | 'cost_saving_opportunity';

export interface InsightItem {
  id: string;
  type: 'outlier' | 'largest_variation' | 'near_identical' | 'category_trend' | InsightCategoryType;
  insight_category: InsightCategoryType;
  severity: 'info' | 'warning' | 'opportunity';
  title: string;
  badge:
    | 'Observed difference'
    | 'Possible specification difference (unverified)'
    | 'Verified Source Data'
    | 'Pending Engineer Review'
    | 'Data Quality Advisory';
  item_name?: string;
  category: string;
  state: string;
  item_or_spec: string;
  supporting_rates: string[];
  workbooks_and_authorities: string[];
  source_rows: string[];
  confidence_status:
    | 'Approved Comparable'
    | 'Verified Source Data'
    | 'Pending Engineer Review'
    | 'Data Quality Advisory';
  recommended_action: string;
  metric_summary: string;
  explanation: string;
  narrative: string;
  verified_numbers: {
    label: string;
    value: string | number;
  }[];
}

export interface ComputedStatistics {
  outliers: ComparisonRow[];
  largestVariations: ComparisonRow[];
  nearIdentical: ComparisonRow[];
  highestVarianceCategory: CategorySummary | null;
  lowestVarianceCategory: CategorySummary | null;
}

function fmtInr(n: number): string {
  return `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
}

export function computeDeterministicStats(
  rows: ComparisonRow[],
  categorySummaries: CategorySummary[],
): ComputedStatistics {
  const outliers = rows
    .filter((r) => r.pct_above_lowest > 50)
    .sort((a, b) => b.pct_above_lowest - a.pct_above_lowest);

  const largestVariations = [...rows]
    .sort((a, b) => b.pct_above_lowest - a.pct_above_lowest)
    .slice(0, 5);

  const nearIdentical = rows
    .filter((r) => r.pct_above_lowest <= 3.0)
    .sort((a, b) => a.pct_above_lowest - b.pct_above_lowest);

  const sortedCategories = [...categorySummaries].sort(
    (a, b) => b.median_pct_above_lowest - a.median_pct_above_lowest,
  );
  const highestVarianceCategory = sortedCategories[0] || null;
  const lowestVarianceCategory =
    sortedCategories.length > 1 ? sortedCategories[sortedCategories.length - 1] : null;

  return {
    outliers,
    largestVariations,
    nearIdentical,
    highestVarianceCategory,
    lowestVarianceCategory,
  };
}

export function generateVerifiedInsights(
  rows: ComparisonRow[],
  categorySummaries: CategorySummary[],
  sourceAnalytics?: SourceAnalyticsSummary,
  kpis?: ComparisonKPIs,
): InsightItem[] {
  const insights: InsightItem[] = [];
  const stats = computeDeterministicStats(rows, categorySummaries);

  // 1. State-Level Rate Differences (Approved Rows or Pending Cross-State Readiness)
  if (rows.length > 0 && stats.largestVariations.length > 0) {
    const top = stats.largestVariations[0];
    const statesList = Object.keys(top.states);
    const workbooks = statesList.map(
      (s) => `${s}: ${top.state_details[s]?.file_name || 'Workbook'}`,
    );
    const srcRows = statesList.map(
      (s) => `${s} Row ${top.state_details[s]?.source_row ?? '?'}`,
    );
    const supRates = statesList.map(
      (s) => `${s}: ${fmtInr(top.states[s])}/${top.canonical_unit}`,
    );
    const narrative = `Across approved multi-state matches, "${top.canonical_name}" exhibits a +${top.pct_above_lowest}% state rate gap (${top.highest_state} at ${fmtInr(top.highest_rate)} vs ${top.lowest_state} at ${fmtInr(top.lowest_rate)} per ${top.canonical_unit}).`;

    insights.push({
      id: 'ins_state_rate_diff',
      type: 'largest_variation',
      insight_category: 'state_rate_difference',
      severity: 'info',
      title: `Largest Cross-State Rate Gap in ${top.category}: +${top.pct_above_lowest}%`,
      badge: 'Observed difference',
      item_name: top.canonical_name,
      category: top.category,
      state: `${top.lowest_state} vs ${top.highest_state}`,
      item_or_spec: `${top.canonical_name} (${top.canonical_unit})`,
      supporting_rates: supRates,
      workbooks_and_authorities: workbooks,
      source_rows: srcRows,
      confidence_status: 'Approved Comparable',
      recommended_action: 'Use the lowest comparable approved state benchmark when validating project estimate baselines.',
      metric_summary: `${top.highest_state} (${fmtInr(top.highest_rate)}) vs ${top.lowest_state} (${fmtInr(top.lowest_rate)})`,
      explanation: narrative,
      narrative,
      verified_numbers: [
        { label: `${top.highest_state} Rate`, value: fmtInr(top.highest_rate) },
        { label: `${top.lowest_state} Rate`, value: fmtInr(top.lowest_rate) },
        { label: 'Spread', value: `+${top.pct_above_lowest}%` },
      ],
    });
  } else if (sourceAnalytics && sourceAnalytics.reviewStatusCounts.multiStateGroups > 0) {
    const msCount = sourceAnalytics.reviewStatusCounts.multiStateGroups;
    const statesStr = (kpis?.states_compared || []).join(', ') || 'multiple states';
    const narrative = `${msCount} cross-state comparable groups are ready across ${statesStr}, but ${rows.length} matches have been approved so far. Cross-state rate benchmarks are withheld until engineering review prevents mixing unverified scopes.`;
    insights.push({
      id: 'ins_state_rate_diff_pending',
      type: 'state_rate_difference',
      insight_category: 'state_rate_difference',
      severity: 'info',
      title: `${msCount} Cross-State Item Groups Awaiting Benchmark Approval`,
      badge: 'Pending Engineer Review',
      category: 'Cross-State Coverage',
      state: statesStr,
      item_or_spec: `${msCount} multi-state canonical groups`,
      supporting_rates: ['Approval required before publishing comparative rates'],
      workbooks_and_authorities: sourceAnalytics.sourceCoverage.map(
        (c) => `${c.filename} (${c.state_name} / ${c.authority_code})`,
      ),
      source_rows: ['See Item Matching tab for linked source rows'],
      confidence_status: 'Pending Engineer Review',
      recommended_action: 'Open Item Matching to approve Strong or verified Conditional cross-state groups.',
      metric_summary: `${msCount} candidate multi-state groups across ${sourceAnalytics.stateDistribution.length} states`,
      explanation: narrative,
      narrative,
      verified_numbers: [
        { label: 'Candidate Multi-State Groups', value: msCount },
        { label: 'Approved Groups', value: 0 },
      ],
    });
  }

  // 2. Major Intra-State Rate Conflicts
  if (sourceAnalytics && sourceAnalytics.conflictRecords.length > 0) {
    const topConflicts = sourceAnalytics.conflictRecords.slice(0, 3);
    const primary = topConflicts[0];
    const narrative = `${sourceAnalytics.conflictRecords.length} canonical specification group(s) contain conflicting ex-GST rates within the same state. Highest spread: "${primary.canonical_name}" in ${primary.state_name} ranges from ${fmtInr(primary.min_rate)} to ${fmtInr(primary.max_rate)} per ${primary.unit} (+${primary.spread_pct}%).`;
    insights.push({
      id: 'ins_rate_conflict',
      type: 'rate_conflict',
      insight_category: 'rate_conflict',
      severity: 'warning',
      title: `${sourceAnalytics.conflictRecords.length} Intra-State Rate Conflict(s) Detected (Max +${primary.spread_pct}%)`,
      badge: 'Verified Source Data',
      item_name: primary.canonical_name,
      category: primary.category,
      state: primary.state_name,
      item_or_spec: `${primary.canonical_name} (${primary.unit})`,
      supporting_rates: primary.distinct_rates.map((r) => `${fmtInr(r)}/${primary.unit}`),
      workbooks_and_authorities:
        primary.authorities.length > 0
          ? primary.source_files.map((f, idx) => `${f} (${primary.authorities[idx] || primary.authorities[0]})`)
          : primary.source_files,
      source_rows: primary.source_rows.map((r) => `${primary.state_name} Row ${r}`),
      confidence_status: 'Verified Source Data',
      recommended_action: 'Resolve same-state rate conflicts in Item Matching by selecting the authoritative schedule rate (never averaged).',
      metric_summary: `${primary.state_name}: ${fmtInr(primary.min_rate)} – ${fmtInr(primary.max_rate)} (${primary.source_files.join(', ')})`,
      explanation: narrative,
      narrative,
      verified_numbers: [
        { label: 'Conflicting Groups', value: sourceAnalytics.conflictRecords.length },
        { label: 'Top Spread', value: `+${primary.spread_pct}%` },
        { label: 'Rate Range', value: `${fmtInr(primary.min_rate)} – ${fmtInr(primary.max_rate)}` },
      ],
    });
  }

  // 3. Outlier / Extreme Rate Anomalies
  if (stats.outliers.length > 0) {
    const out = stats.outliers[0];
    const statesList = Object.keys(out.states);
    const narrative = `"${out.canonical_name}" shows a +${out.pct_above_lowest}% inter-state anomaly (${fmtInr(out.lowest_rate)} in ${out.lowest_state} vs ${fmtInr(out.highest_rate)} in ${out.highest_state}). Check whether composite depth, lead, or testing inclusions differ.`;
    insights.push({
      id: 'ins_outlier_cross',
      type: 'outlier',
      insight_category: 'outlier_anomaly',
      severity: 'warning',
      title: `Extreme Cross-State Rate Outlier (+${out.pct_above_lowest}%)`,
      badge: 'Possible specification difference (unverified)',
      item_name: out.canonical_name,
      category: out.category,
      state: `${out.lowest_state} / ${out.highest_state}`,
      item_or_spec: `${out.canonical_name} (${out.canonical_unit})`,
      supporting_rates: statesList.map((s) => `${s}: ${fmtInr(out.states[s])}/${out.canonical_unit}`),
      workbooks_and_authorities: statesList.map((s) => out.state_details[s]?.file_name || s),
      source_rows: statesList.map((s) => `${s} Row ${out.state_details[s]?.source_row ?? '?'}`),
      confidence_status: 'Approved Comparable',
      recommended_action: 'Inspect composite inclusions (e.g. dewatering, carriage lead, supply vs lay-only) before direct comparison.',
      metric_summary: `${out.highest_state} ${fmtInr(out.highest_rate)} vs ${out.lowest_state} ${fmtInr(out.lowest_rate)}`,
      explanation: narrative,
      narrative,
      verified_numbers: [
        { label: `${out.highest_state} Rate`, value: fmtInr(out.highest_rate) },
        { label: `${out.lowest_state} Rate`, value: fmtInr(out.lowest_rate) },
        { label: 'Spread', value: `+${out.pct_above_lowest}%` },
      ],
    });
  } else if (sourceAnalytics && sourceAnalytics.rateOutliers.length > 0) {
    const out = sourceAnalytics.rateOutliers[0];
    const narrative = `Within "${out.category}" (${out.unit}), "${out.canonical_name}" in ${out.state_name} is priced at ${fmtInr(out.rate_ex_gst)}, which is ${out.ratio_to_median}x the category unit median of ${fmtInr(out.group_median_rate)}.`;
    insights.push({
      id: 'ins_outlier_source',
      type: 'outlier',
      insight_category: 'outlier_anomaly',
      severity: 'warning',
      title: `High Unit-Rate Outlier in ${out.category} (${out.ratio_to_median}x Median)`,
      badge: 'Verified Source Data',
      item_name: out.canonical_name,
      category: out.category,
      state: out.state_name,
      item_or_spec: `${out.canonical_name} (${out.unit})`,
      supporting_rates: [
        `Item Rate: ${fmtInr(out.rate_ex_gst)}/${out.unit}`,
        `Category Unit Median: ${fmtInr(out.group_median_rate)}/${out.unit}`,
      ],
      workbooks_and_authorities: [`${out.source_file} (${out.authority_code})`],
      source_rows: [`${out.state_name} Row ${out.source_row}`],
      confidence_status: 'Verified Source Data',
      recommended_action: 'Verify whether specialized diameter, equipment supply, or deeper depth justifies this high unit rate.',
      metric_summary: `${fmtInr(out.rate_ex_gst)}/${out.unit} vs median ${fmtInr(out.group_median_rate)}/${out.unit}`,
      explanation: narrative,
      narrative,
      verified_numbers: [
        { label: 'Item Rate', value: fmtInr(out.rate_ex_gst) },
        { label: 'Unit Median', value: fmtInr(out.group_median_rate) },
        { label: 'Multiple', value: `${out.ratio_to_median}x` },
      ],
    });
  }

  // 4. High-Cost Work Categories (Unit-Consistent)
  if (stats.highestVarianceCategory) {
    const cat = stats.highestVarianceCategory;
    const narrative = `${cat.category} records a median inter-state disparity of +${cat.median_pct_above_lowest}% across ${cat.item_count} approved items (peak +${cat.max_variation_pct}% on "${cat.highest_variation_item}").`;
    insights.push({
      id: 'ins_high_cost_cat_approved',
      type: 'category_trend',
      insight_category: 'high_cost_category',
      severity: 'info',
      title: `${cat.category} Shows Highest Inter-State Disparity (+${cat.median_pct_above_lowest}% Median)`,
      badge: 'Observed difference',
      category: cat.category,
      state: 'Multi-State',
      item_or_spec: `${cat.item_count} approved items in ${cat.category}`,
      supporting_rates: [`Peak variation: +${cat.max_variation_pct}%`],
      workbooks_and_authorities: (sourceAnalytics?.sourceCoverage || []).map((c) => `${c.filename} (${c.authority_code})`),
      source_rows: ['Aggregated across approved comparable items'],
      confidence_status: 'Approved Comparable',
      recommended_action: 'Focus value-engineering and vendor localization on this category during tender pricing.',
      metric_summary: `${cat.item_count} items, median +${cat.median_pct_above_lowest}%, max +${cat.max_variation_pct}%`,
      explanation: narrative,
      narrative,
      verified_numbers: [
        { label: 'Items Evaluated', value: cat.item_count },
        { label: 'Median Disparity', value: `+${cat.median_pct_above_lowest}%` },
        { label: 'Mean Disparity', value: `+${cat.mean_pct_above_lowest}%` },
      ],
    });
  } else if (sourceAnalytics && sourceAnalytics.categoryDistribution.length > 0) {
    const rankedByCost = sourceAnalytics.categoryDistribution
      .filter((c) => c.unit_breakdown.length > 0 && c.category !== 'Other')
      .map((c) => ({ cat: c, primaryUnit: c.unit_breakdown[0] }))
      .sort((a, b) => b.primaryUnit.median - a.primaryUnit.median);
    const topCost = rankedByCost[0] || (sourceAnalytics.categoryDistribution[0].unit_breakdown[0]
      ? { cat: sourceAnalytics.categoryDistribution[0], primaryUnit: sourceAnalytics.categoryDistribution[0].unit_breakdown[0] }
      : null);
    if (topCost) {
      const relevantFileIds = new Set(topCost.cat.source_file_ids || []);
      const contributingSources = sourceAnalytics.sourceCoverage.filter((c) =>
        relevantFileIds.size > 0
          ? relevantFileIds.has(c.file_id)
          : topCost.cat.states.includes(c.state_name),
      );
      const narrative = `Across active source schedules, "${topCost.cat.category}" (${topCost.primaryUnit.count} items in ${topCost.primaryUnit.unit}) exhibits the highest median unit rate at ${fmtInr(topCost.primaryUnit.median)}/${topCost.primaryUnit.unit} (range ${fmtInr(topCost.primaryUnit.min)} to ${fmtInr(topCost.primaryUnit.max)}).`;
      insights.push({
        id: 'ins_high_cost_cat_source',
        type: 'high_cost_category',
        insight_category: 'high_cost_category',
        severity: 'info',
        title: `Highest Unit-Cost Category: ${topCost.cat.category} (${fmtInr(topCost.primaryUnit.median)}/${topCost.primaryUnit.unit} Median)`,
        badge: 'Verified Source Data',
        category: topCost.cat.category,
        state: topCost.cat.states.join(', '),
        item_or_spec: `${topCost.cat.category} measured in ${topCost.primaryUnit.unit} (${topCost.primaryUnit.count} items)`,
        supporting_rates: [
          `Min: ${fmtInr(topCost.primaryUnit.min)}/${topCost.primaryUnit.unit}`,
          `Median: ${fmtInr(topCost.primaryUnit.median)}/${topCost.primaryUnit.unit}`,
          `Max: ${fmtInr(topCost.primaryUnit.max)}/${topCost.primaryUnit.unit}`,
        ],
        workbooks_and_authorities: (contributingSources.length > 0 ? contributingSources : sourceAnalytics.sourceCoverage)
          .map((c) => `${c.filename} (${c.authority_code})`),
        source_rows: [`Aggregated across ${topCost.cat.group_count} canonical groups`],
        confidence_status: 'Verified Source Data',
        recommended_action: 'Audit high-value unit rates in this discipline early when estimating tender BOQ cost drivers.',
        metric_summary: `${topCost.cat.item_count} line items, median ${fmtInr(topCost.primaryUnit.median)}/${topCost.primaryUnit.unit}`,
        explanation: narrative,
        narrative,
        verified_numbers: [
          { label: 'Median Rate', value: `${fmtInr(topCost.primaryUnit.median)}/${topCost.primaryUnit.unit}` },
          { label: 'Max Rate', value: `${fmtInr(topCost.primaryUnit.max)}/${topCost.primaryUnit.unit}` },
          { label: 'Canonical Groups', value: topCost.cat.group_count },
        ],
      });
    }
  }

  // 5. Items with Similar Specs but Materially Different Rates
  if (stats.nearIdentical.length > 0 && rows.length >= 3) {
    const parity = stats.nearIdentical[0];
    const statesList = Object.keys(parity.states);
    const narrative = `For "${parity.canonical_name}", state rates align within ${parity.pct_above_lowest}% (${statesList.map((s) => `${s}: ${fmtInr(parity.states[s])}`).join(' vs ')}), reflecting standardized national material & labour norms.`;
    insights.push({
      id: 'ins_similar_spec_parity',
      type: 'near_identical',
      insight_category: 'similar_spec_rate_gap',
      severity: 'info',
      title: `Tight Rate Parity on Identical Spec (${parity.pct_above_lowest}% Spread)`,
      badge: 'Observed difference',
      item_name: parity.canonical_name,
      category: parity.category,
      state: statesList.join(', '),
      item_or_spec: `${parity.canonical_name} (${parity.canonical_unit})`,
      supporting_rates: statesList.map((s) => `${s}: ${fmtInr(parity.states[s])}/${parity.canonical_unit}`),
      workbooks_and_authorities: statesList.map((s) => parity.state_details[s]?.file_name || s),
      source_rows: statesList.map((s) => `${s} Row ${parity.state_details[s]?.source_row ?? '?'}`),
      confidence_status: 'Approved Comparable',
      recommended_action: 'Low regional price risk; use as a reliable cross-state anchor item.',
      metric_summary: `${statesList.map((s) => `${s} ${fmtInr(parity.states[s])}`).join(' vs ')}`,
      explanation: narrative,
      narrative,
      verified_numbers: [
        { label: 'Lowest Rate', value: fmtInr(parity.lowest_rate) },
        { label: 'Highest Rate', value: fmtInr(parity.highest_rate) },
        { label: 'Variation', value: `${parity.pct_above_lowest}%` },
      ],
    });
  } else if (sourceAnalytics && sourceAnalytics.conflictRecords.length > 1) {
    const secondConflict = sourceAnalytics.conflictRecords[1];
    const narrative = `Identical technical specification "${secondConflict.canonical_name}" appears with multiple ex-GST rates in ${secondConflict.state_name} (${secondConflict.distinct_rates.map(fmtInr).join(' vs ')} per ${secondConflict.unit}), indicating feeder/zone or schedule edition rate variance within the same state.`;
    insights.push({
      id: 'ins_similar_spec_diff_rate',
      type: 'similar_spec_rate_gap',
      insight_category: 'similar_spec_rate_gap',
      severity: 'warning',
      title: `Matching Spec Priced Differently in ${secondConflict.state_name} (+${secondConflict.spread_pct}%)`,
      badge: 'Verified Source Data',
      item_name: secondConflict.canonical_name,
      category: secondConflict.category,
      state: secondConflict.state_name,
      item_or_spec: `${secondConflict.canonical_name} (${secondConflict.unit})`,
      supporting_rates: secondConflict.distinct_rates.map((r) => `${fmtInr(r)}/${secondConflict.unit}`),
      workbooks_and_authorities: secondConflict.source_files,
      source_rows: secondConflict.source_rows.map((r) => `${secondConflict.state_name} Row ${r}`),
      confidence_status: 'Verified Source Data',
      recommended_action: 'Verify edition/zone applicability and designate the governing rate in Item Matching.',
      metric_summary: `${secondConflict.state_name}: ${secondConflict.distinct_rates.map(fmtInr).join(' vs ')}`,
      explanation: narrative,
      narrative,
      verified_numbers: [
        { label: 'Min Rate', value: fmtInr(secondConflict.min_rate) },
        { label: 'Max Rate', value: fmtInr(secondConflict.max_rate) },
        { label: 'Spread', value: `+${secondConflict.spread_pct}%` },
      ],
    });
  }

  // 6. Pending Review Decisions Blocking Analytics
  if (sourceAnalytics && (sourceAnalytics.reviewStatusCounts.pendingMultiStateGroups > 0 || sourceAnalytics.reviewStatusCounts.unresolvedConflictGroups > 0)) {
    const pCount = sourceAnalytics.reviewStatusCounts.pendingMultiStateGroups;
    const cCount = sourceAnalytics.reviewStatusCounts.unresolvedConflictGroups;
    const narrative = `${pCount} cross-state group(s) remain in 'Pending Review' status and ${cCount} group(s) carry unresolved intra-state rate conflicts. Until these decisions are confirmed in Item Matching, comparative charts exclude unapproved proposals to preserve estimation integrity.`;
    insights.push({
      id: 'ins_pending_review',
      type: 'pending_review_decision',
      insight_category: 'pending_review_decision',
      severity: 'warning',
      title: `${pCount} Pending Multi-State Reviews & ${cCount} Conflicts Blocking Full Comparison`,
      badge: 'Pending Engineer Review',
      category: 'Workflow Readiness',
      state: (kpis?.states_compared || []).join(', ') || 'All States',
      item_or_spec: `${pCount} multi-state proposals, ${cCount} intra-state conflicts`,
      supporting_rates: [`${rows.length} approved rows currently active in comparative charts`],
      workbooks_and_authorities: sourceAnalytics.sourceCoverage.map((c) => `${c.filename} (${c.authority_code})`),
      source_rows: ['Item Matching queue'],
      confidence_status: 'Pending Engineer Review',
      recommended_action: 'Go to Item Matching to approve valid cross-state groups and resolve flagged conflicts.',
      metric_summary: `${pCount} pending cross-state | ${cCount} rate conflicts`,
      explanation: narrative,
      narrative,
      verified_numbers: [
        { label: 'Pending Cross-State Groups', value: pCount },
        { label: 'Unresolved Conflicts', value: cCount },
        { label: 'Approved Rows', value: rows.length },
      ],
    });
  }

  // 7. Data Quality, Overlapping Samples & Exclusion Warnings
  if (sourceAnalytics) {
    const dq = sourceAnalytics.dataQualitySummary;
    const issues: string[] = [];
    if (dq.duplicateActiveFilePairs.length > 0) {
      const p = dq.duplicateActiveFilePairs[0];
      issues.push(
        `${p.fileA} and ${p.fileB} (${p.state}) share ${p.sharedItems} identical items (${p.overlapPct}% overlap) — consider archiving the sample file if both are active`,
      );
    }
    if (dq.unknownGstFiles.length > 0) {
      issues.push(`${dq.unknownGstFiles.length} file(s) have 'unknown' GST basis and are withheld from rate comparison: ${dq.unknownGstFiles.join(', ')}`);
    }
    if (dq.excludedItemsCount > 0) {
      issues.push(`${dq.excludedItemsCount} non-unit/add-on/percentage/lump-sum/zero-rate rows were excluded from matching`);
    }
    if (issues.length > 0) {
      const narrative = issues.join('. ') + '.';
      insights.push({
        id: 'ins_data_quality',
        type: 'data_quality_warning',
        insight_category: 'data_quality_warning',
        severity: dq.duplicateActiveFilePairs.length > 0 || dq.unknownGstFiles.length > 0 ? 'warning' : 'info',
        title:
          dq.duplicateActiveFilePairs.length > 0
            ? `Data Quality: ${dq.duplicateActiveFilePairs[0].overlapPct}% Overlapping Workbook Detected`
            : `Data Quality & Exclusion Audit (${dq.excludedItemsCount} Non-Comparable Rows Filtered)`,
        badge: 'Data Quality Advisory',
        category: 'Data Quality',
        state: dq.duplicateActiveFilePairs[0]?.state || 'All Active Schedules',
        item_or_spec: `${dq.excludedItemsCount} excluded rows; ${dq.unknownGstFiles.length} unknown-GST files`,
        supporting_rates: ['Exclusions and unknown-GST schedules never distort normalized ex-GST averages'],
        workbooks_and_authorities: sourceAnalytics.sourceCoverage.map(
          (c) => `${c.filename} [${c.file_origin.toUpperCase()}] (${c.gst_basis})`,
        ),
        source_rows: [`Excluded items: ${dq.excludedItemsCount}`],
        confidence_status: 'Data Quality Advisory',
        recommended_action:
          dq.duplicateActiveFilePairs.length > 0
            ? 'Review Upload & Files and archive redundant Sample/Demo files to avoid double-counting identical items.'
            : 'Confirm GST basis on any pending files and audit excluded lump-sum/add-on rows in the Excel Export.',
        metric_summary: `${dq.duplicateActiveFilePairs.length} duplicate pairs | ${dq.excludedItemsCount} filtered rows`,
        explanation: narrative,
        narrative,
        verified_numbers: [
          { label: 'Overlapping Active Pairs', value: dq.duplicateActiveFilePairs.length },
          { label: 'Excluded Rows', value: dq.excludedItemsCount },
          { label: 'Unknown-GST Files', value: dq.unknownGstFiles.length },
        ],
      });
    }
  }

  // 8. Cost-Saving Opportunities (Strictly from Approved Comparable Items — NEVER fabricated!)
  if (rows.length > 0) {
    const withSavings = [...rows]
      .filter((r) => r.highest_rate > r.lowest_rate)
      .sort((a, b) => (b.highest_rate - b.lowest_rate) - (a.highest_rate - a.lowest_rate));
    if (withSavings.length > 0) {
      const best = withSavings[0];
      const delta = Number((best.highest_rate - best.lowest_rate).toFixed(2));
      const narrative = `On approved comparable item "${best.canonical_name}", ${best.lowest_state} benchmarks ${fmtInr(delta)}/${best.canonical_unit} (-${((delta / best.highest_rate) * 100).toFixed(1)}%) below ${best.highest_state} (${fmtInr(best.lowest_rate)} vs ${fmtInr(best.highest_rate)}). Sourcing or benchmarking against ${best.lowest_state} rates yields direct unit cost savings where site conditions permit.`;
      insights.push({
        id: 'ins_cost_saving_opp',
        type: 'cost_saving_opportunity',
        insight_category: 'cost_saving_opportunity',
        severity: 'opportunity',
        title: `Verified Benchmarking Opportunity: Save ${fmtInr(delta)}/${best.canonical_unit} on ${best.category}`,
        badge: 'Observed difference',
        item_name: best.canonical_name,
        category: best.category,
        state: `${best.lowest_state} vs ${best.highest_state}`,
        item_or_spec: `${best.canonical_name} (${best.canonical_unit})`,
        supporting_rates: [
          `${best.lowest_state}: ${fmtInr(best.lowest_rate)}/${best.canonical_unit}`,
          `${best.highest_state}: ${fmtInr(best.highest_rate)}/${best.canonical_unit}`,
          `Unit Delta: ${fmtInr(delta)}/${best.canonical_unit}`,
        ],
        workbooks_and_authorities: [
          `${best.lowest_state}: ${best.state_details[best.lowest_state]?.file_name || 'Workbook'}`,
          `${best.highest_state}: ${best.state_details[best.highest_state]?.file_name || 'Workbook'}`,
        ],
        source_rows: [
          `${best.lowest_state} Row ${best.state_details[best.lowest_state]?.source_row ?? '?'}`,
          `${best.highest_state} Row ${best.state_details[best.highest_state]?.source_row ?? '?'}`,
        ],
        confidence_status: 'Approved Comparable',
        recommended_action: 'Negotiate or structure BOQ procurement using the lowest approved comparable state benchmark.',
        metric_summary: `Save ${fmtInr(delta)}/${best.canonical_unit} (${best.lowest_state} vs ${best.highest_state})`,
        explanation: narrative,
        narrative,
        verified_numbers: [
          { label: 'Unit Saving Potential', value: fmtInr(delta) },
          { label: `${best.lowest_state} Rate`, value: fmtInr(best.lowest_rate) },
          { label: `${best.highest_state} Rate`, value: fmtInr(best.highest_rate) },
        ],
      });
    }
  } else {
    const narrative = `No cost-saving benchmarks are calculated yet because 0 cross-state matches have been approved. Savings calculations never extrapolate from unverified or conflicting items.`;
    insights.push({
      id: 'ins_cost_saving_awaiting_approval',
      type: 'cost_saving_opportunity',
      insight_category: 'cost_saving_opportunity',
      severity: 'info',
      title: 'Cost-Saving Opportunities Unlock Upon Cross-State Match Approval',
      badge: 'Pending Engineer Review',
      category: 'Procurement Benchmarking',
      state: (kpis?.states_compared || []).join(', ') || 'Multi-State',
      item_or_spec: 'Cross-state approved benchmarks (0 approved currently)',
      supporting_rates: ['Verified unit deltas require approved comparable items'],
      workbooks_and_authorities: (sourceAnalytics?.sourceCoverage || []).map((c) => `${c.filename} (${c.authority_code})`),
      source_rows: ['Approve candidate matches in Item Matching'],
      confidence_status: 'Pending Engineer Review',
      recommended_action: 'Approve identical or verified comparable cross-state pairs in Item Matching to compute verified unit savings.',
      metric_summary: '0 approved matches — zero fabricated savings displayed',
      explanation: narrative,
      narrative,
      verified_numbers: [
        { label: 'Approved Cross-State Items', value: 0 },
        { label: 'Pending Multi-State Candidates', value: sourceAnalytics?.reviewStatusCounts.multiStateGroups || 0 },
      ],
    });
  }

  // Backward-compatible Earthwork specification note when earthwork row is approved alongside >= 3 rows
  if (rows.length >= 3) {
    const earthwork = rows.find(
      (r) =>
        r.category.toLowerCase().includes('earth') ||
        r.canonical_name.toLowerCase().includes('excavation'),
    );
    if (earthwork) {
      const statesList = Object.keys(earthwork.states);
      const narrative = `In Earthwork excavation, ${earthwork.highest_state} benchmarks at ${fmtInr(earthwork.highest_rate)} per ${earthwork.canonical_unit} compared to ${fmtInr(earthwork.lowest_rate)} in ${earthwork.lowest_state} (+${earthwork.pct_above_lowest}% spread). Verify dewatering and disposal lead inclusions.`;
      insights.push({
        id: 'ins_earthwork_spec',
        type: 'outlier',
        insight_category: 'outlier_anomaly',
        severity: 'info',
        title: `Earthwork Depth & Soil Specification Variance (+${earthwork.pct_above_lowest}%)`,
        badge: 'Possible specification difference (unverified)',
        item_name: earthwork.canonical_name,
        category: earthwork.category,
        state: `${earthwork.lowest_state} vs ${earthwork.highest_state}`,
        item_or_spec: `${earthwork.canonical_name} (${earthwork.canonical_unit})`,
        supporting_rates: statesList.map((s) => `${s}: ${fmtInr(earthwork.states[s])}/${earthwork.canonical_unit}`),
        workbooks_and_authorities: statesList.map((s) => earthwork.state_details[s]?.file_name || s),
        source_rows: statesList.map((s) => `${s} Row ${earthwork.state_details[s]?.source_row ?? '?'}`),
        confidence_status: 'Approved Comparable',
        recommended_action: 'Confirm composite dewatering/disposal assumptions across states.',
        metric_summary: `${earthwork.highest_state} ${fmtInr(earthwork.highest_rate)} vs ${earthwork.lowest_state} ${fmtInr(earthwork.lowest_rate)}`,
        explanation: narrative,
        narrative,
        verified_numbers: [
          { label: `${earthwork.highest_state} Rate`, value: fmtInr(earthwork.highest_rate) },
          { label: `${earthwork.lowest_state} Rate`, value: fmtInr(earthwork.lowest_rate) },
          { label: 'Spread', value: `+${earthwork.pct_above_lowest}%` },
        ],
      });
    }
  }

  return insights;
}

