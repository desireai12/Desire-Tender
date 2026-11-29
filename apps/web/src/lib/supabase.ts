import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { getPreviewDatabaseIsolationBlock } from './new-eligibility/databaseEnvironmentGuard';

export interface SupabaseRuntimeResolution {
  supabaseUrl: string;
  supabaseKey: string;
  isSupabaseConfigured: boolean;
  isPreviewDatabaseBlocked: boolean;
  previewBlockReason: string | null;
  supabase: SupabaseClient | null;
}

/**
 * Resolves the shared Supabase client with Option B Preview DB isolation:
 * - Preserves Production (`VERCEL_ENV === 'production'` / `NEXT_PUBLIC_VERCEL_ENV === 'production'`) unchanged.
 * - In Preview or non-Production runtimes (both server and browser), fails closed (`supabase = null`)
 *   whenever the configured target is Production (`udwjptggvaavoemuvjbm`), an unidentified remote host,
 *   or unconfigured, permitting only explicitly verified local or staging Supabase targets.
 */
export function resolveSupabaseRuntimeConfig(overrides?: {
  supabaseUrl?: string;
  supabaseKey?: string;
  vercelEnv?: string;
  isBrowser?: boolean;
}): SupabaseRuntimeResolution {
  // Access NEXT_PUBLIC_* literally so Next.js client bundler inlines values into browser bundles
  const publicUrl = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim();
  const serverUrl = (typeof process !== 'undefined' && process.env ? process.env.SUPABASE_URL || '' : '').trim();
  const rawUrl = (overrides?.supabaseUrl !== undefined ? overrides.supabaseUrl : serverUrl || publicUrl).trim();

  const publicAnonKey = (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '').trim();
  const serverServiceKey = (
    typeof process !== 'undefined' && process.env
      ? process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_KEY || process.env.SUPABASE_ANON_KEY || ''
      : ''
  ).trim();
  const rawKey = (
    overrides?.supabaseKey !== undefined ? overrides.supabaseKey : serverServiceKey || publicAnonKey
  )
    .replace(/[\r\n\t\s]/g, '')
    .trim();

  const publicVercelEnv = (process.env.NEXT_PUBLIC_VERCEL_ENV || '').trim();
  const serverVercelEnv = (typeof process !== 'undefined' && process.env ? process.env.VERCEL_ENV || '' : '').trim();
  const effectiveVercelEnv = (
    overrides?.vercelEnv !== undefined ? overrides.vercelEnv : serverVercelEnv || publicVercelEnv
  ).trim();

  const isBrowserRuntime =
    overrides?.isBrowser !== undefined ? overrides.isBrowser : typeof window !== 'undefined';

  if (rawUrl) {
    const isolation = getPreviewDatabaseIsolationBlock({
      customUrl: rawUrl,
      vercelEnv: effectiveVercelEnv,
      isBrowser: isBrowserRuntime,
    });
    if (isolation.blocked) {
      return {
        supabaseUrl: '',
        supabaseKey: '',
        isSupabaseConfigured: false,
        isPreviewDatabaseBlocked: true,
        previewBlockReason: isolation.reason,
        supabase: null,
      };
    }
  }

  const configured = Boolean(rawUrl && rawKey);
  return {
    supabaseUrl: rawUrl,
    supabaseKey: rawKey,
    isSupabaseConfigured: configured,
    isPreviewDatabaseBlocked: false,
    previewBlockReason: null,
    supabase: configured ? createClient(rawUrl, rawKey) : null,
  };
}

const initialConfig = resolveSupabaseRuntimeConfig();

export const supabaseUrl = initialConfig.supabaseUrl;
export const supabaseKey = initialConfig.supabaseKey;
export const isSupabaseConfigured = initialConfig.isSupabaseConfigured;
export const isPreviewDatabaseBlocked = initialConfig.isPreviewDatabaseBlocked;
export const previewBlockReason = initialConfig.previewBlockReason;
export const supabase = initialConfig.supabase;
