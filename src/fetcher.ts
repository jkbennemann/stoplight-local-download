import type { Page } from 'playwright';
import axios from 'axios';
import TurndownService from 'turndown';
import type { StoplightUrl, DiscoveredApi, PageContent, TocItem, ImageRef } from './types.js';

const turndown = new TurndownService({
  headingStyle: 'atx',
  codeBlockStyle: 'fenced',
  bulletListMarker: '-',
});

// Preserve code blocks
turndown.addRule('pre', {
  filter: 'pre',
  replacement(content, node) {
    const el = node as HTMLElement;
    const code = el.querySelector('code');
    const lang = code?.className?.match(/language-(\w+)/)?.[1] || '';
    const text = code?.textContent || el.textContent || content;
    return `\n\`\`\`${lang}\n${text}\n\`\`\`\n`;
  },
});

// Preserve tables better
turndown.addRule('table', {
  filter: 'table',
  replacement(content, node) {
    return '\n' + (node as HTMLElement).outerHTML + '\n';
  },
});

export async function fetchPageContent(
  item: TocItem,
  stoplightUrl: StoplightUrl,
  api: DiscoveredApi,
  page: Page,
  verbose: boolean
): Promise<PageContent | null> {
  const log = verbose ? console.log.bind(console) : () => {};

  // Set Stoplight image base URL for resolving relative image paths
  setStoplightImageBase(api.nodeUrlPattern);

  // Try direct API fetch first (fast path)
  if (api.nodeUrlPattern) {
    const result = await tryApiFetch(item, stoplightUrl, api, log);
    if (result) return result;
  }

  // Fall back to browser rendering
  return await browserFetch(item, stoplightUrl, page, log);
}

async function tryApiFetch(
  item: TocItem,
  stoplightUrl: StoplightUrl,
  api: DiscoveredApi,
  log: (...args: unknown[]) => void
): Promise<PageContent | null> {
  try {
    const url = `${api.nodeUrlPattern}${item.slug}`;
    log(`[fetch] API: ${url}`);

    const response = await axios.get(url, {
      timeout: 15000,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
      },
    });

    const node = response.data;
    if (!node || !node.data) {
      log(`[fetch] API returned no data for: ${item.slug}`);
      return null;
    }

    // Capture branch ID for image URL resolution
    if (node.branch_id && !_stoplightBranchId) {
      setStoplightBranchId(node.branch_id);
    }

    let markdown: string;
    let originalHtml: string | undefined;
    let yamlContent: string | undefined;
    const images: ImageRef[] = [];

    if (item.type === 'article') {
      // Articles have HTML in the data field
      const rawData = typeof node.data === 'string' ? node.data : JSON.stringify(node.data);
      // Strip the stoplight frontmatter if present
      const htmlContent = rawData.replace(/^---\n[\s\S]*?\n---\n/, '');
      // Save original HTML for high-fidelity rendering (navigator)
      originalHtml = htmlContent;
      // Clean up the HTML before conversion
      const cleanedHtml = cleanHtmlForMarkdown(htmlContent);
      markdown = turndown.turndown(cleanedHtml);
      // Post-process: fix double-escaped markdown artifacts
      markdown = postProcessMarkdown(markdown);
      images.push(...extractImageUrls(markdown, stoplightUrl.baseUrl));
      images.push(...extractImageUrlsFromHtml(htmlContent, stoplightUrl.baseUrl));
    } else if (item.type === 'http_service') {
      // API service definition — save the spec as YAML
      const specData = typeof node.data === 'string' ? node.data : JSON.stringify(node.data, null, 2);
      markdown = `# ${node.title || item.title}\n\nAPI Service Definition.\n\nSee the exported YAML/JSON spec file for full details.\n`;
      yamlContent = specData;

      // Also try to get the full bundled spec via export URL
      if (node.links?.export_bundled_file_url) {
        try {
          const exportResp = await axios.get(node.links.export_bundled_file_url, { timeout: 30000 });
          yamlContent = typeof exportResp.data === 'string'
            ? exportResp.data
            : JSON.stringify(exportResp.data, null, 2);
        } catch {
          log(`[fetch] Could not fetch bundled export, using inline spec data`);
        }
      }
    } else if (item.type === 'http_operation') {
      // API endpoint — format the operation data
      const opData = typeof node.data === 'string' ? JSON.parse(node.data) : node.data;
      markdown = formatHttpOperation(node.title || item.title, opData, item.meta);
      // Clean any HTML in the description
      markdown = postProcessMarkdown(markdown);
    } else if (item.type === 'model') {
      // Schema model — format as JSON schema
      const modelData = typeof node.data === 'string' ? JSON.parse(node.data) : node.data;
      markdown = formatModel(node.title || item.title, modelData);
    } else {
      const rawData = typeof node.data === 'string' ? node.data : JSON.stringify(node.data, null, 2);
      markdown = rawData;
    }

    return {
      title: node.title || item.title,
      slug: item.slug,
      type: item.type,
      markdown,
      originalHtml,
      images: deduplicateImages(images),
      rawData: yamlContent ? { yamlContent } : undefined,
    };
  } catch (err: any) {
    log(`[fetch] API failed for ${item.slug}: ${err.message || err}`);
    return null;
  }
}

/**
 * Clean HTML before Turndown conversion to prevent double-escaping.
 * The Stoplight content often has markdown syntax inside styled <span> tags.
 */
function cleanHtmlForMarkdown(html: string): string {
  let cleaned = html;

  // Remove purely decorative span wrappers that contain markdown
  // e.g., <span style="color:#5A5A5A;...">**text**</span>
  cleaned = cleaned.replace(/<span[^>]*style="[^"]*"[^>]*>([\s\S]*?)<\/span>/gi, '$1');

  // Remove empty styling spans
  cleaned = cleaned.replace(/<span[^>]*>\s*<\/span>/gi, '');

  // Convert <br> and <br/> to newlines
  cleaned = cleaned.replace(/<br\s*\/?>/gi, '\n');

  return cleaned;
}

/**
 * Fix common markdown artifacts after Turndown conversion.
 */
function postProcessMarkdown(md: string): string {
  let result = md;

  // Fix double-escaped bold: \*\*word\*\* → **word**
  result = result.replace(/\\\*\\\*(.+?)\\\*\\\*/g, '**$1**');

  // Fix escaped backticks: \`code\` → `code`
  result = result.replace(/\\`([^`]+)\\`/g, '`$1`');

  // Fix escaped underscores inside backtick code: `brand\_name` → `brand_name`
  result = result.replace(/`([^`]*)\\_([^`]*)`/g, (match) => match.replace(/\\_/g, '_'));

  // Fix escaped horizontal rules: \--- → ---
  result = result.replace(/^\\---$/gm, '---');

  // Fix escaped brackets in links: \[text\](url) → [text](url)
  result = result.replace(/\\\[([^\]]+)\\\]\(([^)]+)\)/g, '[$1]($2)');

  // Fix escaped ordered list numbers: 1\. → 1.
  result = result.replace(/(\d+)\\\./g, '$1.');

  // Remove excessive blank lines (3+ → 2)
  result = result.replace(/\n{3,}/g, '\n\n');

  // Trim trailing whitespace per line
  result = result.replace(/[ \t]+$/gm, '');

  return result;
}

function formatHttpOperation(title: string, data: any, method?: string): string {
  const lines: string[] = [];
  lines.push(`# ${title}\n`);

  if (method) {
    lines.push(`**Method:** \`${method.toUpperCase()}\`\n`);
  }

  if (data.method && data.path) {
    lines.push(`\`${data.method.toUpperCase()} ${data.path}\`\n`);
  }

  if (data.description) {
    // Description may contain HTML — convert it
    const desc = cleanHtmlForMarkdown(data.description);
    lines.push(turndown.turndown(desc) + '\n');
  }

  if (data.summary && data.summary !== data.description) {
    lines.push(`> ${data.summary}\n`);
  }

  // Request parameters
  if (data.request) {
    if (data.request.headers?.length) {
      lines.push('## Request Headers\n');
      for (const h of data.request.headers) {
        const schema = resolveRef(h.schema, data) || h.schema;
        lines.push(`- **${h.name}** (\`${schema?.type || 'string'}\`${h.required ? ', required' : ''}): ${h.description || ''}`);
      }
      lines.push('');
    }
    if (data.request.path?.length) {
      lines.push('## Path Parameters\n');
      for (const p of data.request.path) {
        const schema = resolveRef(p.schema, data) || p.schema;
        lines.push(`- **${p.name}** (\`${schema?.type || 'string'}\`${p.required ? ', required' : ''}): ${p.description || ''}`);
      }
      lines.push('');
    }
    if (data.request.query?.length) {
      lines.push('## Query Parameters\n');
      for (const q of data.request.query) {
        const schema = resolveRef(q.schema, data) || q.schema;
        lines.push(`- **${q.name}** (\`${schema?.type || 'string'}\`${q.required ? ', required' : ''}): ${q.description || ''}`);
      }
      lines.push('');
    }
    if (data.request.body) {
      lines.push('## Request Body\n');
      const body = resolveRefDeep(data.request.body, data);
      lines.push('```json');
      lines.push(cleanJsonOutput(JSON.stringify(body, null, 2)));
      lines.push('```\n');
    }
  }

  // Responses
  if (data.responses?.length) {
    lines.push('## Responses\n');
    for (const resp of data.responses) {
      const resolved = resolveRefDeep(resp, data);
      const code = resolved.code || resolved.statusCode || '';
      const desc = resolved.description || '';
      lines.push(`### ${code}${code && desc ? ' - ' : ''}${desc}\n`);

      const contents = resolved.contents || resolved.content;
      if (Array.isArray(contents) && contents.length) {
        for (const c of contents) {
          if (c.schema) {
            const schema = resolveRefDeep(c.schema, data);
            lines.push('```json');
            lines.push(cleanJsonOutput(JSON.stringify(schema, null, 2)));
            lines.push('```\n');
          }
        }
      }
    }
  }

  // Fallback: dump the raw data if we didn't format much
  if (lines.length <= 3) {
    lines.push('```json');
    lines.push(cleanJsonOutput(JSON.stringify(data, null, 2)));
    lines.push('```');
  }

  return lines.join('\n');
}

function formatModel(title: string, data: any): string {
  const lines: string[] = [];
  lines.push(`# ${title}\n`);

  if (data.description) {
    lines.push(data.description + '\n');
  }

  // Show properties if it's a JSON Schema object
  if (data.properties) {
    lines.push('## Properties\n');
    for (const [name, prop] of Object.entries(data.properties)) {
      const p = prop as any;
      const required = data.required?.includes(name) ? ' *(required)*' : '';
      lines.push(`- **${name}** (\`${p.type || 'any'}\`)${required}: ${p.description || ''}`);
    }
    lines.push('');
  }

  lines.push('## Schema\n');
  lines.push('```json');
  lines.push(JSON.stringify(data, null, 2));
  lines.push('```');

  return lines.join('\n');
}

/**
 * Strip Stoplight-internal metadata from a JSON object, then re-serialize.
 */
function cleanJsonOutput(json: string): string {
  try {
    const obj = JSON.parse(json);
    stripMetadata(obj);
    return JSON.stringify(obj, null, 2);
  } catch {
    return json;
  }
}

function stripMetadata(obj: any): void {
  if (!obj || typeof obj !== 'object') return;
  if (Array.isArray(obj)) {
    for (const item of obj) stripMetadata(item);
    return;
  }
  delete obj['x-stoplight'];
  for (const val of Object.values(obj)) stripMetadata(val);
}

/**
 * Resolve a $ref chain (follow up to 10 hops to handle multi-level indirection).
 */
function resolveRef(obj: any, root: any): any {
  let current = obj;
  const seen = new Set<string>();

  for (let i = 0; i < 10; i++) {
    if (!current || typeof current !== 'object' || !current['$ref']) break;

    const ref = current['$ref'] as string;
    if (!ref.startsWith('#/') || seen.has(ref)) break;
    seen.add(ref);

    const parts = ref.substring(2).split('/');
    let target: any = root;
    for (const part of parts) {
      if (!target || typeof target !== 'object') { target = null; break; }
      target = target[part];
    }

    if (!target) break;
    current = target;
  }

  return current;
}

/**
 * Recursively resolve $ref references and strip internal metadata.
 * depth limits structural recursion, not ref following.
 */
function resolveRefDeep(obj: any, root: any, depth = 0): any {
  if (depth > 8 || !obj || typeof obj !== 'object') return obj;

  // Resolve any $ref first (ref chain following is unlimited via resolveRef)
  const resolved = obj['$ref'] ? resolveRef(obj, root) : obj;
  if (!resolved || typeof resolved !== 'object') return resolved;

  if (Array.isArray(resolved)) {
    return resolved.map(item => resolveRefDeep(item, root, depth + 1));
  }

  const result: Record<string, any> = {};
  for (const [key, val] of Object.entries(resolved)) {
    if (key === '__bundled__' || key === 'x-stoplight') continue;
    result[key] = resolveRefDeep(val, root, depth + 1);
  }
  return result;
}

async function browserFetch(
  item: TocItem,
  stoplightUrl: StoplightUrl,
  page: Page,
  log: (...args: unknown[]) => void
): Promise<PageContent | null> {
  const url = `${stoplightUrl.baseUrl}/docs/${stoplightUrl.project}/${item.slug}`;

  try {
    log(`[fetch] Browser: ${url}`);
    await page.goto(url, { waitUntil: 'load', timeout: 30000 });
    await page.waitForTimeout(3000);

    const result = await page.evaluate(() => {
      const contentSelectors = [
        'article',
        '[class*="Article"]',
        '[class*="MarkdownViewer"]',
        'main [class*="content"]',
        '[class*="Page__content"]',
        'main',
      ];

      let contentEl: Element | null = null;
      for (const sel of contentSelectors) {
        contentEl = document.querySelector(sel);
        if (contentEl) break;
      }

      if (!contentEl) contentEl = document.querySelector('main') || document.body;

      const titleEl =
        contentEl.querySelector('h1') ||
        document.querySelector('h1') ||
        document.querySelector('[class*="title"]');

      return {
        html: contentEl.innerHTML,
        title: titleEl?.textContent?.trim() || document.title,
      };
    });

    const markdown = turndown.turndown(result.html);
    const images = [
      ...extractImageUrls(markdown, stoplightUrl.baseUrl),
      ...extractImageUrlsFromHtml(result.html, stoplightUrl.baseUrl),
    ];

    return {
      title: result.title || item.title,
      slug: item.slug,
      type: item.type,
      markdown,
      images: deduplicateImages(images),
    };
  } catch (err) {
    log(`[fetch] Browser failed for ${item.title}:`, err);
    return null;
  }
}

function extractImageUrls(markdown: string, baseUrl: string): ImageRef[] {
  const images: ImageRef[] = [];
  const imgRegex = /!\[[^\]]*\]\(([^)]+)\)/g;
  let match;
  while ((match = imgRegex.exec(markdown)) !== null) {
    const url = resolveUrl(match[1], baseUrl);
    if (url) images.push({ originalUrl: url, localPath: urlToLocalPath(url) });
  }
  return images;
}

function extractImageUrlsFromHtml(html: string, baseUrl: string): ImageRef[] {
  const images: ImageRef[] = [];
  const imgRegex = /<img[^>]+src="([^"]+)"/g;
  let match;
  while ((match = imgRegex.exec(html)) !== null) {
    const url = resolveUrl(match[1], baseUrl);
    if (url) images.push({ originalUrl: url, localPath: urlToLocalPath(url) });
  }
  return images;
}

// Cached Stoplight image base URL for resolving relative image paths
let _stoplightImageBase: string | null = null;
let _stoplightBranchId: string | null = null;

function setStoplightImageBase(nodeUrlPattern: string | null): void {
  if (!nodeUrlPattern) return;
  const match = nodeUrlPattern.match(/(https?:\/\/[^/]+\/api\/v1\/projects\/[^/]+)/);
  if (match) _stoplightImageBase = match[1];
}

function setStoplightBranchId(branchId: string): void {
  _stoplightBranchId = branchId;
}

function resolveUrl(url: string, baseUrl: string): string | null {
  if (url.startsWith('data:')) return null;
  if (url.startsWith('http://') || url.startsWith('https://')) return url;
  if (url.startsWith('//')) return `https:${url}`;
  if (url.startsWith('/') && baseUrl) return `${baseUrl}${url}`;
  // Handle Stoplight relative image paths like ../assets/images/file.png
  if (url.startsWith('../assets/images/') || url.startsWith('./assets/images/')) {
    const filename = url.replace(/^\.\.\//, '').replace(/^\.\//, '');
    // Use Stoplight image API: /api/v1/projects/{id}/branches/{branchId}/images/%2F{encoded-path}
    if (_stoplightImageBase && _stoplightBranchId) {
      const encodedPath = encodeURIComponent('/' + filename);
      return `${_stoplightImageBase}/branches/${_stoplightBranchId}/images/${encodedPath}`;
    }
    if (baseUrl) return `${baseUrl}/${filename}`;
  }
  // Other relative paths
  if (baseUrl && (url.startsWith('../') || url.startsWith('./'))) {
    return `${baseUrl}/${url.replace(/^\.\.\//, '')}`;
  }
  return null;
}

function urlToLocalPath(url: string): string {
  try {
    const parsed = new URL(url);
    // Use the full pathname (minus leading /) to avoid collisions between different paths
    const pathName = parsed.pathname.replace(/^\//, '') || 'image';
    return pathName.replace(/[^a-zA-Z0-9._-]/g, '_');
  } catch {
    return 'image_' + Math.random().toString(36).substring(7);
  }
}

function deduplicateImages(images: ImageRef[]): ImageRef[] {
  const seen = new Set<string>();
  return images.filter((img) => {
    if (seen.has(img.originalUrl)) return false;
    seen.add(img.originalUrl);
    return true;
  });
}
