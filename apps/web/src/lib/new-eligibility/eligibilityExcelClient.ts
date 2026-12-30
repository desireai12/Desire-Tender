/**
 * Pure, testable client-side helper for requesting Eligibility Excel (.xlsx) exports.
 *
 * Security & size invariants:
 * - When `durableJobId` is present, sends ONLY lightweight durable lookup fields
 *   (`job_id`, `active_analysis_option`, `selected_jv_partner_id`) — never `report`,
 *   `perspective`, or untrusted `selected_jv_partner_summary`.
 * - Never falls back to uploading `{ report, perspective }` when a durable lookup
 *   returns 401, 403, 404, 409, 500, or any other non-success response.
 * - Uses the legacy direct-payload path ONLY when `durableJobId` is empty.
 */

export interface ClientExcelExportRequestParams {
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
  durableJobId: string;
  activeAnalysisOption: 'desire' | 'jv' | 'combined';
  selectedJvPartnerId?: string;
  report: Record<string, any>;
  perspective: Record<string, any>;
  fetchImpl?: typeof fetch;
  maxDirectExportBytes?: number;
}

export type ClientExcelExportResponse =
  | {
      ok: true;
      blob: Blob;
      downloadFilename: string;
      usedDurableLookup: boolean;
    }
  | {
      ok: false;
      httpStatus: number | null;
      errorMessage: string;
      usedDurableLookup: boolean;
    };

export const DEFAULT_MAX_DIRECT_EXCEL_EXPORT_BYTES = 3.8 * 1024 * 1024;

export async function requestEligibilityExcelExport(
  params: ClientExcelExportRequestParams
): Promise<ClientExcelExportResponse> {
  const fetchFn = params.fetchImpl || fetch;
  const cleanJobId = String(params.durableJobId || '').trim();
  const requestHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(params.authHeaders || {}),
  };

  let response: Response;
  const usedDurableLookup = cleanJobId.length > 0;

  if (usedDurableLookup) {
    response = await fetchFn(`${params.apiBaseUrl}/tender/export-excel`, {
      method: 'POST',
      credentials: 'include',
      headers: requestHeaders,
      body: JSON.stringify({
        job_id: cleanJobId,
        active_analysis_option: params.activeAnalysisOption,
        selected_jv_partner_id: String(params.selectedJvPartnerId || '').trim() || undefined,
      }),
    });
  } else {
    const directBody = JSON.stringify({
      report: params.report,
      perspective: params.perspective,
    });
    const maxBytes = params.maxDirectExportBytes ?? DEFAULT_MAX_DIRECT_EXCEL_EXPORT_BYTES;
    const directSize =
      typeof Blob !== 'undefined' ? new Blob([directBody]).size : Buffer.byteLength(directBody, 'utf8');
    if (directSize > maxBytes) {
      return {
        ok: false,
        httpStatus: 413,
        errorMessage:
          'This assessment is too large for direct browser upload export and has no persisted job_id. Please re-open the completed durable assessment to export.',
        usedDurableLookup: false,
      };
    }
    response = await fetchFn(`${params.apiBaseUrl}/tender/export-excel`, {
      method: 'POST',
      credentials: 'include',
      headers: requestHeaders,
      body: directBody,
    });
  }

  if (!response.ok) {
    let errMessage = `Excel export failed (HTTP ${response.status}).`;
    try {
      const errJson = await response.json();
      if (errJson && typeof errJson === 'object' && typeof errJson.message === 'string' && errJson.message.trim()) {
        errMessage = errJson.message.trim();
      }
    } catch {
      // Non-JSON error body: retain safe HTTP status message without retrying
    }
    return {
      ok: false,
      httpStatus: response.status,
      errorMessage: errMessage,
      usedDurableLookup,
    };
  }

  const blob = await response.blob();
  const disposition = response.headers?.get?.('Content-Disposition') || '';
  const filenameMatch = disposition.match(/filename="?([^"]+)"?/i);
  const fallbackSlug = String(params.report?.filename || params.report?.tender_title || 'Tender')
    .replace(/\.pdf$/i, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .slice(0, 64);
  const downloadFilename = filenameMatch?.[1] || `${fallbackSlug || 'Tender'}_Eligibility_Result.xlsx`;

  return {
    ok: true,
    blob,
    downloadFilename,
    usedDurableLookup,
  };
}
