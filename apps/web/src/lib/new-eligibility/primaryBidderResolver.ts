/**
 * Phase GA-Infra-04 — Server-Side Primary Bidder & Historical JV Relationship Resolver
 *
 * Supports multiple independent primary bidders (`comp-desire-01`, `comp-ga-infra-01`)
 * using Supabase `public.companies` and `public.company_jv_relationships` as the
 * authoritative runtime sources.
 *
 * Strict Governance & Isolation Guarantees:
 * - STRICTLY READ-ONLY against Supabase (`SELECT` only; zero writes or mutations).
 * - Never falls back to `DESIRE_ENERGY_MASTER` when a non-Desire primary bidder is requested.
 * - Blocks self-JV selection (`leadCompanyId === jvPartnerId`).
 * - Exposes ONLY GA Infra's 5 documented historical partners from `public.company_jv_relationships`,
 *   excluding the Muzaffarnagar SPV (`comp-muzaffarnagar-stp-spv-01`) as a direct partner and
 *   excluding Desire Energy / unrelated partners.
 * - Preserves Desire Energy's existing partner selection behavior completely unchanged.
 * - Never treats historical JV shares as an invented pooling formula.
 */

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  DESIRE_ENERGY_COMPANY_ID,
  GA_INFRA_COMPANY_ID,
  GA_INFRA_HISTORICAL_JV_RELATIONSHIPS,
  GA_INFRA_JV_PARTNER_REGISTRY,
  GA_INFRA_PROJECT_CONCESSIONAIRE_REGISTRY,
} from './gaInfraProfile';
import {
  fetchAllPublicCompaniesReadOnly,
  loadReadOnlyPublicCompaniesAdapter,
  ReadOnlyPublicCompaniesAdapter,
  type PublicCompanyDbRow,
} from './publicCompaniesKnowledgeAdapter';
import {
  defaultCompanyKnowledgeAdapter,
  type CompanyKnowledgeSourceAdapter,
} from './verifiedCompanyKnowledge';

export { DESIRE_ENERGY_COMPANY_ID, GA_INFRA_COMPANY_ID };

export const SUPPORTED_PRIMARY_BIDDER_IDS = [
  DESIRE_ENERGY_COMPANY_ID,
  GA_INFRA_COMPANY_ID,
] as const;

export type SupportedPrimaryBidderId = (typeof SUPPORTED_PRIMARY_BIDDER_IDS)[number];

export interface RegisteredPrimaryBidderOption {
  id: string;
  name: string;
  type: string;
  cin?: string | null;
  source: 'public_companies' | 'built_in_fallback';
}

/**
 * GA-Infra-15.1: Determines whether a `public.companies` row is eligible as a
 * selectable primary bidder (Desire Energy, GA Infra, or any future company
 * registered with type 'Primary Bidder' / 'Desire Energy'). Never admits
 * Competitors, SPVs, or standalone JV Partner rows as primary bidders.
 */
export function isEligiblePrimaryBidderRow(
  row: Pick<PublicCompanyDbRow, 'id' | 'name' | 'type'>
): boolean {
  const cid = String(row?.id || '').trim();
  if (!cid || SPV_ENTITY_IDS.has(cid)) return false;
  const ctype = String(row?.type || '').trim().toLowerCase();
  if (ctype.includes('spv') || ctype === 'competitor' || ctype === 'jv partner') {
    return false;
  }
  return (
    ctype === 'primary bidder' ||
    ctype === 'desire energy' ||
    isSupportedPrimaryBidderId(cid)
  );
}

/**
 * GA-Infra-15.1: Dynamically lists all eligible primary bidders from `public.companies`
 * (strictly read-only SELECT). Supports Desire Energy, GA Infra, and any future
 * registered primary bidder without company-specific code changes.
 */
export async function listRegisteredPrimaryBidders(params?: {
  supabaseClientOverride?: SupabaseClient | null;
  companiesOverride?: Array<Pick<PublicCompanyDbRow, 'id' | 'name' | 'type' | 'cin_registration'>>;
}): Promise<{
  source: 'supabase_companies' | 'built_in_fallback';
  bidders: RegisteredPrimaryBidderOption[];
}> {
  let rows: Array<Pick<PublicCompanyDbRow, 'id' | 'name' | 'type' | 'cin_registration'>> =
    params?.companiesOverride ?? [];

  if (!params?.companiesOverride) {
    rows = await fetchAllPublicCompaniesReadOnly({
      supabaseClientOverride: params?.supabaseClientOverride,
    });
  }

  if (rows.length > 0) {
    const seen = new Set<string>();
    const bidders: RegisteredPrimaryBidderOption[] = [];
    for (const r of rows) {
      if (!isEligiblePrimaryBidderRow(r)) continue;
      const cid = String(r.id).trim();
      if (seen.has(cid)) continue;
      seen.add(cid);
      bidders.push({
        id: cid,
        name: String(r.name || cid).trim(),
        type: String(r.type || 'Primary Bidder').trim(),
        cin: r.cin_registration ?? null,
        source: 'public_companies',
      });
    }
    if (bidders.length > 0) {
      return { source: 'supabase_companies', bidders };
    }
  }

  return {
    source: 'built_in_fallback',
    bidders: [
      {
        id: DESIRE_ENERGY_COMPANY_ID,
        name: 'DESIRE ENERGY SOLUTIONS PRIVATE LIMITED',
        type: 'Desire Energy',
        source: 'built_in_fallback',
      },
      {
        id: GA_INFRA_COMPANY_ID,
        name: 'GA INFRA PRIVATE LIMITED',
        type: 'Primary Bidder',
        source: 'built_in_fallback',
      },
    ],
  };
}

export interface PrimaryBidderValidationResult {
  valid: boolean;
  leadCompanyId: SupportedPrimaryBidderId | string;
  jvMode: 'desire_alone' | 'with_jv';
  jvPartnerId?: string;
  error?: string;
}

export interface ResolvedHistoricalJvPartner {
  partnerId: string;
  partnerName: string;
  entityType: string;
  relationshipId: string;
  jvEntityName: string;
  projectId: string;
  projectName: string;
  primarySharePct: number | null;
  partnerSharePct: number | null;
  shareholdingEstablished: boolean;
  executionAttribution: string;
  relationshipType: string;
  projectConcessionaireId: string | null;
  sourceFile: string;
  sourcePage: string;
  verificationStatus: string;
  reviewNotes: string | null;
  standaloneCredentialsStatus: 'MISSING' | 'PLATFORM_REGISTERED';
}

export interface CompanyJvRelationshipDbRow {
  id: string;
  primary_company_id: string;
  partner_company_id: string;
  jv_entity_name: string;
  project_concessionaire_id?: string | null;
  project_id: string;
  project_name: string;
  primary_share_pct?: number | string | null;
  partner_share_pct?: number | string | null;
  shareholding_established?: boolean | null;
  execution_attribution: string;
  relationship_type?: string | null;
  source_file: string;
  source_page: string;
  verification_status?: string | null;
  review_notes?: string | null;
}

const GA_INFRA_ALLOWED_PARTNER_IDS = new Set<string>(
  GA_INFRA_JV_PARTNER_REGISTRY.map((p) => p.id)
);

const SPV_ENTITY_IDS = new Set<string>(
  GA_INFRA_PROJECT_CONCESSIONAIRE_REGISTRY.map((s) => s.id)
);

const GA_INFRA_ISOLATED_IDS = new Set<string>([
  GA_INFRA_COMPANY_ID,
  ...GA_INFRA_ALLOWED_PARTNER_IDS,
  ...SPV_ENTITY_IDS,
]);

export function isSupportedPrimaryBidderId(id: string): id is SupportedPrimaryBidderId {
  return (SUPPORTED_PRIMARY_BIDDER_IDS as readonly string[]).includes(id);
}

/**
 * Phase GA-Infra-04.1: Fail-closed guard for legacy synchronous evaluation paths
 * (`evaluateDeterministicMatching` / non-Vision fallback) that only support Desire Energy.
 * Never allows a non-Desire primary bidder (e.g. `comp-ga-infra-01`) to silently
 * evaluate against Desire Energy credentials.
 */
export function validateLegacyPathPrimaryBidder(leadCompanyId?: string | null): {
  supported: boolean;
  leadCompanyId: string;
  errorCode?: 'UNSUPPORTED_PRIMARY_BIDDER_PATH';
  message?: string;
} {
  const cleanId = String(leadCompanyId || '').trim() || DESIRE_ENERGY_COMPANY_ID;
  if (cleanId !== DESIRE_ENERGY_COMPANY_ID) {
    return {
      supported: false,
      leadCompanyId: cleanId,
      errorCode: 'UNSUPPORTED_PRIMARY_BIDDER_PATH',
      message: `Primary bidder "${cleanId}" is not supported on the legacy synchronous evaluation path. Use the Vision/Hybrid eligibility pipeline or durable extraction workflow instead.`,
    };
  }
  return {
    supported: true,
    leadCompanyId: DESIRE_ENERGY_COMPANY_ID,
  };
}

/**
 * Validates primary bidder ID and optional JV partner selection.
 * Defaults omitted `leadCompanyId` to `comp-desire-01` for full backward compatibility.
 * Rejects unknown primary bidders, self-JV, SPV selection as a direct partner,
 * and unrelated partner selection for GA Infra.
 */
export function validatePrimaryBidderAndPartner(params: {
  leadCompanyId?: string | null;
  jvMode?: string | null;
  jvPartnerId?: string | null;
  allowedGaInfraPartnerIds?: Set<string>;
  registeredPrimaryBidderIds?: Set<string> | string[];
}): PrimaryBidderValidationResult {
  const rawLead = String(params.leadCompanyId || '').trim();
  const leadCompanyId = rawLead || DESIRE_ENERGY_COMPANY_ID;

  const dynamicAllowedSet = params.registeredPrimaryBidderIds
    ? new Set(
        Array.from(params.registeredPrimaryBidderIds)
          .map((id) => String(id || '').trim())
          .filter((id) => id.length > 0 && !SPV_ENTITY_IDS.has(id))
      )
    : null;

  const isAllowedPrimary = dynamicAllowedSet
    ? dynamicAllowedSet.has(leadCompanyId)
    : isSupportedPrimaryBidderId(leadCompanyId);

  if (!isAllowedPrimary) {
    return {
      valid: false,
      leadCompanyId,
      jvMode: 'desire_alone',
      error: `Unsupported primary bidder "${leadCompanyId}". Supported primary bidders are: ${
        dynamicAllowedSet
          ? Array.from(dynamicAllowedSet).join(', ')
          : SUPPORTED_PRIMARY_BIDDER_IDS.join(', ')
      }.`,
    };
  }

  const cleanPartnerId = String(params.jvPartnerId || '').trim();
  const rawMode = String(params.jvMode || '').trim().toLowerCase();
  const jvMode: 'desire_alone' | 'with_jv' =
    rawMode === 'with_jv' || cleanPartnerId.length > 0 ? 'with_jv' : 'desire_alone';

  if (jvMode === 'with_jv' && !cleanPartnerId) {
    return {
      valid: false,
      leadCompanyId,
      jvMode,
      error: 'A valid jv_partner_id is required when jv_mode is "with_jv".',
    };
  }

  if (cleanPartnerId) {
    if (cleanPartnerId === leadCompanyId) {
      return {
        valid: false,
        leadCompanyId,
        jvMode,
        jvPartnerId: cleanPartnerId,
        error: `Self-JV is not permitted: primary bidder "${leadCompanyId}" cannot be selected as its own JV partner.`,
      };
    }

    if (SPV_ENTITY_IDS.has(cleanPartnerId)) {
      return {
        valid: false,
        leadCompanyId,
        jvMode,
        jvPartnerId: cleanPartnerId,
        error: `Entity "${cleanPartnerId}" is a Project Concessionaire / SPV and cannot be selected as a direct JV partner.`,
      };
    }

    if (leadCompanyId === GA_INFRA_COMPANY_ID) {
      const allowedSet = params.allowedGaInfraPartnerIds || GA_INFRA_ALLOWED_PARTNER_IDS;
      if (!allowedSet.has(cleanPartnerId)) {
        return {
          valid: false,
          leadCompanyId,
          jvMode,
          jvPartnerId: cleanPartnerId,
          error: `Partner "${cleanPartnerId}" is not a documented historical JV partner of GA INFRA PRIVATE LIMITED (${GA_INFRA_COMPANY_ID}).`,
        };
      }
    }
  }

  return {
    valid: true,
    leadCompanyId,
    jvMode,
    jvPartnerId: jvMode === 'with_jv' ? cleanPartnerId : undefined,
  };
}

function getReadOnlySupabaseClient(override?: SupabaseClient | null): SupabaseClient | null {
  if (override !== undefined) return override;
  const rawUrl = String(process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL ?? '')
    .replace(/[\r\n\t\s]/g, '')
    .trim();
  const rawKey = String(
    process.env.SUPABASE_SERVICE_ROLE_KEY ??
      process.env.SUPABASE_KEY ??
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
      ''
  )
    .replace(/[\r\n\t\s]/g, '')
    .trim();
  if (!rawUrl || !rawKey) return null;
  return createClient(rawUrl, rawKey, { auth: { persistSession: false } });
}

/**
 * Loads the primary-bidder-aware JV partner list strictly read-only from Supabase:
 * - For `comp-ga-infra-01`: queries `public.company_jv_relationships` + `public.companies`,
 *   returning ONLY GA Infra's 5 documented historical JV partners with project, share,
 *   and provenance metadata. Excludes self-JV, excludes SPV entities, excludes unrelated partners.
 * - For `comp-desire-01`: preserves Desire Energy's existing partner list from `public.companies`,
 *   excluding Desire itself, Competitors, GA Infra, GA Infra's historical partners, and SPVs.
 */
export async function resolveSelectablePartnersForPrimaryBidder(params: {
  primaryCompanyId?: string | null;
  supabaseClientOverride?: SupabaseClient | null;
  companiesOverride?: Array<Pick<PublicCompanyDbRow, 'id' | 'name' | 'type'>>;
  relationshipsOverride?: CompanyJvRelationshipDbRow[];
  registeredPrimaryBidderIds?: Set<string> | string[];
}): Promise<{
  primaryCompanyId: SupportedPrimaryBidderId | string;
  source: 'supabase_relationships' | 'supabase_companies' | 'offline_registry';
  partners: ResolvedHistoricalJvPartner[];
}> {
  let derivedRegisteredIds =
    params.registeredPrimaryBidderIds ??
    (Array.isArray(params.companiesOverride)
      ? params.companiesOverride.filter(isEligiblePrimaryBidderRow).map((c) => c.id)
      : undefined);

  const rawPrimary = String(params.primaryCompanyId || '').trim();
  if (!derivedRegisteredIds && rawPrimary && !isSupportedPrimaryBidderId(rawPrimary)) {
    const reg = await listRegisteredPrimaryBidders({
      supabaseClientOverride: params.supabaseClientOverride,
    });
    if (reg.source === 'supabase_companies') {
      derivedRegisteredIds = reg.bidders.map((b) => b.id);
    }
  }

  const validation = validatePrimaryBidderAndPartner({
    leadCompanyId: params.primaryCompanyId,
    jvMode: 'desire_alone',
    registeredPrimaryBidderIds: derivedRegisteredIds,
  });
  if (!validation.valid) {
    throw new Error(validation.error || 'Invalid primary company ID.');
  }
  const primaryId = validation.leadCompanyId;

  if (primaryId === GA_INFRA_COMPANY_ID) {
    let relRows: CompanyJvRelationshipDbRow[] | null = params.relationshipsOverride ?? null;
    let companyNameMap = new Map<string, { name: string; type: string }>();

    if (Array.isArray(params.companiesOverride)) {
      for (const c of params.companiesOverride) {
        if (c?.id) {
          companyNameMap.set(c.id, { name: c.name, type: String(c.type || 'JV Partner') });
        }
      }
    }

    if (!relRows) {
      const client = getReadOnlySupabaseClient(params.supabaseClientOverride);
      if (client) {
        try {
          const { data: relData, error: relErr } = await client
            .from('company_jv_relationships')
            .select('*')
            .eq('primary_company_id', GA_INFRA_COMPANY_ID)
            .order('id', { ascending: true });
          if (!relErr && Array.isArray(relData) && relData.length > 0) {
            relRows = relData as CompanyJvRelationshipDbRow[];
            const partnerIds = Array.from(
              new Set(relRows.map((r) => String(r.partner_company_id || '').trim()).filter(Boolean))
            );
            if (partnerIds.length > 0) {
              const { data: compData } = await client
                .from('companies')
                .select('id, name, type')
                .in('id', partnerIds);
              if (Array.isArray(compData)) {
                for (const c of compData as Array<{ id: string; name: string; type?: string | null }>) {
                  companyNameMap.set(c.id, { name: c.name, type: String(c.type || 'JV Partner') });
                }
              }
            }
          }
        } catch {
          relRows = null;
        }
      }
    }

    if (relRows && relRows.length > 0) {
      const seenPartners = new Set<string>();
      const partners: ResolvedHistoricalJvPartner[] = [];
      for (const rel of relRows) {
        const pid = String(rel.partner_company_id || '').trim();
        if (!pid || pid === GA_INFRA_COMPANY_ID || SPV_ENTITY_IDS.has(pid)) continue;
        if (seenPartners.has(pid)) continue;
        seenPartners.add(pid);

        const compMeta = companyNameMap.get(pid);
        const regFallback = GA_INFRA_JV_PARTNER_REGISTRY.find((p) => p.id === pid);
        const entityType = compMeta?.type || 'JV Partner';
        if (entityType.toLowerCase().includes('spv')) continue;

        partners.push({
          partnerId: pid,
          partnerName: compMeta?.name || regFallback?.name || pid,
          entityType,
          relationshipId: rel.id,
          jvEntityName: rel.jv_entity_name,
          projectId: rel.project_id,
          projectName: rel.project_name,
          primarySharePct:
            rel.primary_share_pct !== null && rel.primary_share_pct !== undefined
              ? Number(rel.primary_share_pct)
              : null,
          partnerSharePct:
            rel.partner_share_pct !== null && rel.partner_share_pct !== undefined
              ? Number(rel.partner_share_pct)
              : null,
          shareholdingEstablished: Boolean(rel.shareholding_established),
          executionAttribution: rel.execution_attribution,
          relationshipType: String(rel.relationship_type || 'JV_CONSORTIUM'),
          projectConcessionaireId: rel.project_concessionaire_id || null,
          sourceFile: rel.source_file,
          sourcePage: rel.source_page,
          verificationStatus: String(rel.verification_status || 'VERIFIED'),
          reviewNotes: rel.review_notes || null,
          standaloneCredentialsStatus: 'MISSING',
        });
      }
      return {
        primaryCompanyId: GA_INFRA_COMPANY_ID,
        source: 'supabase_relationships',
        partners,
      };
    }

    // Offline / test fallback strictly from verified historical registry metadata (no credentials invented)
    return {
      primaryCompanyId: GA_INFRA_COMPANY_ID,
      source: 'offline_registry',
      partners: GA_INFRA_HISTORICAL_JV_RELATIONSHIPS.filter(
        (rel) => rel.partnerCompanyId !== GA_INFRA_COMPANY_ID && !SPV_ENTITY_IDS.has(rel.partnerCompanyId)
      ).map((rel) => ({
        partnerId: rel.partnerCompanyId,
        partnerName: rel.partnerCompanyName,
        entityType: 'JV Partner',
        relationshipId: rel.relationshipId,
        jvEntityName: rel.jvEntityName,
        projectId: rel.projectId,
        projectName: rel.projectName,
        primarySharePct: rel.primarySharePct,
        partnerSharePct: rel.partnerSharePct,
        shareholdingEstablished: rel.shareholdingEstablished,
        executionAttribution: rel.executionAttribution,
        relationshipType: rel.relationshipType,
        projectConcessionaireId: rel.projectConcessionaireId,
        sourceFile: rel.sourceFile,
        sourcePage: rel.sourcePage,
        verificationStatus: rel.verificationStatus,
        reviewNotes: rel.reviewNotes || null,
        standaloneCredentialsStatus: 'MISSING',
      })),
    };
  }

  // GA-Infra-15.1: Dynamic future primary bidder (neither Desire Energy nor GA Infra)
  // First check company-scoped `company_jv_relationships`, then fall back to non-isolated JV Partners.
  if (primaryId !== DESIRE_ENERGY_COMPANY_ID) {
    const scopedRels = (params.relationshipsOverride ?? []).filter(
      (r) => String(r.primary_company_id || '').trim() === primaryId
    );
    const compNameMap = new Map<string, { name: string; type: string }>();
    for (const c of params.companiesOverride ?? []) {
      if (c?.id) compNameMap.set(c.id, { name: c.name, type: String(c.type || 'JV Partner') });
    }
    if (scopedRels.length > 0) {
      const seen = new Set<string>();
      const partners: ResolvedHistoricalJvPartner[] = [];
      for (const rel of scopedRels) {
        const pid = String(rel.partner_company_id || '').trim();
        if (!pid || pid === primaryId || SPV_ENTITY_IDS.has(pid) || seen.has(pid)) continue;
        seen.add(pid);
        const meta = compNameMap.get(pid);
        partners.push({
          partnerId: pid,
          partnerName: meta?.name || pid,
          entityType: meta?.type || 'JV Partner',
          relationshipId: rel.id,
          jvEntityName: rel.jv_entity_name,
          projectId: rel.project_id,
          projectName: rel.project_name,
          primarySharePct: rel.primary_share_pct != null ? Number(rel.primary_share_pct) : null,
          partnerSharePct: rel.partner_share_pct != null ? Number(rel.partner_share_pct) : null,
          shareholdingEstablished: Boolean(rel.shareholding_established),
          executionAttribution: rel.execution_attribution,
          relationshipType: String(rel.relationship_type || 'JV_CONSORTIUM'),
          projectConcessionaireId: rel.project_concessionaire_id || null,
          sourceFile: rel.source_file,
          sourcePage: rel.source_page,
          verificationStatus: String(rel.verification_status || 'VERIFIED'),
          reviewNotes: rel.review_notes || null,
          standaloneCredentialsStatus: 'PLATFORM_REGISTERED',
        });
      }
      return {
        primaryCompanyId: primaryId,
        source: 'supabase_relationships',
        partners,
      };
    }

    const dynamicPartners: ResolvedHistoricalJvPartner[] = (params.companiesOverride ?? [])
      .filter((c) => {
        const cid = String(c?.id || '').trim();
        const ctype = String(c?.type || '').toLowerCase();
        if (!cid || cid === primaryId || cid === DESIRE_ENERGY_COMPANY_ID) return false;
        if (GA_INFRA_ISOLATED_IDS.has(cid)) return false;
        if (ctype === 'competitor' || ctype === 'desire energy' || ctype === 'primary bidder' || ctype.includes('spv')) {
          return false;
        }
        return true;
      })
      .map((c) => ({
        partnerId: c.id,
        partnerName: c.name,
        entityType: String(c.type || 'JV Partner'),
        relationshipId: `PLATFORM:${primaryId}:${c.id}`,
        jvEntityName: '',
        projectId: '',
        projectName: '',
        primarySharePct: null,
        partnerSharePct: null,
        shareholdingEstablished: false,
        executionAttribution: 'Platform-registered JV partner',
        relationshipType: 'PLATFORM_REGISTERED',
        projectConcessionaireId: null,
        sourceFile: 'public.companies',
        sourcePage: c.id,
        verificationStatus: 'VERIFIED',
        reviewNotes: null,
        standaloneCredentialsStatus: 'PLATFORM_REGISTERED',
      }));

    return {
      primaryCompanyId: primaryId,
      source: 'supabase_companies',
      partners: dynamicPartners,
    };
  }

  // Desire Energy (`comp-desire-01`): preserve existing platform JV partner list
  let comps: Array<Pick<PublicCompanyDbRow, 'id' | 'name' | 'type'>> = params.companiesOverride ?? [];
  if (!params.companiesOverride) {
    const client = getReadOnlySupabaseClient(params.supabaseClientOverride);
    if (client) {
      try {
        const { data } = await client.from('companies').select('id, name, type').order('id', { ascending: true });
        if (Array.isArray(data)) {
          comps = data as Array<Pick<PublicCompanyDbRow, 'id' | 'name' | 'type'>>;
        }
      } catch {
        comps = [];
      }
    }
  }

  const desirePartners: ResolvedHistoricalJvPartner[] = comps
    .filter((c) => {
      const cid = String(c?.id || '').trim();
      const ctype = String(c?.type || '').toLowerCase();
      if (!cid || cid === DESIRE_ENERGY_COMPANY_ID) return false;
      if (GA_INFRA_ISOLATED_IDS.has(cid)) return false;
      if (ctype === 'competitor' || ctype === 'desire energy' || ctype.includes('spv')) return false;
      return true;
    })
    .map((c) => ({
      partnerId: c.id,
      partnerName: c.name,
      entityType: String(c.type || 'JV Partner'),
      relationshipId: `PLATFORM:${c.id}`,
      jvEntityName: '',
      projectId: '',
      projectName: '',
      primarySharePct: null,
      partnerSharePct: null,
      shareholdingEstablished: false,
      executionAttribution: 'Platform-registered JV partner',
      relationshipType: 'PLATFORM_REGISTERED',
      projectConcessionaireId: null,
      sourceFile: 'public.companies',
      sourcePage: c.id,
      verificationStatus: 'VERIFIED',
      reviewNotes: null,
      standaloneCredentialsStatus: 'PLATFORM_REGISTERED',
    }));

  return {
    primaryCompanyId: DESIRE_ENERGY_COMPANY_ID,
    source: 'supabase_companies',
    partners: desirePartners,
  };
}

/**
 * Authoritative runtime server-side knowledge adapter loader for a validated
 * primary bidder + optional JV partner.
 *
 * - For `comp-desire-01` alone: preserves `defaultCompanyKnowledgeAdapter` (`DESIRE_ENERGY_MASTER`).
 * - For `comp-desire-01` + partner: loads partner from Supabase `public.companies` while preserving Desire master.
 * - For `comp-ga-infra-01` (alone or + partner): loads GA Infra (and partner if selected) directly from
 *   Supabase `public.companies`. NEVER falls back to Desire Energy credentials!
 */
export async function resolvePrimaryBidderKnowledgeAdapter(params: {
  leadCompanyId?: string | null;
  jvPartnerId?: string | null;
  supabaseClientOverride?: SupabaseClient | null;
  registeredPrimaryBidderIds?: Set<string> | string[];
  companiesOverride?: PublicCompanyDbRow[];
}): Promise<{
  leadCompanyId: SupportedPrimaryBidderId | string;
  jvPartnerId?: string;
  adapter: CompanyKnowledgeSourceAdapter;
}> {
  let derivedRegisteredIds =
    params.registeredPrimaryBidderIds ??
    (Array.isArray(params.companiesOverride)
      ? params.companiesOverride.filter(isEligiblePrimaryBidderRow).map((c) => c.id)
      : undefined);

  const rawLead = String(params.leadCompanyId || '').trim();
  if (!derivedRegisteredIds && rawLead && !isSupportedPrimaryBidderId(rawLead)) {
    const reg = await listRegisteredPrimaryBidders({
      supabaseClientOverride: params.supabaseClientOverride,
    });
    if (reg.source === 'supabase_companies') {
      derivedRegisteredIds = reg.bidders.map((b) => b.id);
    }
  }

  const validation = validatePrimaryBidderAndPartner({
    leadCompanyId: params.leadCompanyId,
    jvMode: params.jvPartnerId ? 'with_jv' : 'desire_alone',
    jvPartnerId: params.jvPartnerId,
    registeredPrimaryBidderIds: derivedRegisteredIds,
  });
  if (!validation.valid) {
    throw new Error(validation.error || 'Invalid primary bidder or JV partner configuration.');
  }

  const leadCompanyId = validation.leadCompanyId;
  const jvPartnerId = validation.jvPartnerId;

  // Desire Energy standalone: preserve authoritative `defaultCompanyKnowledgeAdapter`
  // until live Supabase `comp-desire-01` row parity is explicitly verified (GA-Infra-15.1 §2B).
  if (leadCompanyId === DESIRE_ENERGY_COMPANY_ID && !jvPartnerId) {
    return {
      leadCompanyId,
      adapter: defaultCompanyKnowledgeAdapter,
    };
  }

  // Strict company-ID scoping: load ONLY the selected primary bidder (+ selected JV partner if permitted)
  const idsToLoad = jvPartnerId ? [leadCompanyId, jvPartnerId] : [leadCompanyId];
  const allowedIdSet = new Set(idsToLoad);

  if (Array.isArray(params.companiesOverride)) {
    const scopedRows = params.companiesOverride.filter((r) => r && allowedIdSet.has(String(r.id || '').trim()));
    return {
      leadCompanyId,
      jvPartnerId,
      adapter: new ReadOnlyPublicCompaniesAdapter(scopedRows, defaultCompanyKnowledgeAdapter),
    };
  }

  const adapter = await loadReadOnlyPublicCompaniesAdapter(idsToLoad, {
    supabaseClientOverride: params.supabaseClientOverride,
  });

  return {
    leadCompanyId,
    jvPartnerId,
    adapter,
  };
}
