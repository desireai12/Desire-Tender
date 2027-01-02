import {
  GovtTenderResult,
  cleanSectorFromTitle,
  detectAccessDeniedInHtml,
  detectCaptchaInHtml,
} from './gepnic-crawler';
import {
  CrawlOptions,
  PortalExecutionStatus,
  PortalScanResult,
  ScrapedTenderRecord,
} from './scraper/types';

export const SHPP_BASE_URL = 'https://shpp.rajasthan.gov.in';
export const SHPP_SEARCH_PAGE_URL = `${SHPP_BASE_URL}/latest-bids-search`;
export const SHPP_PUBLISHED_TENDERS_ENDPOINT = `${SHPP_BASE_URL}/data/tenderuploadservice/api/v1/alltenders/publishedTenders`;
export const SHPP_BID_DETAIL_ENDPOINT = `${SHPP_BASE_URL}/data/spppreport/api/v1/getbiddetails`;

/**
 * Rajasthan SHPP publishedTenders pagination defaults.
 * Live API investigation established that pageNumber >= 1 returns 0 records
 * while pageNumber: 0 honours large pageSize values (up to 500) in a single call.
 */
export const SHPP_DEFAULT_PAGE_SIZE = 400;
export const SHPP_MAX_PAGE_SIZE = 500;
export const SHPP_DEFAULT_MAX_PAGES = 1;

export interface ShppRawTender {
  tenderCode?: string | null;
  tenderRef?: string | null;
  bidCode?: string | null;
  bidKey?: string | number | null;
  titleName?: string | null;
  bidTitle?: string | null;
  departmentName?: string | null;
  deptName?: string | null;
  officeName?: string | null;
  officeAddress?: string | null;
  bidAmount?: string | number | null;
  estimatedAmount?: string | number | null;
  publishedDate?: string | null;
  bidPublishDate?: string | null;
  bidSubmissionEndDate?: string | null;
  bidOpeningDate?: string | null;
  procurementType?: string | null;
  procurementMethodValue?: string | null;
  isRFP?: string | null;
  status?: string | number | null;
}

export interface ShppCrawlOptions extends CrawlOptions {
  pageSize?: number;
  maxPages?: number;
  fetchBidDetails?: boolean;
}

function parseRetryAfterMs(headerVal: string | null, capMs: number = 4000): number | null {
  if (!headerVal) return null;
  const seconds = Number(headerVal.trim());
  if (!isNaN(seconds) && seconds >= 0) return Math.min(seconds * 1000, capMs);
  const dateMs = Date.parse(headerVal);
  if (!isNaN(dateMs)) {
    const diff = dateMs - Date.now();
    return diff > 0 ? Math.min(diff, capMs) : 0;
  }
  return null;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function fetchShppWithRetry(
  url: string,
  init: RequestInit,
  config: {
    timeoutMs: number;
    maxRetries: number;
    signal?: AbortSignal;
    fetchFn: typeof fetch;
  }
): Promise<{ response: Response; retriesUsed: number }> {
  let retriesUsed = 0;
  let lastError: any = null;

  for (let attempt = 0; attempt <= config.maxRetries; attempt++) {
    if (config.signal?.aborted) {
      throw Object.assign(new Error('SHPP portal deadline reached'), { name: 'AbortError', code: 'PORTAL_TIMEOUT' });
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.timeoutMs);
    const onParentAbort = () => controller.abort();
    config.signal?.addEventListener('abort', onParentAbort, { once: true });

    try {
      const response = await config.fetchFn(url, { ...init, signal: controller.signal });
      clearTimeout(timer);
      config.signal?.removeEventListener('abort', onParentAbort);

      const isTransient = [429, 500, 502, 503, 504].includes(response.status);
      if (isTransient && attempt < config.maxRetries) {
        retriesUsed++;
        const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'), 4000);
        const backoffMs =
          retryAfterMs !== null
            ? retryAfterMs
            : Math.min(4000, 500 * Math.pow(2, attempt) + Math.floor(Math.random() * 250));
        await sleep(backoffMs, config.signal);
        continue;
      }

      return { response, retriesUsed };
    } catch (err: any) {
      clearTimeout(timer);
      config.signal?.removeEventListener('abort', onParentAbort);
      lastError = err;

      if (config.signal?.aborted) {
        throw Object.assign(new Error('SHPP portal deadline reached'), { name: 'AbortError', code: 'PORTAL_TIMEOUT' });
      }

      if (attempt < config.maxRetries) {
        retriesUsed++;
        const backoffMs = Math.min(4000, 500 * Math.pow(2, attempt) + Math.floor(Math.random() * 250));
        await sleep(backoffMs, config.signal);
        continue;
      }
      throw lastError;
    }
  }

  throw lastError || new Error('SHPP request failed');
}

/**
 * Generates a deterministic, URL-safe, <=95-char tender ID from SHPP tenderCode/tenderRef/bidCode.
 */
export function normalizeShppTenderId(raw: ShppRawTender): string | null {
  const ref = String(raw.tenderCode || raw.tenderRef || raw.bidCode || raw.bidKey || '').trim();
  if (!ref) return null;
  const sanitized = ref.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
  if (!sanitized) return null;
  return `SHPP_${sanitized}`.slice(0, 95);
}

/**
 * Builds the official SHPP public tender detail URL when bidKey is available,
 * otherwise returns the SHPP latest bids search page.
 */
export function buildShppDetailUrl(raw: ShppRawTender): string {
  if (raw.bidKey !== undefined && raw.bidKey !== null && String(raw.bidKey).trim() !== '') {
    const encodedKey = Buffer.from(String(raw.bidKey).trim(), 'utf8').toString('base64');
    return `${SHPP_BASE_URL}/bid-detail/${encodeURIComponent(encodedKey)}`;
  }
  return SHPP_SEARCH_PAGE_URL;
}

/**
 * Parses SHPP bidAmount (in absolute INR) into { amountInr, valueCr, valueStatus }.
 */
export function parseShppAmount(rawAmount: string | number | null | undefined): {
  amountInr: number | null;
  valueCr: number | null;
  valueStatus: 'extracted' | 'unknown';
} {
  if (rawAmount === null || rawAmount === undefined) {
    return { amountInr: null, valueCr: null, valueStatus: 'unknown' };
  }
  const cleaned = String(rawAmount).replace(/,/g, '').replace(/₹/g, '').trim();
  if (!cleaned) return { amountInr: null, valueCr: null, valueStatus: 'unknown' };
  const num = parseFloat(cleaned);
  if (isNaN(num) || num <= 0) {
    return { amountInr: null, valueCr: null, valueStatus: 'unknown' };
  }
  const valueCr = Math.round((num / 10000000.0) * 100) / 100;
  return { amountInr: Math.round(num), valueCr, valueStatus: 'extracted' };
}

function matchesAnyKeyword(haystack: string, keywords: string[]): string | null {
  if (!keywords || keywords.length === 0) return 'All';
  const upper = haystack.toUpperCase();
  for (const kw of keywords) {
    const parts = kw.toUpperCase().split(/\s+OR\s+/i).map((p) => p.trim()).filter(Boolean);
    if (parts.some((p) => upper.includes(p))) {
      return kw;
    }
  }
  return null;
}

function normalizeShppSourceStatus(rawStatus: string | number | null | undefined): string {
  const s = String(rawStatus ?? '').trim().toLowerCase();
  if (s.includes('cancel')) return 'Cancelled';
  if (s.includes('close') || s.includes('award')) return 'Closed';
  // SHPP numeric code "143" represents Published / Active
  return 'Live';
}

/**
 * Dedicated Rajasthan SHPP (Single Holistic Procurement Portal) adapter.
 * Queries the official public paginated JSON API:
 *   POST https://shpp.rajasthan.gov.in/data/tenderuploadservice/api/v1/alltenders/publishedTenders
 * Optionally enriches missing amounts via:
 *   POST https://shpp.rajasthan.gov.in/data/spppreport/api/v1/getbiddetails
 */
export async function crawlRajasthanShppPortalDetailed(
  keywords: string[] = ['Water Supply', 'Solar', 'STP or treatment', 'Turnkey', 'Augmentation', 'JJM'],
  options: ShppCrawlOptions = {}
): Promise<PortalScanResult> {
  const startedAtDate = new Date();
  const startTime = Date.now();

  const minValueCr = options.minValueCr ?? 0.0;
  const pageSize = Math.max(1, Math.min(options.pageSize ?? SHPP_DEFAULT_PAGE_SIZE, SHPP_MAX_PAGE_SIZE));
  const maxPages = Math.max(1, Math.min(options.maxPages ?? SHPP_DEFAULT_MAX_PAGES, 20));
  const portalTimeoutMs = options.portalTimeoutMs ?? 18000;
  const requestTimeoutMs = options.requestTimeoutMs ?? 8000;
  const detailTimeoutMs = options.detailTimeoutMs ?? 4000;
  const maxRetries = options.maxRetries ?? 1;
  const preserveUnknownValue = options.preserveUnknownValue ?? true;
  const fetchBidDetails = options.fetchBidDetails ?? true;
  const fetchFn = options.fetchFn ?? fetch;

  const discovered: ScrapedTenderRecord[] = [];
  const seenIds = new Set<string>();

  const portalController = new AbortController();
  const portalTimer = setTimeout(() => portalController.abort(), portalTimeoutMs);
  const onExternalAbort = () => portalController.abort();
  options.signal?.addEventListener('abort', onExternalAbort, { once: true });

  const headers: Record<string, string> = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    'Accept': 'application/json, text/plain, */*',
    'Content-Type': 'application/json',
    'Origin': SHPP_BASE_URL,
    'Referer': SHPP_SEARCH_PAGE_URL,
  };

  let lastHttpStatus: number | null = null;
  let lastContentType: string | null = null;
  let captchaDetected = false;
  let detailFetchFailures = 0;
  let recordsFilteredOut = 0;
  let totalRetries = 0;
  let pagesFetched = 0;
  let totalItemsReceived = 0;
  let reportedTotalRecords = 0;
  let hitRecordCap = false;
  let terminalStatus: PortalExecutionStatus | null = null;
  let errorCode: string | null = null;
  let errorMessage: string | null = null;
  let partialResult = false;

  const maxTotalRecords =
    options.maxPerKw !== undefined && options.maxPerKw > 0 && keywords.length > 0
      ? Math.max(options.maxPerKw * keywords.length, 15)
      : Number.POSITIVE_INFINITY;

  try {
    for (let pageNumber = 0; pageNumber < maxPages; pageNumber++) {
      if (portalController.signal.aborted) {
        partialResult = discovered.length > 0;
        terminalStatus = discovered.length > 0 ? 'success' : 'timeout';
        errorCode = 'PORTAL_TIMEOUT';
        errorMessage = `SHPP deadline (${portalTimeoutMs}ms) reached after ${pagesFetched} page(s)`;
        break;
      }

      const { response, retriesUsed } = await fetchShppWithRetry(
        SHPP_PUBLISHED_TENDERS_ENDPOINT,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ pageNumber, pageSize }),
          cache: 'no-store',
        },
        { timeoutMs: requestTimeoutMs, maxRetries, signal: portalController.signal, fetchFn }
      );
      totalRetries += retriesUsed;
      lastHttpStatus = response.status;
      lastContentType = response.headers.get('content-type');

      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          terminalStatus = 'blocked_access';
          errorCode = `HTTP_${response.status}`;
          errorMessage = `SHPP API returned HTTP ${response.status} (Access Denied)`;
        } else {
          terminalStatus = discovered.length > 0 ? 'success' : 'http_error';
          partialResult = discovered.length > 0;
          errorCode = `HTTP_${response.status}`;
          errorMessage = `SHPP publishedTenders returned HTTP ${response.status} on page ${pageNumber}`;
        }
        break;
      }

      const rawText = await response.text();
      if (!rawText || rawText.trim().length < 2) {
        terminalStatus = discovered.length > 0 ? 'success' : 'http_error';
        partialResult = discovered.length > 0;
        errorCode = 'EMPTY_RESPONSE';
        errorMessage = `SHPP returned empty body on page ${pageNumber}`;
        break;
      }

      if (detectCaptchaInHtml(rawText)) {
        captchaDetected = true;
        terminalStatus = 'blocked_captcha';
        errorCode = 'CAPTCHA_REQUIRED';
        errorMessage = 'SHPP returned a CAPTCHA challenge';
        break;
      }

      if (detectAccessDeniedInHtml(rawText) && !rawText.trim().startsWith('{')) {
        terminalStatus = 'blocked_access';
        errorCode = 'ACCESS_DENIED_HTML';
        errorMessage = 'SHPP returned an access-denied page';
        break;
      }

      let payload: any;
      try {
        payload = JSON.parse(rawText);
      } catch {
        terminalStatus = discovered.length > 0 ? 'success' : 'selector_mismatch';
        partialResult = discovered.length > 0;
        errorCode = 'INVALID_JSON_RESPONSE';
        errorMessage = `SHPP returned non-JSON payload (content-type: ${lastContentType || 'unknown'})`;
        break;
      }

      const resultObj = payload?.result;
      const items: ShppRawTender[] = Array.isArray(resultObj?.publishedTenders)
        ? resultObj.publishedTenders
        : [];
      const totalAvailable = Number(resultObj?.combinedRecordCount ?? resultObj?.shppRecordCount ?? items.length);
      if (Number.isFinite(totalAvailable) && totalAvailable > reportedTotalRecords) {
        reportedTotalRecords = totalAvailable;
      }
      totalItemsReceived += items.length;

      pagesFetched++;

      for (const raw of items) {
        if (portalController.signal.aborted) {
          partialResult = discovered.length > 0;
          break;
        }

        const tenderId = normalizeShppTenderId(raw);
        if (!tenderId || seenIds.has(tenderId)) continue;

        const title = String(raw.titleName || raw.bidTitle || '').replace(/\s+/g, ' ').trim();
        if (!title) continue;

        const deptName = String(raw.departmentName || raw.deptName || 'Rajasthan State Department').replace(/\s+/g, ' ').trim();
        const officeName = String(raw.officeName || '').replace(/\s+/g, ' ').trim();
        const officeAddress = String(raw.officeAddress || '').replace(/\s+/g, ' ').trim();
        const procType = String(raw.procurementType || 'Works').trim();

        const haystack = `${title} ${deptName} ${officeName} ${procType}`;
        const matchedKw = matchesAnyKeyword(haystack, keywords);
        if (!matchedKw) {
          recordsFilteredOut++;
          continue;
        }

        let { amountInr, valueCr, valueStatus } = parseShppAmount(raw.bidAmount ?? raw.estimatedAmount);
        let detailFetchStatus: 'ok' | 'failed' | 'skipped' = 'skipped';
        let dueDate = String(raw.bidSubmissionEndDate || '').trim();
        let publishDate = String(raw.publishedDate || raw.bidPublishDate || '').trim();

        // Optional detail enrichment when bidKey is present and amount or deadline is missing
        if (
          fetchBidDetails &&
          raw.bidKey !== undefined &&
          raw.bidKey !== null &&
          (valueCr === null || !dueDate) &&
          !portalController.signal.aborted
        ) {
          try {
            const { response: detRes } = await fetchShppWithRetry(
              SHPP_BID_DETAIL_ENDPOINT,
              {
                method: 'POST',
                headers,
                body: JSON.stringify({ bidKey: raw.bidKey }),
                cache: 'no-store',
              },
              { timeoutMs: detailTimeoutMs, maxRetries: 0, signal: portalController.signal, fetchFn }
            );
            if (detRes.ok) {
              const detJson = await detRes.json().catch(() => null);
              const det = detJson?.result;
              if (det && typeof det === 'object') {
                detailFetchStatus = 'ok';
                if (valueCr === null) {
                  const parsedDetAmt = parseShppAmount(det.bidAmount ?? det.amount ?? det.estimatedAmount);
                  if (parsedDetAmt.valueCr !== null) {
                    amountInr = parsedDetAmt.amountInr;
                    valueCr = parsedDetAmt.valueCr;
                    valueStatus = 'extracted';
                  }
                }
                if (!dueDate && det.bidSubmissionEndDate) {
                  dueDate = String(det.bidSubmissionEndDate).trim();
                }
                if (!publishDate && det.bidPublishDate) {
                  publishDate = String(det.bidPublishDate).trim();
                }
              } else {
                detailFetchStatus = 'failed';
                detailFetchFailures++;
              }
            } else {
              detailFetchStatus = 'failed';
              detailFetchFailures++;
            }
          } catch {
            detailFetchStatus = 'failed';
            detailFetchFailures++;
          }
        }

        const meetsThreshold =
          minValueCr <= 0.01 ||
          (valueCr !== null && valueCr >= minValueCr) ||
          (valueCr === null && preserveUnknownValue);

        if (!meetsThreshold) {
          recordsFilteredOut++;
          continue;
        }

        const officialRef = String(raw.tenderRef || raw.tenderCode || raw.bidCode || tenderId).trim();
        const detailUrl = buildShppDetailUrl(raw);
        const sourceStatus = normalizeShppSourceStatus(raw.status);
        const fullDepartment = officeName ? `${deptName} || ${officeName}` : deptName;

        seenIds.add(tenderId);
        discovered.push({
          id: `shpp-${tenderId}`,
          sr_no: String(discovered.length + 1),
          tender_id: tenderId,
          title,
          location: officeAddress || 'Rajasthan',
          state: 'Rajasthan',
          raw_state: 'Rajasthan',
          amount_inr: amountInr,
          value_cr: valueCr,
          value_status: valueStatus,
          detail_fetch_status: detailFetchStatus,
          pre_bid_date: publishDate,
          due_date: dueDate,
          department: fullDepartment,
          type_of_work: `${procType} (${matchedKw})`,
          sector: cleanSectorFromTitle(title, `${procType} ${matchedKw}`),
          status: sourceStatus,
          raw_status: sourceStatus,
          document_link: SHPP_SEARCH_PAGE_URL,
          detail_url: detailUrl,
          summary_sheet: '',
          bidders: [],
          bidders_count: 0,
          l1_price_info: officialRef,
          remarks: `Live ingested from Rajasthan SHPP (${officialRef}) for keyword '${matchedKw}'`,
        });

        if (discovered.length >= maxTotalRecords) {
          hitRecordCap = true;
          break;
        }
      }

      if (discovered.length >= maxTotalRecords) {
        hitRecordCap = true;
        break;
      }
      if (items.length === 0 || items.length < pageSize || totalItemsReceived >= reportedTotalRecords) break;
    }

    // Do not report a partial response as complete when the server returned fewer records
    // than its reported combinedRecordCount / shppRecordCount.
    if (
      !terminalStatus &&
      !hitRecordCap &&
      reportedTotalRecords > 0 &&
      totalItemsReceived < reportedTotalRecords
    ) {
      partialResult = true;
      errorCode = errorCode || 'PARTIAL_COVERAGE';
      errorMessage =
        errorMessage ||
        `SHPP returned ${totalItemsReceived} of ${reportedTotalRecords} reported records (pageSize=${pageSize}, maxPages=${maxPages})`;
    }
  } catch (err: any) {
    const isAbort =
      portalController.signal.aborted || err?.name === 'AbortError' || err?.code === 'PORTAL_TIMEOUT';
    partialResult = discovered.length > 0;
    terminalStatus = discovered.length > 0 ? 'success' : isAbort ? 'timeout' : 'network_error';
    errorCode = isAbort ? 'PORTAL_TIMEOUT' : err?.cause?.code || err?.code || 'NETWORK_ERROR';
    errorMessage = err?.message || String(err);
  } finally {
    clearTimeout(portalTimer);
    options.signal?.removeEventListener('abort', onExternalAbort);
  }

  const finalStatus: PortalExecutionStatus =
    terminalStatus || (discovered.length > 0 ? 'success' : 'empty');

  return {
    portalId: 'rajasthan-shpp',
    portalName: 'Rajasthan',
    portalUrl: `${SHPP_BASE_URL}/`,
    status: finalStatus,
    httpStatus: lastHttpStatus,
    formFound: true, // JSON REST API (no HTML form dependency)
    captchaDetected,
    contentType: lastContentType,
    keywordsAttempted: keywords.length,
    recordsFound: discovered.length,
    detailFetchFailures,
    recordsFilteredOut,
    retryCount: totalRetries,
    durationMs: Date.now() - startTime,
    startedAt: startedAtDate.toISOString(),
    completedAt: new Date().toISOString(),
    errorCode,
    errorMessage,
    partialResult,
    tenders: discovered,
  };
}

/**
 * Backward-compatible wrapper returning only the scraped tender array.
 */
export async function crawlRajasthanShppPortal(
  keywords: string[] = ['Water Supply', 'Solar', 'STP or treatment', 'Turnkey', 'Augmentation', 'JJM'],
  minValueCr: number = 0.0,
  maxPerKw: number = 10
): Promise<GovtTenderResult[]> {
  const res = await crawlRajasthanShppPortalDetailed(keywords, { minValueCr, maxPerKw });
  return res.tenders;
}
