import {
  CrawlOptions,
  PortalExecutionStatus,
  PortalScanResult,
  ScrapedTenderRecord,
  slugifyPortalId,
} from './scraper/types';

export interface GovtTenderResult extends ScrapedTenderRecord {}

export const STATE_PORTALS: Record<string, string> = {
  // Existing Core States (Note: Rajasthan migrated to dedicated SHPP adapter in rajasthan-shpp-crawler.ts)
  'Haryana': 'https://etenders.hry.nic.in/nicgep/app',
  'Uttar Pradesh': 'https://etender.up.nic.in/nicgep/app',
  'Madhya Pradesh': 'https://mptenders.gov.in/nicgep/app',
  'Delhi': 'https://govtprocurement.delhi.gov.in/nicgep/app',
  'Maharashtra': 'https://mahatenders.gov.in/nicgep/app',
  'Punjab': 'https://eproc.punjab.gov.in/nicgep/app',
  'Odisha': 'https://tendersodisha.gov.in/nicgep/app',
  'Tamil Nadu': 'https://tntenders.gov.in/nicgep/app',
  'Central (All India)': 'https://etenders.gov.in/eprocure/app',

  // Participating NIC States & UTs
  'Uttarakhand': 'https://uktenders.gov.in/nicgep/app',
  'Himachal Pradesh': 'https://hptenders.gov.in/nicgep/app',
  'Jharkhand': 'https://jharkhandtenders.gov.in/nicgep/app',
  'Assam': 'https://assamtenders.gov.in/nicgep/app',
  'West Bengal': 'https://wbtenders.gov.in/nicgep/app',
  'Kerala': 'https://etenders.kerala.gov.in/nicgep/app',
  'Jammu and Kashmir': 'https://jktenders.gov.in/nicgep/app',
  'Chandigarh': 'https://etenders.chd.nic.in/nicgep/app',
  'Tripura': 'https://tripuratenders.gov.in/nicgep/app',
  'Sikkim': 'https://sikkimtender.gov.in/nicgep/app',
  'Meghalaya': 'https://meghalayatenders.gov.in/nicgep/app',
  'Manipur': 'https://manipurtenders.gov.in/nicgep/app',
  'Mizoram': 'https://mizoramtenders.gov.in/nicgep/app',
  'Nagaland': 'https://nagalandtenders.gov.in/nicgep/app',
  'Arunachal Pradesh': 'https://arunachaltenders.gov.in/nicgep/app',
  'Puducherry': 'https://pudutenders.gov.in/nicgep/app',
  'Dadra and Nagar Haveli': 'https://dnhtenders.gov.in/nicgep/app',
  'Daman and Diu': 'https://ddtenders.gov.in/nicgep/app',

  // Central & PSU Portals (Standard NIC GePNIC / CPPP Interface)
  'Central eProcure (CPPP 1)': 'https://eprocure.gov.in/eprocure/app',
  'Central ePublish / SAIL': 'https://eprocure.gov.in/epublish/app',
  'BHEL': 'https://eprocurebhel.co.in/nicgep/app',
  'NTPC': 'https://eprocurentpc.nic.in/nicgep/app',
  'Indian Oil (IOCL)': 'https://iocletenders.nic.in/nicgep/app',
  'Coal India (CIL)': 'https://coalindiatenders.nic.in/nicgep/app',
  'PMGSY / NRRDA': 'http://pmgsytenders.gov.in/nicgep/app',
  'Defence eProcurement': 'https://defproc.gov.in/nicgep/app',
};

export const KEYWORD_CATEGORIES: Record<string, string[]> = {
  'Water Supply & JJM': [
    'Water Supply', 'Supply Scheme', 'RWSS', 'UWSS', 'WSS', 'Drinking Water',
    'JJM', 'Turnkey', 'Augmentation', 'Amrut', 'Tubewell', 'Intake Well', 'WTP',
  ],
  'STP & Wastewater': [
    'STP or treatment', 'FSTP', 'Sewerage', 'Sewer', 'Reuse', 'SBM',
    'Swachh bharat mission', 'waste', 'CETP OR ETP', 'ZLD', 'TTP', 'waste water mangement',
  ],
  'Solar & Renewable': [
    'SOLAR', 'Solar Energy Based', 'Solar Based', 'SPV', 'Dual Pumps',
    'Solar Pumps', 'Pumping System', 'Solar Based Micro Irrigation', 'REIL (CPPP)',
  ],
  'Irrigation & Canal': [
    'Irrigation', 'Lift Irrigation', 'Micro Irrigation', 'PDN, PIPE DISTRIBUTION NETWORK',
    'Canal', 'Barrage', 'Anicut',
  ],
  'SCADA & Automation': [
    'SCADA', 'Automation', 'PLC', 'Centralized Water Management', 'IOT Based',
  ],
  'ESCO & Energy Efficiency': [
    'ESCO', 'Energy Efficient', 'PPP Model', 'Pumps',
  ],
};

export function extractValueFromText(text: string): number {
  if (!text) return 0.0;
  const crMatch = text.match(/([0-9]+(?:\.[0-9]+)?)\s*(?:cr|crore|crores)/i);
  if (crMatch) {
    const num = parseFloat(crMatch[1]);
    if (!isNaN(num)) return Math.round(num * 100) / 100;
  }
  const lakhMatch = text.match(/([0-9]+(?:\.[0-9]+)?)\s*(?:lac|lacs|lakh|lakhs)/i);
  if (lakhMatch) {
    const num = parseFloat(lakhMatch[1]);
    if (!isNaN(num)) return Math.round((num / 100.0) * 100) / 100;
  }
  return 0.0;
}

export function cleanCurrencyToCr(valStr?: string): number {
  if (!valStr) return 0.0;
  const s = String(valStr).replace(/,/g, '').replace(/₹/g, '').replace(/&#8377;/g, '').trim();
  const digitsOnly = s.replace(/[^\d.]+/g, '');
  const num = parseFloat(digitsOnly);
  if (isNaN(num) || num <= 0) return 0.0;
  return Math.round((num / 10000000.0) * 100) / 100;
}

export function cleanSectorFromTitle(title: string, workType: string = ''): string {
  const t = (title + ' ' + workType).toUpperCase();
  if (/(BUILDING|OFFICE|COMPLEX|HOSTEL|QUARTERS|RESIDENTIAL|SCHOOL|COLLEGE|COURT|HOSPITAL|HALL|AUDITORIUM)/.test(t) && !/(WATER SUPPLY NETWORK|BULK PIPELINE|MAIN TRANSMISSION)/.test(t)) {
    return 'Building & Civil Construction';
  }
  if (/(STP|SEW|EFFLUENT|CETP|ETP|DRAIN|SLUDGE|WASTE WATER|TREATMENT)/.test(t)) {
    return 'STP & Sewerage Network';
  }
  if (/(SOLAR|RENEW|KUSUM|PV|BESS)/.test(t)) {
    return 'Solar & Renewable Energy';
  }
  if (/(O&M|OPERATION|MAINTENANCE)/.test(t)) {
    return 'O&M Water & Civil Assets';
  }
  if (/(IRRIGATION|CANAL|DAM|BARRAGE|WEIR|ANICUT)/.test(t)) {
    return 'Canal, Dam & Irrigation';
  }
  if (/(SCADA|AUTOMATION|METER|IOT|PLC|TELEMETRY)/.test(t)) {
    return 'Smart Water, SCADA & Automation';
  }
  if (/(JJM|RURAL|VILLAGE|PUMP HOUSE)/.test(t)) {
    return 'JJM & Rural Water Supply';
  }
  if (/(PIPELINE|LAYING|DISTRIBUTION|TRANSMISSION|AUGMENTATION|WSS|RESERVOIR|CWR|OHSR|WATER SUPPLY)/.test(t)) {
    return 'Water Transmission & Pipelines';
  }
  return 'Turnkey EPC & Civil';
}

/**
 * Resolves relative or absolute GePNIC/CPPP links safely across /nicgep/app,
 * /eprocure/app, and /epublish/app without brittle string splitting.
 */
export function resolvePortalUrl(portalUrl: string, href: string): string | null {
  if (!href || !href.trim()) return null;
  const unescaped = href.replace(/&amp;/g, '&').trim();
  if (/^(?:javascript:|mailto:|#)/i.test(unescaped)) return null;
  try {
    const resolved = new URL(unescaped, portalUrl);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return null;
    return resolved.toString();
  } catch {
    return null;
  }
}

/**
 * Extracts and preserves all Set-Cookie pairs using standard Headers.getSetCookie()
 * with RFC-safe fallback splitting (never truncating at the first semicolon).
 */
export function extractAllCookies(res: Response): string {
  const cookieMap = new Map<string, string>();
  const addCookie = (rawCookie: string) => {
    const pair = rawCookie.split(';')[0]?.trim();
    if (!pair) return;
    const eqIdx = pair.indexOf('=');
    if (eqIdx <= 0) return;
    const name = pair.slice(0, eqIdx).trim();
    const val = pair.slice(eqIdx + 1).trim();
    if (name) cookieMap.set(name, val);
  };

  try {
    const headersAny = res.headers as any;
    if (typeof headersAny.getSetCookie === 'function') {
      const list: string[] = headersAny.getSetCookie();
      if (Array.isArray(list) && list.length > 0) {
        for (const c of list) addCookie(c);
        return Array.from(cookieMap.entries())
          .map(([k, v]) => `${k}=${v}`)
          .join('; ');
      }
    }
    const raw = res.headers.get('set-cookie') || '';
    if (!raw) return '';
    // Split on comma only when followed by a cookie name=value (not inside Expires=Wed, 21 Oct...)
    const parts = raw.split(/,(?=\s*[A-Za-z0-9_!#$%&'*+.^`|~-]+=)/);
    for (const p of parts) addCookie(p);
    return Array.from(cookieMap.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  } catch {
    return '';
  }
}

export function mergeCookieStrings(existing: string, incoming: string): string {
  const map = new Map<string, string>();
  for (const source of [existing, incoming]) {
    if (!source) continue;
    for (const part of source.split(';')) {
      const trimmed = part.trim();
      const idx = trimmed.indexOf('=');
      if (idx > 0) {
        map.set(trimmed.slice(0, idx).trim(), trimmed.slice(idx + 1).trim());
      }
    }
  }
  return Array.from(map.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

export function detectCaptchaInHtml(html: string): boolean {
  if (!html) return false;
  return (
    /id=["'][^"']*captcha[^"']*["']/i.test(html) ||
    /name=["'][^"']*captcha[^"']*["']/i.test(html) ||
    /captchaImage|captchaText|Enter\s+Captcha|Security\s+Code|g-recaptcha|cf-turnstile/i.test(html)
  );
}

export function detectAccessDeniedInHtml(html: string): boolean {
  if (!html) return false;
  return (
    /access\s*denied|request\s*blocked|forbidden|you\s*don['’]t\s*have\s*permission|firewall\s*block|geo[- ]?restricted/i.test(
      html
    )
  );
}

export function extractTenderSearchForm(html: string): {
  formHtml: string;
  actionUrl: string | null;
  inputs: Record<string, string>;
  hasCaptchaField: boolean;
} | null {
  if (!html) return null;
  // Match standard GePNIC <form id="tenderSearch"> or legitimate template variation name="tenderSearch"
  const formMatch =
    html.match(/<form([^>]*id=["']tenderSearch["'][^>]*)>([\s\S]*?)<\/form>/i) ||
    html.match(/<form([^>]*name=["']tenderSearch["'][^>]*)>([\s\S]*?)<\/form>/i);

  if (!formMatch) return null;

  const attrs = formMatch[1] || '';
  const formHtml = formMatch[2] || '';
  const actionMatch = attrs.match(/action=["']([^"']+)["']/i);
  const actionUrl = actionMatch ? actionMatch[1] : null;

  const inputs: Record<string, string> = {};
  const inputTagRegex = /<input\b([^>]*)>/gi;
  let tagMatch;
  while ((tagMatch = inputTagRegex.exec(formHtml)) !== null) {
    const tagAttrs = tagMatch[1];
    const nameM = tagAttrs.match(/\bname=["']([^"']+)["']/i);
    if (!nameM) continue;
    const valM = tagAttrs.match(/\bvalue=["']([^"']*)["']/i);
    inputs[nameM[1]] = valM ? valM[1] : '';
  }

  const hasCaptchaField = detectCaptchaInHtml(formHtml);
  return { formHtml, actionUrl, inputs, hasCaptchaField };
}

function parseRetryAfterMs(headerVal: string | null, capMs: number = 5000): number | null {
  if (!headerVal) return null;
  const seconds = Number(headerVal.trim());
  if (!isNaN(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, capMs);
  }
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
      reject(new Error('Aborted'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function fetchWithTimeoutAndRetry(
  url: string,
  options: RequestInit,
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
      throw Object.assign(new Error('Operation aborted by portal deadline'), { code: 'ABORT_TIMEOUT' });
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), config.timeoutMs);
    const onParentAbort = () => controller.abort();
    config.signal?.addEventListener('abort', onParentAbort, { once: true });

    try {
      const response = await config.fetchFn(url, {
        ...options,
        signal: controller.signal,
      });
      clearTimeout(timeoutId);
      config.signal?.removeEventListener('abort', onParentAbort);

      // Transient HTTP statuses eligible for bounded retry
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
      clearTimeout(timeoutId);
      config.signal?.removeEventListener('abort', onParentAbort);
      lastError = err;

      if (config.signal?.aborted) {
        throw Object.assign(new Error('Operation aborted by portal deadline'), { code: 'ABORT_TIMEOUT' });
      }

      if (attempt < config.maxRetries) {
        retriesUsed++;
        const backoffMs = Math.min(4000, 500 * Math.pow(2, attempt) + Math.floor(Math.random() * 250));
        try {
          await sleep(backoffMs, config.signal);
        } catch {
          throw Object.assign(new Error('Operation aborted by portal deadline'), { code: 'ABORT_TIMEOUT' });
        }
        continue;
      }
      throw lastError;
    }
  }

  throw lastError || new Error('Request failed');
}

function classifyHttpFailure(status: number): { status: PortalExecutionStatus; code: string; message: string } {
  if (status === 401 || status === 403) {
    return {
      status: 'blocked_access',
      code: `HTTP_${status}`,
      message: `Portal returned HTTP ${status} (Access Denied / WAF blocked)`,
    };
  }
  if (status === 429) {
    return {
      status: 'http_error',
      code: 'HTTP_429',
      message: 'Portal rate limited request (HTTP 429 Too Many Requests)',
    };
  }
  return {
    status: 'http_error',
    code: `HTTP_${status}`,
    message: `Portal returned HTTP ${status}`,
  };
}

/**
 * Full-telemetry GePNIC portal crawler with:
 * - Accurate URL resolution across /nicgep/app, /eprocure/app, /epublish/app
 * - Standards-compliant multi-cookie extraction
 * - Explicit CAPTCHA, access-denied, content-type, empty-body, and form validation
 * - Bounded exponential backoff retries (respecting Retry-After)
 * - Partial-result preservation on portal deadline/timeout
 * - Explicit preservation of valid tenders when detail-page financial values fail
 */
export async function crawlStateGePNICPortalDetailed(
  stateName: string,
  portalUrl: string,
  keywords: string[],
  options: CrawlOptions = {}
): Promise<PortalScanResult> {
  const startedAtDate = new Date();
  const startTime = Date.now();
  const portalId = slugifyPortalId(stateName);

  const minValueCr = options.minValueCr ?? 0.0;
  const maxPerKw = options.maxPerKw ?? 6;
  const portalTimeoutMs = options.portalTimeoutMs ?? 18000;
  const requestTimeoutMs = options.requestTimeoutMs ?? 7000;
  const detailTimeoutMs = options.detailTimeoutMs ?? 4000;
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
    'Accept-Language': 'en-US,en;q=0.5',
  };

  let lastHttpStatus: number | null = null;
  let lastContentType: string | null = null;
  let formFound: boolean | null = null;
  let captchaDetected = false;
  let keywordsAttempted = 0;
  let detailFetchFailures = 0;
  let recordsFilteredOut = 0;
  let totalRetries = 0;
  let terminalStatus: PortalExecutionStatus | null = null;
  let errorCode: string | null = null;
  let errorMessage: string | null = null;
  let partialResult = false;

  // Session state reused across keywords when healthy to minimize homepage hits
  let sessionCookies = '';
  let cachedForm: ReturnType<typeof extractTenderSearchForm> = null;

  try {
    for (const kw of keywords) {
      if (portalController.signal.aborted) {
        partialResult = discovered.length > 0;
        if (!terminalStatus) {
          terminalStatus = discovered.length > 0 ? 'success' : 'timeout';
          errorCode = 'PORTAL_TIMEOUT';
          errorMessage = `Portal deadline (${portalTimeoutMs}ms) reached after ${keywordsAttempted}/${keywords.length} keywords`;
        }
        break;
      }

      keywordsAttempted++;

      try {
        // 1. Fetch homepage if we do not yet have an active session + form
        if (!cachedForm) {
          const { response: homeRes, retriesUsed } = await fetchWithTimeoutAndRetry(
            portalUrl,
            { headers: browserHeaders, cache: 'no-store' },
            { timeoutMs: requestTimeoutMs, maxRetries, signal: portalController.signal, fetchFn }
          );
          totalRetries += retriesUsed;
          lastHttpStatus = homeRes.status;
          lastContentType = homeRes.headers.get('content-type');

          if (!homeRes.ok) {
            const fail = classifyHttpFailure(homeRes.status);
            terminalStatus = fail.status;
            errorCode = fail.code;
            errorMessage = fail.message;
            break;
          }

          if (lastContentType && !/html|xml|text/i.test(lastContentType)) {
            terminalStatus = 'selector_mismatch';
            errorCode = 'UNEXPECTED_CONTENT_TYPE';
            errorMessage = `Expected HTML response but received '${lastContentType}'`;
            break;
          }

          const newCookies = extractAllCookies(homeRes);
          sessionCookies = mergeCookieStrings(sessionCookies, newCookies);

          const homeHtml = await homeRes.text();
          if (!homeHtml || homeHtml.trim().length < 50) {
            terminalStatus = 'http_error';
            errorCode = 'EMPTY_RESPONSE';
            errorMessage = 'Portal returned an empty HTML body';
            break;
          }

          if (detectAccessDeniedInHtml(homeHtml)) {
            terminalStatus = 'blocked_access';
            errorCode = 'ACCESS_DENIED_HTML';
            errorMessage = 'Portal returned an access-denied or firewall block page';
            break;
          }

          const extractedForm = extractTenderSearchForm(homeHtml);
          formFound = Boolean(extractedForm);
          const pageHasCaptcha = detectCaptchaInHtml(homeHtml);
          captchaDetected = pageHasCaptcha || Boolean(extractedForm?.hasCaptchaField);

          if (!extractedForm) {
            if (pageHasCaptcha) {
              terminalStatus = 'blocked_captcha';
              errorCode = 'CAPTCHA_REQUIRED';
              errorMessage = 'Portal homepage requires CAPTCHA and does not expose an automated tenderSearch form';
            } else {
              terminalStatus = 'selector_mismatch';
              errorCode = 'SEARCH_FORM_NOT_FOUND';
              errorMessage = 'Expected tenderSearch form was not found in portal HTML (template may have changed)';
            }
            break;
          }

          if (extractedForm.hasCaptchaField) {
            terminalStatus = 'blocked_captcha';
            errorCode = 'FORM_CAPTCHA_REQUIRED';
            errorMessage = 'Portal tenderSearch form now requires a CAPTCHA challenge';
            break;
          }

          cachedForm = extractedForm;
        }

        // 2. Submit keyword search POST
        const postParams = new URLSearchParams();
        for (const [k, v] of Object.entries(cachedForm.inputs)) {
          postParams.set(k, v);
        }
        postParams.set('SearchDescription', kw);
        postParams.set('Go', 'Go');

        const searchTargetUrl =
          (cachedForm.actionUrl ? resolvePortalUrl(portalUrl, cachedForm.actionUrl) : null) || portalUrl;

        const searchHeaders: Record<string, string> = {
          ...browserHeaders,
          'Content-Type': 'application/x-www-form-urlencoded',
          'Referer': portalUrl,
        };
        if (sessionCookies) {
          searchHeaders['Cookie'] = sessionCookies;
        }

        const { response: searchRes, retriesUsed: searchRetries } = await fetchWithTimeoutAndRetry(
          searchTargetUrl,
          {
            method: 'POST',
            headers: searchHeaders,
            body: postParams.toString(),
            cache: 'no-store',
          },
          { timeoutMs: requestTimeoutMs, maxRetries, signal: portalController.signal, fetchFn }
        );
        totalRetries += searchRetries;
        lastHttpStatus = searchRes.status;
        lastContentType = searchRes.headers.get('content-type');

        if (!searchRes.ok) {
          const fail = classifyHttpFailure(searchRes.status);
          errorCode = fail.code;
          errorMessage = `Search POST for '${kw}': ${fail.message}`;
          if (searchRes.status === 403 || searchRes.status === 401) {
            terminalStatus = 'blocked_access';
            break;
          }
          // Invalidate cached form on server error so next keyword gets a fresh session
          cachedForm = null;
          continue;
        }

        const searchCookies = extractAllCookies(searchRes);
        sessionCookies = mergeCookieStrings(sessionCookies, searchCookies);

        const searchHtml = await searchRes.text();
        if (!searchHtml || searchHtml.trim().length < 50) {
          errorCode = 'EMPTY_SEARCH_RESPONSE';
          errorMessage = `Empty search response for keyword '${kw}'`;
          continue;
        }

        if (detectAccessDeniedInHtml(searchHtml)) {
          terminalStatus = 'blocked_access';
          errorCode = 'ACCESS_DENIED_SEARCH';
          errorMessage = `Access denied during search for '${kw}'`;
          break;
        }

        if (detectCaptchaInHtml(searchHtml) && !/<tr[^>]*class=["'](?:even|odd)["']/i.test(searchHtml)) {
          captchaDetected = true;
          terminalStatus = 'blocked_captcha';
          errorCode = 'SEARCH_CAPTCHA_REQUIRED';
          errorMessage = `Portal presented a CAPTCHA on search results for '${kw}'`;
          break;
        }

        // 3. Extract table rows (<tr class="even"> or <tr class="odd">)
        const rowRegex = /<tr[^>]*class=["'](?:even|odd)["'][^>]*>([\s\S]*?)<\/tr>/gi;
        const extractedRows: string[] = [];
        let rMatch;
        while ((rMatch = rowRegex.exec(searchHtml)) !== null) {
          extractedRows.push(rMatch[1]);
        }

        // Fallback: extract direct links if table rows not matched
        const directLinks: { href: string; title: string }[] = [];
        const linkRegex = /<a\s+[^>]*href=["']([^"']*component=%24DirectLink[^"']*sp=[^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi;
        let linkMatch;
        while ((linkMatch = linkRegex.exec(searchHtml)) !== null) {
          const titleClean = linkMatch[2].replace(/<[^>]+>/g, '').trim();
          if (titleClean && !titleClean.toLowerCase().includes('back') && !titleClean.toLowerCase().includes('more...')) {
            directLinks.push({ href: linkMatch[1], title: titleClean });
          }
        }

        // 4. Process search result rows
        if (extractedRows.length > 0) {
          for (const rowContent of extractedRows.slice(0, maxPerKw)) {
            if (portalController.signal.aborted) {
              partialResult = true;
              break;
            }

            const cellRegex = /<td[^>]*>([\s\S]*?)<\/td>/gi;
            const cells: string[] = [];
            let cellMatch;
            while ((cellMatch = cellRegex.exec(rowContent)) !== null) {
              const clean = cellMatch[1]
                .replace(/<[^>]+>/g, '')
                .replace(/&#8377;/g, '₹')
                .replace(/\s+/g, ' ')
                .trim();
              cells.push(clean);
            }
            if (cells.length < 5) continue;

            const pubDate = cells[1] || '';
            const dueDate = cells[2] || '';
            const fullCol4 = cells[4] || cells[3] || '';
            const dept = cells[5] || `${stateName} Govt`;

            const idMatch =
              fullCol4.match(/\[([0-9]{4}_[A-Z0-9_]+)\]/) || fullCol4.match(/([0-9]{4}_[A-Z0-9_]+)/);
            const tenderId = idMatch
              ? idMatch[1]
              : `${stateName.slice(0, 2).toUpperCase()}-${Date.now() % 1000000}-${seenIds.size}`;

            if (seenIds.has(tenderId)) continue;

            const cleanTitle = fullCol4.replace(/\[.*?\]/g, '').trim() || fullCol4;
            const linkInRow = rowContent.match(/<a\s+[^>]*href=["']([^"']+)["'][^>]*>/i);
            const rawHref = linkInRow ? linkInRow[1] : '';
            const resolvedDetailUrl = rawHref ? resolvePortalUrl(portalUrl, rawHref) : null;

            let valCr: number | null = extractValueFromText(cleanTitle) || null;
            let valueStatus: 'extracted' | 'estimated_from_emd' | 'unknown' =
              valCr !== null && valCr > 0 ? 'extracted' : 'unknown';
            let detailFetchStatus: 'ok' | 'failed' | 'skipped' = 'skipped';
            let emdCr = 0.0;
            let emdRaw = '';
            let isEstimatedFromEmd = false;

            if (resolvedDetailUrl && (valCr === null || minValueCr > 0) && !portalController.signal.aborted) {
              try {
                const detHeaders: Record<string, string> = {
                  ...browserHeaders,
                  'Referer': portalUrl,
                };
                if (sessionCookies) detHeaders['Cookie'] = sessionCookies;

                const { response: detRes } = await fetchWithTimeoutAndRetry(
                  resolvedDetailUrl,
                  { headers: detHeaders, cache: 'no-store' },
                  { timeoutMs: detailTimeoutMs, maxRetries: 0, signal: portalController.signal, fetchFn }
                );

                if (detRes.ok) {
                  detailFetchStatus = 'ok';
                  const detHtml = await detRes.text();
                  const tenderInfo: Record<string, string> = {};
                  const dRowRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
                  let dRowMatch;
                  while ((dRowMatch = dRowRegex.exec(detHtml)) !== null) {
                    const dCells: string[] = [];
                    let dCellMatch;
                    const dCellRegex = /<td[^>]*>([\s\S]*?)<\/td>/gi;
                    while ((dCellMatch = dCellRegex.exec(dRowMatch[1])) !== null) {
                      dCells.push(
                        dCellMatch[1]
                          .replace(/<[^>]+>/g, '')
                          .replace(/&#8377;/g, '₹')
                          .replace(/\s+/g, ' ')
                          .trim()
                      );
                    }
                    for (let i = 0; i < dCells.length - 1; i += 2) {
                      if (dCells[i] && dCells[i + 1]) tenderInfo[dCells[i]] = dCells[i + 1];
                    }
                  }

                  for (const [k, v] of Object.entries(tenderInfo)) {
                    if (/emd amount/i.test(k)) {
                      emdRaw = v;
                      emdCr = cleanCurrencyToCr(v);
                      break;
                    }
                  }

                  if (valCr === null || valCr <= 0) {
                    for (const [k, v] of Object.entries(tenderInfo)) {
                      if (/tender value|estimated value/i.test(k)) {
                        const parsed = cleanCurrencyToCr(v);
                        if (parsed > 0) {
                          valCr = parsed;
                          valueStatus = 'extracted';
                          break;
                        }
                      }
                    }
                  }

                  if ((valCr === null || valCr <= 0) && emdCr >= 0.2) {
                    valCr = Math.round(emdCr * 50 * 100) / 100;
                    isEstimatedFromEmd = true;
                    valueStatus = 'estimated_from_emd';
                  }
                } else {
                  detailFetchStatus = 'failed';
                  detailFetchFailures++;
                }
              } catch {
                detailFetchStatus = 'failed';
                detailFetchFailures++;
              }
            } else if (rawHref && !resolvedDetailUrl) {
              detailFetchStatus = 'failed';
              detailFetchFailures++;
            }

            // Do not silently drop valid tenders when financial value is unknown
            const meetsThreshold =
              minValueCr <= 0.01 ||
              (valCr !== null && valCr >= minValueCr) ||
              (valCr === null && preserveUnknownValue);

            if (!meetsThreshold) {
              recordsFilteredOut++;
              continue;
            }

            const numericValCr = valCr ?? 0;
            const tenderObj: ScrapedTenderRecord = {
              id: `govt-${tenderId}`,
              sr_no: String(seenIds.size + 1),
              tender_id: tenderId,
              title: cleanTitle,
              location: stateName,
              state: stateName,
              raw_state: stateName,
              amount_inr: valCr !== null ? Math.round(valCr * 10000000) : null,
              value_cr: valCr,
              value_status: valueStatus,
              detail_fetch_status: detailFetchStatus,
              emd_cr: emdCr > 0 ? emdCr : undefined,
              emd_lakhs: emdCr > 0 ? Math.round(emdCr * 100 * 100) / 100 : undefined,
              emd_raw: emdRaw || undefined,
              is_estimated_from_emd: isEstimatedFromEmd,
              pre_bid_date: pubDate,
              due_date: dueDate,
              department: dept,
              type_of_work: kw,
              sector: cleanSectorFromTitle(cleanTitle, kw),
              status: 'Live',
              raw_status: 'Live',
              document_link: `${portalUrl}?page=FrontEndAdvancedSearch&service=page`,
              detail_url: resolvedDetailUrl || undefined,
              summary_sheet: '',
              bidders: [],
              bidders_count: 0,
              l1_price_info: '',
              remarks:
                valCr !== null
                  ? `Live ingested from ${stateName} GePNIC portal for keyword: '${kw}' (Value ₹${numericValCr} Cr, EMD ₹${emdCr} Cr)`
                  : `Live ingested from ${stateName} GePNIC portal for keyword: '${kw}' (Value unknown — detail ${detailFetchStatus})`,
            };

            discovered.push(tenderObj);
            seenIds.add(tenderId);
          }
        } else if (directLinks.length > 0) {
          for (const item of directLinks.slice(0, maxPerKw)) {
            const idMatch = item.title.match(/\[([0-9]{4}_[A-Z0-9_]+)\]/);
            const tenderId = idMatch
              ? idMatch[1]
              : `${stateName.slice(0, 2).toUpperCase()}-${Date.now() % 1000000}-${seenIds.size}`;
            if (seenIds.has(tenderId)) continue;
            const cleanTitle = item.title.replace(/\[.*?\]/g, '').trim() || item.title;
            const parsedVal = extractValueFromText(cleanTitle);
            const valCr: number | null = parsedVal > 0 ? parsedVal : null;

            const meetsThreshold =
              minValueCr <= 0.01 ||
              (valCr !== null && valCr >= minValueCr) ||
              (valCr === null && preserveUnknownValue);

            if (!meetsThreshold) {
              recordsFilteredOut++;
              continue;
            }

            discovered.push({
              id: `govt-${tenderId}`,
              sr_no: String(seenIds.size + 1),
              tender_id: tenderId,
              title: cleanTitle,
              location: stateName,
              state: stateName,
              raw_state: stateName,
              amount_inr: valCr !== null ? Math.round(valCr * 10000000) : null,
              value_cr: valCr,
              value_status: valCr !== null ? 'extracted' : 'unknown',
              detail_fetch_status: 'skipped',
              pre_bid_date: '',
              due_date: '',
              department: `${stateName} Govt`,
              type_of_work: kw,
              sector: cleanSectorFromTitle(cleanTitle, kw),
              status: 'Live',
              raw_status: 'Live',
              document_link: `${portalUrl}?page=FrontEndAdvancedSearch&service=page`,
              detail_url: resolvePortalUrl(portalUrl, item.href) || undefined,
              summary_sheet: '',
              bidders: [],
              bidders_count: 0,
              l1_price_info: '',
              remarks: `Live ingested from ${stateName} GePNIC portal for keyword: '${kw}'`,
            });
            seenIds.add(tenderId);
          }
        }
      } catch (kwErr: any) {
        const isAbort =
          portalController.signal.aborted ||
          kwErr?.name === 'AbortError' ||
          kwErr?.code === 'ABORT_TIMEOUT';
        if (isAbort) {
          partialResult = discovered.length > 0;
          terminalStatus = discovered.length > 0 ? 'success' : 'timeout';
          errorCode = 'PORTAL_TIMEOUT';
          errorMessage = `Portal timed out during keyword '${kw}' (${portalTimeoutMs}ms budget)`;
          break;
        }
        errorCode = kwErr?.cause?.code || kwErr?.code || 'NETWORK_ERROR';
        errorMessage = `Keyword '${kw}' failed: ${kwErr?.message || String(kwErr)}`;
        // Reset cached form on network error
        cachedForm = null;
      }
    }
  } finally {
    clearTimeout(portalTimer);
    options.signal?.removeEventListener('abort', onExternalAbort);
  }

  let finalStatus: PortalExecutionStatus;
  if (terminalStatus) {
    finalStatus = terminalStatus;
  } else if (discovered.length > 0) {
    finalStatus = 'success';
  } else if (errorCode) {
    finalStatus = errorCode === 'PORTAL_TIMEOUT' ? 'timeout' : 'network_error';
  } else {
    finalStatus = 'empty';
  }

  return {
    portalId,
    portalName: stateName,
    portalUrl,
    status: finalStatus,
    httpStatus: lastHttpStatus,
    formFound,
    captchaDetected,
    contentType: lastContentType,
    keywordsAttempted,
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
 * Backward-compatible wrapper returning only the tender array.
 */
export async function crawlStateGePNICPortal(
  stateName: string,
  portalUrl: string,
  keywords: string[],
  minValueCr: number = 10.0,
  maxPerKw: number = 6
): Promise<GovtTenderResult[]> {
  const result = await crawlStateGePNICPortalDetailed(stateName, portalUrl, keywords, {
    minValueCr,
    maxPerKw,
  });
  return result.tenders;
}
