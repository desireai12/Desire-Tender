import {
  GovtTenderResult,
  cleanSectorFromTitle,
  detectAccessDeniedInHtml,
  detectCaptchaInHtml,
  extractAllCookies,
  mergeCookieStrings,
} from './gepnic-crawler';
import {
  CrawlOptions,
  PortalExecutionStatus,
  PortalScanResult,
  ScrapedTenderRecord,
} from './scraper/types';

async function fetchWithTimeout(
  url: string,
  options: RequestInit,
  timeoutMs: number,
  parentSignal?: AbortSignal,
  fetchFn: typeof fetch = fetch
): Promise<Response> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  const onParentAbort = () => controller.abort();
  parentSignal?.addEventListener('abort', onParentAbort, { once: true });

  try {
    return await fetchFn(url, {
      ...options,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeoutId);
    parentSignal?.removeEventListener('abort', onParentAbort);
  }
}

export async function crawlTelanganaPortalDetailed(
  keywords: string[] = ['Solar', 'STP or treatment', 'Water Supply'],
  options: CrawlOptions = {}
): Promise<PortalScanResult> {
  const startedAtDate = new Date();
  const startTime = Date.now();
  const portalUrl = 'https://tender.telangana.gov.in';

  const minValueCr = options.minValueCr ?? 0.0;
  const maxPerKw = options.maxPerKw ?? 5;
  const portalTimeoutMs = options.portalTimeoutMs ?? 18000;
  const requestTimeoutMs = options.requestTimeoutMs ?? 7000;
  const detailTimeoutMs = options.detailTimeoutMs ?? 3500;
  const maxRetries = options.maxRetries ?? 1;
  const preserveUnknownValue = options.preserveUnknownValue ?? true;
  const fetchFn = options.fetchFn ?? fetch;

  const discovered: ScrapedTenderRecord[] = [];
  const seenIds = new Set<string>();

  const portalController = new AbortController();
  const portalTimer = setTimeout(() => portalController.abort(), portalTimeoutMs);
  const onExternalAbort = () => portalController.abort();
  options.signal?.addEventListener('abort', onExternalAbort, { once: true });

  const browserHeaders: Record<string, string> = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  };

  let lastHttpStatus: number | null = null;
  let lastContentType: string | null = null;
  let formFound: boolean | null = null;
  let captchaDetected = false;
  let detailFetchFailures = 0;
  let recordsFilteredOut = 0;
  let retryCount = 0;
  let terminalStatus: PortalExecutionStatus | null = null;
  let errorCode: string | null = null;
  let errorMessage: string | null = null;
  let partialResult = false;

  const currentYear = new Date().getFullYear();

  try {
    // 1. Fetch landing page with bounded retry on transient 5xx
    let initRes: Response | null = null;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      initRes = await fetchWithTimeout(
        portalUrl,
        { headers: browserHeaders, cache: 'no-store' },
        requestTimeoutMs,
        portalController.signal,
        fetchFn
      );
      lastHttpStatus = initRes.status;
      lastContentType = initRes.headers.get('content-type');
      if ([429, 500, 502, 503, 504].includes(initRes.status) && attempt < maxRetries) {
        retryCount++;
        await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
        continue;
      }
      break;
    }

    if (!initRes || !initRes.ok) {
      const code = initRes ? `HTTP_${initRes.status}` : 'NO_RESPONSE';
      terminalStatus = initRes && (initRes.status === 401 || initRes.status === 403) ? 'blocked_access' : 'http_error';
      errorCode = code;
      errorMessage = `Telangana landing page failed (${code})`;
    } else {
      const initCookies = extractAllCookies(initRes);
      const initHtml = await initRes.text();

      if (!initHtml || initHtml.trim().length < 50) {
        terminalStatus = 'http_error';
        errorCode = 'EMPTY_RESPONSE';
        errorMessage = 'Telangana landing page returned empty HTML';
      } else if (detectAccessDeniedInHtml(initHtml)) {
        terminalStatus = 'blocked_access';
        errorCode = 'ACCESS_DENIED_HTML';
        errorMessage = 'Telangana portal returned access denied';
      } else {
        const actionMatch = initHtml.match(/action=["']([^"']+)["']/i);
        const csrfMatch = initHtml.match(/name=["']CSRFToken["'][^>]+value=["']([^"']+)["']/i);
        formFound = Boolean(actionMatch || csrfMatch);

        const actionStr = actionMatch ? actionMatch[1] : '';
        const csrfToken = csrfMatch ? csrfMatch[1] : '';
        const jsess = actionStr.includes('jsessionid=') ? actionStr.split('jsessionid=')[1] : '';

        const loginUrl = jsess
          ? `https://tender.telangana.gov.in/login.html;jsessionid=${jsess}`
          : `https://tender.telangana.gov.in/login.html`;

        const postParams = new URLSearchParams();
        postParams.set('CSRFToken', csrfToken);
        postParams.set('hdnEncryptNames', 'hdnEncryptNames');
        postParams.set('hdnEncryptValues', 'hdnEncryptValues');

        const loginRes = await fetchWithTimeout(
          loginUrl,
          {
            method: 'POST',
            headers: {
              ...browserHeaders,
              'Cookie': initCookies,
              'Referer': portalUrl,
              'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: postParams.toString(),
            cache: 'no-store',
          },
          requestTimeoutMs,
          portalController.signal,
          fetchFn
        );
        lastHttpStatus = loginRes.status;
        lastContentType = loginRes.headers.get('content-type');

        if (!loginRes.ok) {
          terminalStatus = loginRes.status === 401 || loginRes.status === 403 ? 'blocked_access' : 'http_error';
          errorCode = `HTTP_${loginRes.status}`;
          errorMessage = `Telangana login.html returned HTTP ${loginRes.status}`;
        } else {
          const loginCookies = extractAllCookies(loginRes);
          const mergedCookies = mergeCookieStrings(initCookies, loginCookies);
          const loginHtml = await loginRes.text();

          const cardRegex = /<div[^>]*class=["'][^"']*update-nag[^"']*["'][^>]*>([\s\S]*?)<\/div>\s*<\/div>/gi;
          let cardMatch;
          let totalCardsSeen = 0;

          while ((cardMatch = cardRegex.exec(loginHtml)) !== null) {
            totalCardsSeen++;
            if (portalController.signal.aborted) {
              partialResult = discovered.length > 0;
              break;
            }

            const cardHtml = cardMatch[1];
            const tidMatch = cardHtml.match(/Tender\s*ID\s*:\s*<a[^>]*>([^<]+)<\/a>/i);
            const tenderId = tidMatch ? tidMatch[1].trim() : '';
            if (!tenderId || seenIds.has(tenderId)) continue;

            const noticeMatch = cardHtml.match(/Notice\s*Number\s*:\s*<a[^>]*>([^<]+)<\/a>/i);
            const noticeNo = noticeMatch ? noticeMatch[1].trim() : '';

            const titleMatch =
              cardHtml.match(/<a[^>]*title=["']\(([^"']+)\)["']/i) ||
              cardHtml.match(/<p>\s*<a[^>]*class=["']["'][^>]*>([\s\S]*?)<\/a>\s*<\/p>/i);
            const title = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim() : `Telangana Tender ${tenderId}`;

            const divMatch = cardHtml.match(/in\s*Division\s*No\s*:\s*([^.<]+)/i);
            let division = divMatch ? divMatch[1].trim() : 'Telangana State Department';

            const monthMatch = cardHtml.match(/<h4>([A-Za-z]+)<\/h4>/i);
            const dayMatch = cardHtml.match(/<h4>(\d+)<\/h4>/i);
            const timeMatch = cardHtml.match(/<h4>(\d{1,2}:\d{2}\s*[AP]M)<\/h4>/i);
            let dueDate =
              monthMatch && dayMatch
                ? `${dayMatch[1]}-${monthMatch[1]}-${currentYear} ${timeMatch ? timeMatch[1] : ''}`.trim()
                : '';

            const pidMatch = cardHtml.match(/viewtender\((\d+)\)/i);
            const procurementId = pidMatch ? pidMatch[1] : '';

            const titleUpper = title.toUpperCase();
            const kwMatched =
              keywords.length === 0 ||
              keywords.some((k) => {
                const parts = k.toUpperCase().split(/\s+OR\s+/i);
                return parts.some((p) => titleUpper.includes(p.trim()));
              });

            if (!kwMatched) continue;

            let valueCr: number | null = null;
            let amountInr: number | null = null;
            let preBidDate = '';
            let detailFetchStatus: 'ok' | 'failed' | 'skipped' = 'skipped';

            if (procurementId && !portalController.signal.aborted) {
              try {
                const viewUrl = jsess
                  ? `https://tender.telangana.gov.in/ViewTender.html;jsessionid=${jsess}`
                  : `https://tender.telangana.gov.in/ViewTender.html`;

                const detailParams = new URLSearchParams();
                detailParams.set('CSRFToken', csrfToken);
                detailParams.set('popUPRequestParameter', 'popUPRequestParameter');
                detailParams.set('hdnPage', 'login.html');
                detailParams.set('hdnProcurementID', procurementId);
                detailParams.set('hdnEncryptNames', 'hdnEncryptNames');
                detailParams.set('hdnEncryptValues', 'hdnEncryptValues');

                const detRes = await fetchWithTimeout(
                  viewUrl,
                  {
                    method: 'POST',
                    headers: {
                      ...browserHeaders,
                      'Cookie': mergedCookies,
                      'Referer': loginUrl,
                      'Content-Type': 'application/x-www-form-urlencoded',
                    },
                    body: detailParams.toString(),
                    cache: 'no-store',
                  },
                  detailTimeoutMs,
                  portalController.signal,
                  fetchFn
                );

                if (detRes.ok) {
                  detailFetchStatus = 'ok';
                  const detHtml = await detRes.text();

                  const ecvMatch = detHtml.match(/Estimated\s*Contract\s*Value[^:]*:\s*([0-9,.]+)/i);
                  if (ecvMatch) {
                    const rawVal = ecvMatch[1].replace(/,/g, '').trim();
                    const parsedInr = parseFloat(rawVal);
                    if (!isNaN(parsedInr) && parsedInr > 0) {
                      amountInr = parsedInr;
                      valueCr = Math.round((parsedInr / 10000000.0) * 100) / 100;
                    }
                  }

                  const deptMatch = detHtml.match(/Department\s*Name\s*:\s*([^:<]+)/i);
                  if (deptMatch) {
                    const deptClean = deptMatch[1].replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
                    if (deptClean) division = deptClean;
                  }

                  const preBidMatch = detHtml.match(/Pre\s*Bid\s*Meeting\s*Opening\s*Date\s*&\s*Time\s*:\s*([^:<]+)/i);
                  if (preBidMatch) preBidDate = preBidMatch[1].trim();

                  const closeMatch = detHtml.match(/Bid\s*Submission\s*Closing\s*Date\s*&\s*Time\s*:\s*([^:<]+)/i);
                  if (closeMatch && closeMatch[1].trim()) dueDate = closeMatch[1].trim();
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

            seenIds.add(tenderId);
            discovered.push({
              id: `TLG-${tenderId}`,
              sr_no: String(discovered.length + 1),
              tender_id: `${currentYear}_TELANGANA_${tenderId}`,
              title,
              location: division,
              state: 'Telangana',
              raw_state: 'Telangana',
              amount_inr: amountInr,
              value_cr: valueCr,
              value_status: valueCr !== null ? 'extracted' : 'unknown',
              detail_fetch_status: detailFetchStatus,
              pre_bid_date: preBidDate,
              due_date: dueDate,
              department: `Telangana - ${division}`,
              type_of_work: 'Turnkey Works',
              sector: cleanSectorFromTitle(title),
              status: 'Live',
              raw_status: 'Live',
              document_link: `https://tender.telangana.gov.in/login.html`,
              summary_sheet: '',
              bidders: [],
              bidders_count: 0,
              l1_price_info: noticeNo,
              remarks: 'Live from tender.telangana.gov.in',
            });

            if (discovered.length >= maxPerKw * (keywords.length || 1)) break;
          }

          if (totalCardsSeen === 0 && detectCaptchaInHtml(loginHtml)) {
            captchaDetected = true;
            terminalStatus = 'blocked_captcha';
            errorCode = 'CAPTCHA_REQUIRED';
            errorMessage = 'Telangana portal returned a CAPTCHA page instead of tender listings';
          }
        }
      }
    }
  } catch (err: any) {
    const isAbort = portalController.signal.aborted || err?.name === 'AbortError';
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
    portalId: 'telangana',
    portalName: 'Telangana',
    portalUrl,
    status: finalStatus,
    httpStatus: lastHttpStatus,
    formFound,
    captchaDetected,
    contentType: lastContentType,
    keywordsAttempted: keywords.length,
    recordsFound: discovered.length,
    detailFetchFailures,
    recordsFilteredOut,
    retryCount,
    durationMs: Date.now() - startTime,
    startedAt: startedAtDate.toISOString(),
    completedAt: new Date().toISOString(),
    errorCode,
    errorMessage,
    partialResult,
    tenders: discovered,
  };
}

export async function crawlTelanganaPortal(
  keywords: string[] = ['Solar', 'STP or treatment', 'Water Supply'],
  minValueCr: number = 0.0,
  maxPerKw: number = 5
): Promise<GovtTenderResult[]> {
  const res = await crawlTelanganaPortalDetailed(keywords, { minValueCr, maxPerKw });
  return res.tenders;
}
