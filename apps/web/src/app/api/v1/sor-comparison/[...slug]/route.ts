import { handleSorComparisonRoute } from '@/lib/boq-sor-comparison/api/route';
import { getPreviewDatabaseIsolationBlock } from '@/lib/new-eligibility/databaseEnvironmentGuard';

function enforcePreviewIsolationForSorSlug() {
  const supabaseUrl = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim();
  const isolation = getPreviewDatabaseIsolationBlock({ customUrl: supabaseUrl });
  if (isolation.blocked) {
    return Response.json(
      {
        status: 'error',
        error: 'PREVIEW_DB_ISOLATION_BLOCKED',
        message: `BOQ/SOR database access blocked in ${isolation.runtimeEnv} mode: ${isolation.reason}`,
      },
      { status: 503 },
    );
  }
  return null;
}

export async function GET(req: Request) {
  const blockedRes = enforcePreviewIsolationForSorSlug();
  if (blockedRes) return blockedRes;
  return handleSorComparisonRoute(req, {
    supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL || '',
    serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY || '',
  });
}

export async function POST(req: Request) {
  const blockedRes = enforcePreviewIsolationForSorSlug();
  if (blockedRes) return blockedRes;
  return handleSorComparisonRoute(req, {
    supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL || '',
    serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY || '',
  });
}
