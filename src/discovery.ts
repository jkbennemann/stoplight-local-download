import { chromium, type Browser, type Page } from 'playwright';
import type { StoplightUrl, DiscoveredApi, TableOfContents, TocItem } from './types.js';

interface InterceptedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  responseBody: string | null;
  status: number;
}

export async function discoverApi(
  stoplightUrl: StoplightUrl,
  headless: boolean,
  verbose: boolean
): Promise<{ api: DiscoveredApi; browser: Browser; page: Page }> {
  const log = verbose ? console.log.bind(console) : () => {};

  log('[discovery] Launching browser...');
  const browser = await chromium.launch({ headless });
  const context = await browser.newContext({
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  });
  const page = await context.newPage();

  const intercepted: InterceptedRequest[] = [];

  // Intercept all API-like requests
  page.on('response', async (response) => {
    const url = response.url();
    if (
      url.includes('/api/') ||
      url.includes('/nodes/') ||
      url.includes('table-of-contents') ||
      url.includes('toc.json') ||
      url.includes('/export')
    ) {
      try {
        const body = await response.text();
        intercepted.push({
          url,
          method: response.request().method(),
          headers: response.request().headers(),
          responseBody: body,
          status: response.status(),
        });
        log(`[discovery] Intercepted: ${response.status()} ${url.substring(0, 120)}`);
      } catch {
        // Response body may not be available
      }
    }
  });

  // Navigate to the docs page
  const targetUrl = stoplightUrl.initialSlug
    ? `${stoplightUrl.baseUrl}/docs/${stoplightUrl.project}/${stoplightUrl.initialSlug}`
    : `${stoplightUrl.baseUrl}/docs/${stoplightUrl.project}`;

  log(`[discovery] Navigating to ${targetUrl}`);

  // Use 'load' event + extra wait instead of 'networkidle' which may never settle for SPAs
  try {
    await page.goto(targetUrl, { waitUntil: 'load', timeout: 30000 });
  } catch (err) {
    log('[discovery] Initial navigation timeout, continuing with intercepted data...');
  }

  // Wait for API calls to complete
  await page.waitForTimeout(5000);

  log(`[discovery] Intercepted ${intercepted.length} API requests`);

  // Analyze intercepted requests
  const api = analyzeIntercepted(intercepted, stoplightUrl, log);

  // If we didn't find a TOC via API, try to extract from sidebar
  if (!api.toc) {
    log('[discovery] No TOC found via API, extracting from rendered sidebar...');
    await expandAllSidebarSections(page, verbose);
    await page.waitForTimeout(1000);
    api.toc = await extractTocFromSidebar(page, stoplightUrl, log);
  }

  return { api, browser, page };
}

function analyzeIntercepted(
  requests: InterceptedRequest[],
  stoplightUrl: StoplightUrl,
  log: (...args: unknown[]) => void
): DiscoveredApi {
  const api: DiscoveredApi = {
    tocUrl: null,
    nodeUrlPattern: null,
    headers: {},
    toc: null,
  };

  for (const req of requests) {
    if (req.status !== 200 || !req.responseBody) continue;

    // Look for table-of-contents responses
    if (req.url.includes('table-of-contents')) {
      try {
        const data = JSON.parse(req.responseBody);
        if (data.items && Array.isArray(data.items)) {
          api.tocUrl = req.url;
          api.toc = data as TableOfContents;
          api.headers = req.headers;
          log(`[discovery] Found TOC at: ${req.url}`);
        }
      } catch {
        // Not valid JSON
      }
    }

    // Look for node content endpoint — the URL contains /nodes/ and returns JSON
    if (req.url.includes('/nodes/') && req.url.includes('/api/v1/projects/')) {
      try {
        JSON.parse(req.responseBody); // Just validate it's JSON
        // Extract the base URL pattern (everything before the slug)
        const nodeBaseMatch = req.url.match(/(.*\/nodes\/)/);
        if (nodeBaseMatch) {
          api.nodeUrlPattern = nodeBaseMatch[1];
          api.headers = req.headers;
          log(`[discovery] Found node content API base: ${api.nodeUrlPattern}`);
        }
      } catch {
        // Not JSON
      }
    }
  }

  // If we found a TOC URL but not a node pattern, derive it from the TOC URL
  if (api.tocUrl && !api.nodeUrlPattern) {
    const nodeBase = api.tocUrl.replace(/\/table-of-contents.*$/, '/nodes/');
    api.nodeUrlPattern = nodeBase;
    log(`[discovery] Derived node API base from TOC URL: ${nodeBase}`);
  }

  return api;
}

async function extractTocFromSidebar(
  page: Page,
  stoplightUrl: StoplightUrl,
  log: (...args: unknown[]) => void
): Promise<TableOfContents | null> {
  try {
    const items = await page.evaluate(() => {
      const results: Array<{ title: string; slug: string; type: string }> = [];

      const selectors = [
        'nav a[href*="/docs/"]',
        '[class*="sidebar"] a[href*="/docs/"]',
        '[class*="TableOfContents"] a',
        '[data-testid*="sidebar"] a',
        '[class*="navigation"] a[href*="/docs/"]',
        'aside a[href*="/docs/"]',
      ];

      let links: NodeListOf<HTMLAnchorElement> | null = null;
      for (const sel of selectors) {
        const found = document.querySelectorAll<HTMLAnchorElement>(sel);
        if (found.length > 0) {
          links = found;
          break;
        }
      }

      if (!links || links.length === 0) {
        links = document.querySelectorAll<HTMLAnchorElement>('a[href*="/docs/"]');
      }

      const seen = new Set<string>();
      for (const link of links) {
        const href = link.getAttribute('href') || '';
        const title = link.textContent?.trim() || '';
        if (!title || seen.has(href)) continue;
        seen.add(href);

        const match = href.match(/\/docs\/[^/]+\/(.+)/);
        const slug = match ? match[1] : href;

        results.push({ title, slug, type: 'article' });
      }

      return results;
    });

    if (items.length > 0) {
      log(`[discovery] Extracted ${items.length} items from sidebar`);
      return { items: items as TocItem[] };
    }

    log('[discovery] No sidebar items found');
    return null;
  } catch (err) {
    log('[discovery] Error extracting sidebar:', err);
    return null;
  }
}

export async function expandAllSidebarSections(page: Page, verbose: boolean): Promise<void> {
  const log = verbose ? console.log.bind(console) : () => {};

  try {
    let expanded = true;
    let iterations = 0;
    while (expanded && iterations < 20) {
      expanded = await page.evaluate(() => {
        const selectors = [
          '[class*="sidebar"] [class*="expand"]',
          '[class*="sidebar"] [class*="chevron"]',
          '[class*="sidebar"] button[aria-expanded="false"]',
          '[class*="TableOfContents"] [aria-expanded="false"]',
          'nav button[aria-expanded="false"]',
          'aside button[aria-expanded="false"]',
        ];

        let clicked = false;
        for (const sel of selectors) {
          const buttons = document.querySelectorAll<HTMLElement>(sel);
          for (const btn of buttons) {
            btn.click();
            clicked = true;
          }
        }
        return clicked;
      });

      if (expanded) {
        await page.waitForTimeout(500);
        iterations++;
        log(`[discovery] Expanded sidebar sections (iteration ${iterations})`);
      }
    }
  } catch {
    log('[discovery] Could not expand sidebar sections');
  }
}
