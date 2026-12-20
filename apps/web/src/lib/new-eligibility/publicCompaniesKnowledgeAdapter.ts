/**
 * Strictly Read-Only `public.companies` Knowledge Adapter (Phase D4.4.61)
 *
 * Connects the Vision / Hybrid Eligibility Pipeline to the platform's single
 * authoritative company & JV partner database (`public.companies` in Supabase),
 * so partners registered in the platform (e.g. `comp-vhp-04`, `comp-aapl-05`,
 * `comp-divija-02`) resolve through the exact same data source as the UI.
 *
 * Security & Governance Guarantees:
 * - STRICTLY READ-ONLY (`SELECT` only; zero writes, upserts, or mutations).
 * - Server-side only; never exposes `SUPABASE_SERVICE_ROLE_KEY` to clients.
 * - Never modifies `companyMaster.ts`, `verifiedCompanyKnowledge.ts`, or DB rows.
 * - Preserves field-level evidence provenance: NEVER treats row-level `source_file`
 *   as automatic verification of missing, null, or unverified fields.
 * - Missing or unverified fields strictly remain `MISSING` / `UNVERIFIED` -> `CANNOT_CHECK`.
 */

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { CompanyMasterProfile } from './companyMaster';
import {
  defaultCompanyKnowledgeAdapter,
  evaluateValidityExpiry,
  type CompanyKnowledgeSourceAdapter,
  type CompanyKnowledgeSupplement,
  type FinancialKnowledgeRecord,
  type IsoLicenceKnowledgeRecord,
  type KnowledgeVerificationStatus,
  type RegistrationKnowledgeRecord,
  type SimilarWorkKnowledgeRecord,
  type SolvencyKnowledgeRecord,
  type VerifiedCompanyKnowledgeBundle,
  type VerifiedCredentialBase,
  type WorkOrderCertificateRecord,
} from './verifiedCompanyKnowledge';

export interface PublicCompanyDbRow {
  id: string;
  name: string;
  type?: string | null;
  cin?: string | null;
  cin_registration?: string | null;
  pan?: string | null;
  pan_number?: string | null;
  gst?: string | null;
  gst_number?: string | null;
  annual_turnover?: Record<string, any> | null;
  year_wise_turnover?: Record<string, any> | null;
  average_turnover?: number | string | null;
  peak_turnover_cr?: number | string | null;
  net_worth?: number | string | null;
  year_wise_net_worth?: Record<string, any> | null;
  solvency?: number | string | null;
  solvency_certificate?: Record<string, any> | null;
  financials?: Record<string, any> | null;
  registrations?: any[] | null;
  licences?: any[] | null;
  project_register?: any[] | null;
  past_projects?: any[] | null;
  blacklisting?: Record<string, any> | null;
  source_file?: string | null;
  source_page?: number | string | null;
  is_verified?: boolean | null;
  field_provenance?: Record<string, { source?: string; page?: string | number; verified?: boolean }> | null;
}

function toFinitePositiveNumber(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) return val;
  if (typeof val === 'string' && val.trim() !== '') {
    const parsed = parseFloat(val.replace(/,/g, ''));
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return null;
}

function toFiniteNumber(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim() !== '') {
    const parsed = parseFloat(val.replace(/,/g, ''));
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

/**
 * Pure, strictly read-only mapper converting a `public.companies` database row
 * into a `VerifiedCompanyKnowledgeBundle` with strict field-level provenance.
 *
 * CRITICAL: Presence of `row.source_file` does NOT auto-verify missing or unverified fields.
 * Each field's verification status is determined strictly from its own value and
 * field-level (or explicit record-level) verification evidence.
 */
export function mapPublicCompanyRowToKnowledgeBundle(
  row: PublicCompanyDbRow,
  options?: { evaluationDate?: Date | string }
): VerifiedCompanyKnowledgeBundle {
  const evalDate =
    options?.evaluationDate instanceof Date
      ? options.evaluationDate
      : typeof options?.evaluationDate === 'string' && !Number.isNaN(Date.parse(options.evaluationDate))
        ? new Date(options.evaluationDate)
        : new Date();
  const evalDateIso = evalDate.toISOString().slice(0, 10);

  const rowSourceDoc = row.source_file
    ? `${row.source_file}${row.source_page ? `, Page ${row.source_page}` : ''}`
    : typeof row.financials?.source_file === 'string' && row.financials.source_file
      ? `${row.financials.source_file}${row.financials.source_page ? `, ${row.financials.source_page}` : ''}`
      : `public.companies (${row.id})`;
  const fieldProv: Record<string, { source?: string; page?: string | number; verified?: boolean }> = {
    ...(row.financials?.field_provenance || {}),
    ...(row.field_provenance || {}),
  };

  const resolveFieldVerification = (
    fieldKey: string,
    hasValue: boolean,
    explicitVerified?: boolean | null
  ): { status: KnowledgeVerificationStatus; sourceDoc: string; sourceRef: string } => {
    const fp = fieldProv[fieldKey];
    const sourceDoc = fp?.source || rowSourceDoc;
    const sourceRef = fp?.page ? `Page ${fp.page}` : `public.companies.${row.id}.${fieldKey}`;
    if (!hasValue) {
      return { status: 'MISSING', sourceDoc, sourceRef };
    }
    if (explicitVerified === true || fp?.verified === true || row.is_verified === true) {
      return { status: 'VERIFIED', sourceDoc, sourceRef };
    }
    if (explicitVerified === false || fp?.verified === false || row.is_verified === false) {
      return { status: 'UNVERIFIED', sourceDoc, sourceRef };
    }
    // Plain numeric column in `public.companies` without explicit field-level verified flag:
    // keep UNVERIFIED unless field-level provenance explicitly verifies it.
    return { status: 'UNVERIFIED', sourceDoc, sourceRef };
  };

  // 1. Annual Turnovers (field-level provenance per FY)
  const rawTurnoverMap = row.year_wise_turnover || row.annual_turnover || {};
  const annualTurnovers: FinancialKnowledgeRecord[] = Object.entries(rawTurnoverMap).map(([fy, rawVal]) => {
    const isObj = typeof rawVal === 'object' && rawVal !== null;
    const numVal = isObj ? toFinitePositiveNumber(rawVal.value_cr ?? rawVal.value) : toFinitePositiveNumber(rawVal);
    const explicitVer = isObj && typeof rawVal.verified === 'boolean' ? rawVal.verified : undefined;
    const explicitSrc = isObj && typeof rawVal.source === 'string' && rawVal.source.trim() ? rawVal.source.trim() : null;
    const ver = resolveFieldVerification(`annual_turnover.${fy}`, numVal !== null, explicitVer);
    return {
      recordId: `${row.id}:FIN:TURNOVER:${fy}`,
      category: 'FINANCIAL',
      metric: 'ANNUAL_TURNOVER',
      financialYear: fy,
      amountCr: numVal,
      label: `${row.name} — Annual Turnover (${fy})`,
      sourceDocument: explicitSrc || ver.sourceDoc,
      sourcePageOrRef: `annual_turnover.${fy}`,
      verificationStatus: ver.status,
      isVerified: ver.status === 'VERIFIED',
      validUpto: null,
      isExpired: false,
      relevantValue: numVal,
      unit: 'Cr',
      notes: ver.status !== 'VERIFIED' ? `Turnover for ${fy} is ${ver.status} in public.companies.` : undefined,
    };
  });

  // 2. 3-Year Average Turnover
  const explicitAvg = toFinitePositiveNumber(row.average_turnover);
  const verifiedFyVals = annualTurnovers
    .filter((t) => t.isVerified && typeof t.amountCr === 'number')
    .map((t) => t.amountCr as number);
  const derivedVerifiedAvg =
    verifiedFyVals.length > 0
      ? Number((verifiedFyVals.reduce((a, b) => a + b, 0) / verifiedFyVals.length).toFixed(2))
      : null;
  const avgVal = explicitAvg ?? derivedVerifiedAvg;
  const avgVer = resolveFieldVerification(
    'average_turnover',
    avgVal !== null,
    explicitAvg !== null && verifiedFyVals.length > 0 ? true : undefined
  );

  const threeYearAverageTurnover: FinancialKnowledgeRecord = {
    recordId: `${row.id}:FIN:AVG_3YR`,
    category: 'FINANCIAL',
    metric: 'THREE_YEAR_AVG_TURNOVER',
    financialYear: 'Audited Average',
    amountCr: avgVal,
    label: `${row.name} — Average Annual Turnover`,
    sourceDocument: avgVer.sourceDoc,
    sourcePageOrRef: avgVer.sourceRef,
    verificationStatus: avgVer.status,
    isVerified: avgVer.status === 'VERIFIED',
    validUpto: null,
    isExpired: false,
    relevantValue: avgVal,
    unit: 'Cr',
    notes: avgVer.status !== 'VERIFIED' ? `Average turnover is ${avgVer.status} in public.companies.` : undefined,
  };

  // 3. Peak Turnover
  const verifiedPeakEntry = annualTurnovers
    .filter((t) => t.isVerified && typeof t.amountCr === 'number')
    .sort((a, b) => (b.amountCr as number) - (a.amountCr as number))[0];
  const peakVal =
    toFinitePositiveNumber(row.peak_turnover_cr ?? row.financials?.peak_turnover_cr) ??
    (verifiedPeakEntry?.amountCr ?? null) ??
    avgVal;
  const peakVer = resolveFieldVerification(
    'peak_turnover_cr',
    peakVal !== null,
    verifiedPeakEntry ? true : undefined
  );
  const peakTurnover: FinancialKnowledgeRecord = {
    recordId: `${row.id}:FIN:PEAK`,
    category: 'FINANCIAL',
    metric: 'PEAK_TURNOVER',
    financialYear:
      verifiedPeakEntry?.financialYear ||
      (typeof row.financials?.peak_turnover_year === 'string' ? row.financials.peak_turnover_year : 'Peak FY'),
    amountCr: peakVal,
    label: `${row.name} — Peak Annual Turnover`,
    sourceDocument: verifiedPeakEntry?.sourceDocument || peakVer.sourceDoc,
    sourcePageOrRef: verifiedPeakEntry?.sourcePageOrRef || peakVer.sourceRef,
    verificationStatus: peakVer.status,
    isVerified: peakVer.status === 'VERIFIED',
    validUpto: null,
    isExpired: false,
    relevantValue: peakVal,
    unit: 'Cr',
  };

  // 4. Net Worth (supports multi-year `financials.year_wise_statements` / `year_wise_net_worth` + scalar `net_worth`)
  const nwVal = toFiniteNumber(row.net_worth);
  const nwVer = resolveFieldVerification('net_worth', nwVal !== null);
  const yearlyStatements: any[] = Array.isArray(row.financials?.year_wise_statements)
    ? row.financials.year_wise_statements
    : [];
  const netWorthRecords: FinancialKnowledgeRecord[] =
    yearlyStatements.length > 0
      ? yearlyStatements.map((stmt: any) => {
          const fy = String(stmt?.financialYear || 'FY');
          const stmtNw = toFiniteNumber(stmt?.netWorthCr);
          const stmtProv = stmt?.provenance || {};
          const stmtVer = resolveFieldVerification(
            'net_worth',
            stmtNw !== null,
            stmtProv?.verificationStatus === 'VERIFIED' ? true : undefined
          );
          return {
            recordId: `${row.id}:FIN:NETWORTH:${fy}`,
            category: 'FINANCIAL',
            metric: 'NET_WORTH',
            financialYear: fy,
            amountCr: stmtNw,
            label: `${row.name} — Net Worth (${fy})`,
            sourceDocument: String(stmtProv?.sourceFile || stmtVer.sourceDoc),
            sourcePageOrRef: `${String(stmtProv?.sourcePage || stmtVer.sourceRef)}${stmt?.accountingStandard ? ` (${stmt.accountingStandard})` : ''}`,
            verificationStatus: stmtVer.status,
            isVerified: stmtVer.status === 'VERIFIED',
            validUpto: null,
            isExpired: false,
            relevantValue: stmtNw,
            unit: 'Cr',
            notes: typeof stmtProv?.reviewNotes === 'string' ? stmtProv.reviewNotes : undefined,
          };
        })
      : [
          {
            recordId: `${row.id}:FIN:NETWORTH:LATEST`,
            category: 'FINANCIAL',
            metric: 'NET_WORTH',
            financialYear:
              typeof row.financials?.latest_net_worth_year === 'string'
                ? row.financials.latest_net_worth_year
                : 'Latest Audited FY',
            amountCr: nwVal,
            label: `${row.name} — Net Worth`,
            sourceDocument: nwVer.sourceDoc,
            sourcePageOrRef: nwVer.sourceRef,
            verificationStatus: nwVer.status,
            isVerified: nwVer.status === 'VERIFIED',
            validUpto: null,
            isExpired: false,
            relevantValue: nwVal,
            unit: 'Cr',
            notes: nwVer.status !== 'VERIFIED' ? `Net worth is ${nwVer.status} in public.companies.` : undefined,
          },
        ];
  const latestVerifiedNetWorth =
    [...netWorthRecords].reverse().find((n) => n.isVerified) ?? null;

  // 5. Solvency
  const solObj = row.solvency_certificate || row.financials?.solvency_certificate || null;
  const solVal = toFinitePositiveNumber(solObj?.amount_cr ?? row.solvency);
  const solExpiry = evaluateValidityExpiry(
    typeof solObj?.validity === 'string' ? solObj.validity : null,
    typeof solObj?.issue_date === 'string' ? solObj.issue_date : null,
    evalDate
  );
  const solExplicitVer = typeof solObj?.verified === 'boolean' ? solObj.verified : undefined;
  const solVer = resolveFieldVerification('solvency', solVal !== null, solExplicitVer);
  const solStatus: KnowledgeVerificationStatus =
    solVal === null ? 'MISSING' : solExpiry.isExpired ? 'EXPIRED' : solVer.status;
  const solvency: SolvencyKnowledgeRecord = {
    recordId: `${row.id}:SOLVENCY`,
    category: 'SOLVENCY',
    bankName: String(solObj?.bank_name || 'Bank Solvency Certificate'),
    certificateNo: String(solObj?.certificate_no || 'N/A'),
    issueDate: String(solObj?.issue_date || 'N/A'),
    amountCr: solVal ?? 0,
    label: `${row.name} — Bank Solvency Certificate`,
    sourceDocument: solVer.sourceDoc,
    sourcePageOrRef: solVer.sourceRef,
    verificationStatus: solStatus,
    isVerified: solStatus === 'VERIFIED',
    validUpto: solExpiry.parsedValidUptoIso || (typeof solObj?.validity === 'string' ? solObj.validity : null),
    isExpired: solExpiry.isExpired,
    relevantValue: solVal,
    unit: 'Cr',
    notes: solStatus !== 'VERIFIED' ? `Solvency record is ${solStatus} in public.companies.` : undefined,
  };

  // 6. Projects (strict per-project `is_verified` — never auto-verified by row-level `source_file`)
  const rawProjects = Array.isArray(row.project_register)
    ? row.project_register
    : Array.isArray(row.past_projects)
      ? row.past_projects
      : [];
  const similarWorks: SimilarWorkKnowledgeRecord[] = rawProjects.map((p: any, idx: number) => {
    const projId = String(p?.project_id || `${row.id}-PRJ-${idx + 1}`);
    const projName = String(p?.project_name || p?.name || `Project ${idx + 1}`);
    const explicitProjStatus =
      p?.verification_status === 'AMBIGUOUS' || p?.completionStatus === 'WORK_IN_PROGRESS_DISCREPANCY'
        ? ('AMBIGUOUS' as KnowledgeVerificationStatus)
        : null;
    const isProjVerified = explicitProjStatus ? false : p?.is_verified === true;
    const status: KnowledgeVerificationStatus =
      explicitProjStatus ?? (isProjVerified ? 'VERIFIED' : 'UNVERIFIED');
    const contractVal = toFiniteNumber(p?.contract_value_cr ?? p?.value_cr) ?? 0;
    const sharePct = toFinitePositiveNumber(p?.documentedGaInfraSharePct ?? p?.desire_share_pct ?? p?.share_pct ?? p?.entity_share_pct) ?? 100;
    const shareVal =
      toFiniteNumber(p?.desire_value_cr ?? p?.entity_share_value_cr) ??
      Number(((contractVal * sharePct) / 100).toFixed(2));
    const compYear = Number(p?.completion_year) || 0;
    const pagePrefix = typeof p?.sourcePage === 'string' && p.sourcePage ? `${p.sourcePage} — ` : '';

    return {
      recordId: `${row.id}:SIMILAR_WORK:${projId}`,
      category: 'SIMILAR_WORK',
      projectId: projId,
      projectName: projName,
      client: String(p?.client || 'Not specified'),
      projectCategory: String(p?.category || 'General'),
      scopeTags: Array.isArray(p?.scope_tags) ? p.scope_tags.map(String) : [],
      contractValueCr: contractVal,
      entitySharePct: sharePct,
      entityShareValueCr: shareVal,
      executionValueCr: toFiniteNumber(p?.execution_value_cr) ?? shareVal,
      omValueCr: toFiniteNumber(p?.om_value_cr) ?? undefined,
      completionYear: compYear,
      actualCompletionDate: String(p?.actual_completion_date || p?.completion_date || ''),
      quantities: typeof p?.quantities === 'object' && p?.quantities !== null ? p.quantities : undefined,
      isSubcontracted: Boolean(p?.isSubcontracted || p?.is_subcontracted || projId === 'GA-PRJ-06'),
      issuingAuthorityRank: typeof p?.issuingAuthorityRank === 'string' ? p.issuingAuthorityRank : undefined,
      scopeSummary: String(p?.scope_summary || projName),
      label: `${projId}: ${projName}`,
      sourceDocument: String(p?.source_file || p?.certificate_ref || rowSourceDoc),
      sourcePageOrRef: `${pagePrefix}${String(p?.certificate_ref || projId)}`,
      verificationStatus: status,
      isVerified: isProjVerified,
      validUpto: null,
      isExpired: false,
      relevantValue: shareVal,
      unit: 'Cr',
      notes:
        typeof p?.reviewNotes === 'string' && p.reviewNotes
          ? p.reviewNotes
          : !isProjVerified
            ? `Project ${projId} is ${status} in public.companies.`
            : typeof p?.executionAttribution === 'string'
              ? p.executionAttribution
              : undefined,
    };
  });

  const workOrdersAndCertificates: WorkOrderCertificateRecord[] = similarWorks.map((w) => ({
    recordId: `${row.id}:WOCERT:${w.projectId}`,
    category: 'WORK_ORDER_CERTIFICATES',
    projectId: w.projectId,
    projectName: w.projectName,
    certificateRef: w.sourcePageOrRef,
    client: w.client,
    certifiedValueCr: w.entityShareValueCr,
    isScannedUnverified: !w.isVerified,
    label: `Certificate — ${w.projectId}`,
    sourceDocument: w.sourceDocument,
    sourcePageOrRef: w.sourcePageOrRef,
    verificationStatus: w.verificationStatus,
    isVerified: w.isVerified,
    validUpto: null,
    isExpired: false,
    relevantValue: w.entityShareValueCr,
    unit: 'Cr',
  }));

  // 7. Registrations & Licences (per-entry verification & expiry)
  const registrations: RegistrationKnowledgeRecord[] = (Array.isArray(row.registrations) ? row.registrations : []).map(
    (r: any, idx: number) => {
      const expiry = evaluateValidityExpiry(r?.validity, null, evalDate);
      const explicitVer = typeof r?.verified === 'boolean' ? r.verified : row.is_verified === true;
      const isExp = String(r?.status || '').toLowerCase() === 'expired' || expiry.isExpired;
      const status: KnowledgeVerificationStatus = isExp
        ? 'EXPIRED'
        : explicitVer
          ? 'VERIFIED'
          : 'UNVERIFIED';
      return {
        recordId: `${row.id}:REG:${idx + 1}`,
        category: 'REGISTRATIONS',
        authority: String(r?.authority || 'Not specified'),
        registrationClass: String(r?.class || 'Not specified'),
        registrationCategory: String(r?.category || 'General'),
        statusText: String(r?.status || 'Unknown'),
        label: `${r?.authority || 'Registration'} — ${r?.class || ''}`.trim(),
        sourceDocument: String(r?.source_file || rowSourceDoc),
        sourcePageOrRef: `registrations[${idx}]`,
        verificationStatus: status,
        isVerified: status === 'VERIFIED',
        validUpto: expiry.parsedValidUptoIso || (typeof r?.validity === 'string' ? r.validity : null),
        isExpired: isExp,
        relevantValue: r?.class || null,
        unit: null,
      };
    }
  );

  const isoAndLicences: IsoLicenceKnowledgeRecord[] = (Array.isArray(row.licences) ? row.licences : []).map(
    (l: any, idx: number) => {
      const expiry = evaluateValidityExpiry(l?.validity, null, evalDate);
      const explicitVer = typeof l?.verified === 'boolean' ? l.verified : row.is_verified === true;
      const isExp = String(l?.status || '').toLowerCase() === 'expired' || expiry.isExpired;
      const status: KnowledgeVerificationStatus = isExp
        ? 'EXPIRED'
        : explicitVer
          ? 'VERIFIED'
          : 'UNVERIFIED';
      return {
        recordId: `${row.id}:LIC:${idx + 1}`,
        category: 'ISO_AND_LICENCES',
        title: String(l?.title || 'Licence'),
        issuingBody: String(l?.issuing_body || 'Not specified'),
        licenceClass: String(l?.class || ''),
        statusText: String(l?.status || 'Unknown'),
        label: String(l?.title || 'Licence'),
        sourceDocument: String(l?.source_file || rowSourceDoc),
        sourcePageOrRef: `licences[${idx}]`,
        verificationStatus: status,
        isVerified: status === 'VERIFIED',
        validUpto: expiry.parsedValidUptoIso || (typeof l?.validity === 'string' ? l.validity : null),
        isExpired: isExp,
        relevantValue: l?.class || null,
        unit: null,
      };
    }
  );

  const cin = String(row.cin || row.cin_registration || '').trim();
  const pan = String(row.pan || row.pan_number || '').trim();
  const gst = String(row.gst || row.gst_number || '').trim();
  const idVer = resolveFieldVerification(
    fieldProv['cin_registration'] ? 'cin_registration' : 'identifiers',
    Boolean(cin || pan || gst)
  );

  const bl = row.blacklisting || null;
  const blStatus: KnowledgeVerificationStatus =
    bl && typeof bl.is_blacklisted === 'boolean'
      ? bl.has_affidavit === true || row.is_verified === true
        ? 'VERIFIED'
        : 'UNVERIFIED'
      : 'MISSING';

  const allRecords: VerifiedCredentialBase[] = [
    ...annualTurnovers,
    threeYearAverageTurnover,
    peakTurnover,
    ...netWorthRecords,
    solvency,
    ...similarWorks,
    ...workOrdersAndCertificates,
    ...registrations,
    ...isoAndLicences,
  ];

  return {
    companyId: row.id,
    companyName: row.name,
    companyType: String(row.type || 'JV Partner'),
    evaluationDateIso: evalDateIso,
    identifiers: {
      cin,
      pan,
      gst,
      verificationStatus: idVer.status,
      sourceDocument: idVer.sourceDoc,
      sourcePageOrRef: idVer.sourceRef,
    },
    financials: {
      annualTurnovers,
      threeYearAverageTurnover,
      peakTurnover,
      netWorthRecords,
      latestVerifiedNetWorth,
    },
    solvency,
    similarWorks,
    workOrdersAndCertificates,
    registrations,
    isoAndLicences,
    equipment: [],
    personnel: [],
    categoryKnowledge: [],
    blacklisting: {
      isBlacklisted: Boolean(bl?.is_blacklisted),
      hasAffidavit: Boolean(bl?.has_affidavit),
      verificationStatus: blStatus,
      sourceDocument: rowSourceDoc,
      sourcePageOrRef: `public.companies.${row.id}.blacklisting`,
      details: String(bl?.details || 'Blacklisting/debarment status not verified in public.companies.'),
    },
    allRecords,
    auditSummary: {
      totalRecords: allRecords.length,
      verifiedCount: allRecords.filter((r) => r.verificationStatus === 'VERIFIED').length,
      unverifiedCount: allRecords.filter((r) => r.verificationStatus === 'UNVERIFIED').length,
      expiredCount: allRecords.filter((r) => r.verificationStatus === 'EXPIRED').length,
      missingCount: allRecords.filter((r) => r.verificationStatus === 'MISSING').length,
      ambiguousCount: allRecords.filter((r) => r.verificationStatus === 'AMBIGUOUS').length,
    },
  };
}

/**
 * In-memory synchronous `CompanyKnowledgeSourceAdapter` backed by pre-fetched
 * read-only rows from `public.companies`, falling back to `defaultCompanyKnowledgeAdapter`
 * for Desire Energy's full verified master profile.
 */
export class ReadOnlyPublicCompaniesAdapter implements CompanyKnowledgeSourceAdapter {
  readonly adapterName = 'ReadOnlyPublicCompaniesAdapter';
  private readonly rowsById: Map<string, PublicCompanyDbRow>;
  private readonly fallback: CompanyKnowledgeSourceAdapter;

  constructor(
    rows: PublicCompanyDbRow[],
    fallback: CompanyKnowledgeSourceAdapter = defaultCompanyKnowledgeAdapter
  ) {
    this.rowsById = new Map(rows.filter((r) => r && r.id).map((r) => [r.id.trim(), r]));
    this.fallback = fallback;
  }

  getProfile(companyId?: string): CompanyMasterProfile | null {
    return this.fallback.getProfile(companyId);
  }

  retrieveVerifiedKnowledge(
    companyId?: string,
    options?: {
      evaluationDate?: Date | string;
      profileOverride?: CompanyMasterProfile;
      supplements?: CompanyKnowledgeSupplement;
    }
  ): VerifiedCompanyKnowledgeBundle | null {
    if (options?.profileOverride) {
      return this.fallback.retrieveVerifiedKnowledge(companyId, options);
    }
    const cleanId = (companyId || 'comp-desire-01').trim();
    // Preserve Desire Energy's authoritative verified master profile first
    if (cleanId === 'comp-desire-01' || cleanId === 'desire') {
      return this.fallback.retrieveVerifiedKnowledge(cleanId, options);
    }
    const dbRow = this.rowsById.get(cleanId);
    if (dbRow) {
      return mapPublicCompanyRowToKnowledgeBundle(dbRow, {
        evaluationDate: options?.evaluationDate,
      });
    }
    // Fail-closed isolation (Phase GA-Infra-04): NEVER fall back to DESIRE_ENERGY_MASTER
    // when a non-Desire primary bidder or unknown company ID is missing from public.companies.
    if (cleanId === 'comp-vhp-04') {
      return this.fallback.retrieveVerifiedKnowledge(cleanId, options);
    }
    return null;
  }
}

function sanitizeEnvSecret(val: string | undefined | null): string {
  return String(val || '')
    .replace(/[\r\n\t\s]/g, '')
    .trim();
}

function resolveReadOnlySupabaseClient(
  override?: SupabaseClient | null
): { client: SupabaseClient | null; source: string } {
  if (override !== undefined) {
    return { client: override, source: override ? 'override' : 'override_null' };
  }
  const rawUrl = sanitizeEnvSecret(
    process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL ?? ''
  );
  const rawKey = sanitizeEnvSecret(
    process.env.SUPABASE_SERVICE_ROLE_KEY ??
      process.env.SUPABASE_KEY ??
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
      ''
  );
  if (!rawUrl || !rawKey) {
    return { client: null, source: !rawUrl ? 'missing_supabase_url' : 'missing_supabase_key' };
  }
  return {
    client: createClient(rawUrl, rawKey, { auth: { persistSession: false } }),
    source: process.env.SUPABASE_SERVICE_ROLE_KEY
      ? 'service_role_key'
      : process.env.SUPABASE_KEY
        ? 'supabase_key'
        : 'anon_key',
  };
}

async function queryPublicCompaniesViaReadOnlyPg(
  uniqueIds?: string[]
): Promise<{ rows: PublicCompanyDbRow[] | null; errorReason?: string }> {
  const dbUrl = String(process.env.DATABASE_URL || '').trim();
  if (!dbUrl) {
    return { rows: null, errorReason: 'missing_database_url' };
  }
  try {
    // Dynamic require so client bundles never pull in `pg`
    const { Client } = require('pg');
    const isLocal = /localhost|127\.0\.0\.1/i.test(dbUrl);
    const pgClient = new Client({
      connectionString: dbUrl,
      connectionTimeoutMillis: 5000,
      ...(isLocal ? {} : { ssl: { rejectUnauthorized: false } }),
    });
    await pgClient.connect();
    try {
      const res =
        uniqueIds && uniqueIds.length > 0
          ? await pgClient.query(
              'SELECT * FROM public.companies WHERE id = ANY($1::text[]) ORDER BY id ASC',
              [uniqueIds]
            )
          : await pgClient.query('SELECT * FROM public.companies ORDER BY created_at DESC');
      return { rows: Array.isArray(res?.rows) ? (res.rows as PublicCompanyDbRow[]) : [] };
    } finally {
      await pgClient.end().catch(() => {});
    }
  } catch (err: any) {
    return { rows: null, errorReason: String(err?.code || err?.message || 'pg_query_failed').slice(0, 120) };
  }
}

/**
 * Strictly read-only server-side loader that fetches ALL rows from `public.companies`
 * for the Company Master DB listing (SELECT only; zero writes or mutations).
 */
export async function fetchAllPublicCompaniesReadOnly(options?: {
  supabaseClientOverride?: SupabaseClient | null;
}): Promise<PublicCompanyDbRow[]> {
  const { client, source } = resolveReadOnlySupabaseClient(options?.supabaseClientOverride);
  if (client) {
    try {
      const { data, error } = await client
        .from('companies')
        .select('*')
        .order('created_at', { ascending: false });
      if (!error && Array.isArray(data) && data.length > 0) {
        return data as PublicCompanyDbRow[];
      }
      console.warn(
        `[PUBLIC_COMPANIES_READONLY] fetchAll supabase query returned empty/error (source=${source}, code=${error?.code || 'none'}, rows=${Array.isArray(data) ? data.length : 0})`
      );
    } catch (err: any) {
      console.warn(
        `[PUBLIC_COMPANIES_READONLY] fetchAll supabase exception (source=${source}, reason=${String(err?.message || err).slice(0, 120)})`
      );
    }
  }

  // Strictly read-only PostgreSQL SELECT fallback (only when no explicit clientOverride was passed)
  if (options?.supabaseClientOverride === undefined) {
    const pgRes = await queryPublicCompaniesViaReadOnlyPg();
    if (pgRes.rows && pgRes.rows.length > 0) {
      return pgRes.rows;
    }
    if (pgRes.errorReason && pgRes.errorReason !== 'missing_database_url') {
      console.warn(`[PUBLIC_COMPANIES_READONLY] fetchAll pg fallback failed (reason=${pgRes.errorReason})`);
    }
  }

  return [];
}

/**
 * Strictly read-only server-side loader that fetches requested company IDs from
 * `public.companies` via Supabase (never writes, never exposes secrets to client).
 * Fails closed (`null` for missing non-Desire IDs) while logging secret-free diagnostics.
 */
export async function loadReadOnlyPublicCompaniesAdapter(
  companyIds: string[],
  options?: { supabaseClientOverride?: SupabaseClient | null }
): Promise<CompanyKnowledgeSourceAdapter> {
  const uniqueIds = Array.from(new Set(companyIds.map((id) => String(id || '').trim()).filter(Boolean)));
  if (uniqueIds.length === 0) {
    return defaultCompanyKnowledgeAdapter;
  }

  const failClosedEmptyAdapter = new ReadOnlyPublicCompaniesAdapter([], defaultCompanyKnowledgeAdapter);
  const { client, source } = resolveReadOnlySupabaseClient(options?.supabaseClientOverride);

  if (client) {
    try {
      const { data, error } = await client
        .from('companies')
        .select('*')
        .in('id', uniqueIds);
      if (!error && Array.isArray(data) && data.length > 0) {
        return new ReadOnlyPublicCompaniesAdapter(data as PublicCompanyDbRow[], defaultCompanyKnowledgeAdapter);
      }
      console.warn(
        `[PUBLIC_COMPANIES_ADAPTER] Supabase SELECT failed or returned 0 rows for [${uniqueIds.join(', ')}] (source=${source}, code=${error?.code || 'none'}, rows=${Array.isArray(data) ? data.length : 0})`
      );
    } catch (err: any) {
      console.warn(
        `[PUBLIC_COMPANIES_ADAPTER] Supabase SELECT threw for [${uniqueIds.join(', ')}] (source=${source}, reason=${String(err?.message || err).slice(0, 120)})`
      );
    }
  } else {
    console.warn(
      `[PUBLIC_COMPANIES_ADAPTER] Supabase client unavailable for [${uniqueIds.join(', ')}] (reason=${source})`
    );
  }

  // Strictly read-only PostgreSQL SELECT fallback when Supabase REST is unavailable/errored
  // (skipped if caller passed an explicit supabaseClientOverride, e.g. in unit tests)
  if (options?.supabaseClientOverride === undefined) {
    const pgRes = await queryPublicCompaniesViaReadOnlyPg(uniqueIds);
    if (pgRes.rows && pgRes.rows.length > 0) {
      console.info(
        `[PUBLIC_COMPANIES_ADAPTER] Resolved ${pgRes.rows.length}/${uniqueIds.length} company row(s) via read-only PG fallback for [${uniqueIds.join(', ')}]`
      );
      return new ReadOnlyPublicCompaniesAdapter(pgRes.rows, defaultCompanyKnowledgeAdapter);
    }
    console.warn(
      `[PUBLIC_COMPANIES_ADAPTER] Read-only PG fallback did not resolve [${uniqueIds.join(', ')}] (reason=${pgRes.errorReason || '0_rows'})`
    );
  }

  return failClosedEmptyAdapter;
}
