import * as fs from 'fs';
import * as path from 'path';
import { marked } from 'marked';
import { slugToFilename, parseFrontmatter, discoverProjects } from './utils.js';

// Strip raw HTML from marked output to prevent XSS
marked.use({
  renderer: {
    html(_token) {
      // Return raw HTML as-is only for safe inline elements
      const html = typeof _token === 'string' ? _token : _token.raw || '';
      // Allow safe inline HTML (br, hr, img, b, i, em, strong, span, etc.)
      if (/^<\/?(br|hr|img|b|i|em|strong|span|div|p|h[1-6]|ul|ol|li|a|table|thead|tbody|tr|th|td|blockquote|pre|code|sup|sub)\b/i.test(html)) {
        return html;
      }
      // Strip potentially dangerous elements (script, iframe, object, embed, etc.)
      return '';
    },
  },
});

interface NavProject {
  name: string;
  org: string;
  toc: NavTocItem[];
  pages: Record<string, NavPage>;
}

interface NavTocItem {
  title: string;
  slug?: string;
  type: string;
  meta?: string;
  items?: NavTocItem[];
}

interface NavPage {
  title: string;
  type: string;
  html: string;
  searchText: string;
}

/**
 * Discover all downloaded Stoplight projects in a directory.
 * Looks for directories containing an INDEX.md file.
 */
/**
 * Parse a downloaded project directory into a NavProject.
 */
function loadProject(projectDir: string): NavProject | null {
  const indexPath = path.join(projectDir, 'INDEX.md');
  if (!fs.existsSync(indexPath)) return null;

  const name = path.basename(projectDir);

  // Build image lookup: map all possible path references to base64 data URIs
  const imageMap = buildImageMap(projectDir);

  // Load all pages — prefer original HTML (html/) over markdown fallback
  const pages: Record<string, NavPage> = {};
  const htmlDir = path.join(projectDir, 'html');
  const hasHtmlDir = fs.existsSync(htmlDir);
  const subDirs = ['docs', 'api-reference'];

  for (const subDir of subDirs) {
    const dir = path.join(projectDir, subDir);
    if (!fs.existsSync(dir)) continue;

    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith('.md')) continue;

      const content = fs.readFileSync(path.join(dir, file), 'utf-8');
      const { frontmatter, body } = parseFrontmatter(content);

      if (!frontmatter.slug) continue;

      let html: string;

      // Try to use original HTML file (Stoplight's markdown-HTML hybrid format)
      const htmlFile = path.join(htmlDir, file.replace('.md', '.html'));
      if (hasHtmlDir && fs.existsSync(htmlFile)) {
        const rawHtml = fs.readFileSync(htmlFile, 'utf-8');
        const cleaned = cleanStoplightHtml(rawHtml);
        html = marked.parse(cleaned) as string;
      } else {
        const fixedBody = fixMarkdownTables(body);
        html = marked.parse(fixedBody) as string;
      }

      // Embed images as base64 data URIs (fully self-contained, no path issues)
      html = embedImages(html, imageMap);

      const searchText = stripHtml(html).toLowerCase();

      pages[frontmatter.slug] = {
        title: frontmatter.title || file.replace('.md', ''),
        type: frontmatter.type || 'article',
        html,
        searchText,
      };
    }
  }

  // Build TOC from INDEX.md
  const toc = buildTocFromIndex(path.join(projectDir, 'INDEX.md'), pages);

  return { name, org: '', toc, pages };
}

/**
 * Build a TOC structure from the INDEX.md file.
 */
function buildTocFromIndex(indexPath: string, pages: Record<string, NavPage>): NavTocItem[] {
  const content = fs.readFileSync(indexPath, 'utf-8');
  const lines = content.split('\n');
  const root: NavTocItem[] = [];
  let currentGroup: NavTocItem | null = null;

  for (const line of lines) {
    // Group headers: ## TITLE
    const groupMatch = line.match(/^#{1,3}\s+(.+)$/);
    if (groupMatch && !groupMatch[1].startsWith('Table of')) {
      currentGroup = { title: groupMatch[1].trim(), type: 'group', items: [] };
      root.push(currentGroup);
      continue;
    }

    // Page links: - [Title](subdir/filename.md) `METHOD`
    const linkMatch = line.match(/^\s*-\s+\[(.+?)\]\((.+?\.md)\)(?:\s+`(\w+)`)?/);
    if (linkMatch) {
      const title = linkMatch[1];
      const filePath = linkMatch[2];
      const method = linkMatch[3];

      // Find the slug by matching the filename to a page
      const filename = path.basename(filePath, '.md');
      const slug = Object.keys(pages).find(s => slugToFilename(s) === filename);

      const item: NavTocItem = {
        title,
        slug: slug || filename,
        type: slug && pages[slug] ? pages[slug].type : 'article',
        meta: method?.toLowerCase(),
      };

      if (currentGroup) {
        currentGroup.items!.push(item);
      } else {
        root.push(item);
      }
    }
  }

  return root;
}

/**
 * Clean Stoplight's markdown-HTML hybrid content for rendering with marked.
 * Stoplight content mixes HTML tags (spans, headings) with markdown syntax (tables, bold, links).
 * We strip the decorative HTML wrappers and let marked process the markdown.
 */
function cleanStoplightHtml(raw: string): string {
  let cleaned = raw;

  // Remove <html> wrapper
  cleaned = cleaned.replace(/^<html>\s*/i, '').replace(/\s*<\/html>\s*$/i, '');

  // Remove purely decorative span wrappers (preserve content)
  cleaned = cleaned.replace(/<span[^>]*style="[^"]*"[^>]*>([\s\S]*?)<\/span>/gi, '$1');
  cleaned = cleaned.replace(/<span[^>]*>\s*<\/span>/gi, '');

  // Convert <br> to newlines ONLY outside of table rows
  // First, protect table rows (lines containing pipes) by marking <br> inside them
  const lines = cleaned.split('\n');
  const processed = lines.map(line => {
    const hasPipeTable = line.includes('|') && (line.match(/\|/g) || []).length >= 2;
    if (hasPipeTable) {
      // Inside a table row: convert <br> to space and <li> to inline bullet
      return line
        .replace(/<br\s*\/?>/gi, ' ')
        .replace(/<li>([\s\S]*?)<\/li>/gi, '• $1 ')
        .replace(/<\/?[uo]l[^>]*>/gi, ' ');
    } else {
      // Outside table: convert normally
      return line
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<li>([\s\S]*?)<\/li>/gi, '- $1\n')
        .replace(/<\/?[uo]l[^>]*>/gi, '\n');
    }
  });
  cleaned = processed.join('\n');

  // Preserve heading tags but ensure blank lines around them for marked
  cleaned = cleaned.replace(/(<h[1-6][^>]*>)/gi, '\n\n$1');
  cleaned = cleaned.replace(/(<\/h[1-6]>)/gi, '$1\n\n');

  // CRITICAL: Remove leading whitespace from lines that start with HTML tags.
  // Marked treats 4+ spaces of indentation as code blocks, which breaks
  // complex HTML layouts with nested divs.
  cleaned = cleaned.replace(/^[ \t]+(< ?\/?[a-zA-Z])/gm, '$1');

  // Also collapse multi-line style attributes onto one line so marked
  // doesn't split them into code blocks
  cleaned = cleaned.replace(/style="\s*\n([\s\S]*?)"/gi, (match) => {
    return match.replace(/\n\s*/g, ' ');
  });

  // Collapse excessive blank lines
  cleaned = cleaned.replace(/\n{3,}/g, '\n\n');

  return cleaned.trim();
}

const MIME_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
};

/**
 * Build a map of all possible image path references to base64 data URIs.
 * Handles both ../images/filename and ../assets/images/filename patterns.
 */
function buildImageMap(projectDir: string): Map<string, string> {
  const map = new Map<string, string>();
  const imgDir = path.join(projectDir, 'images');
  if (!fs.existsSync(imgDir)) return map;

  for (const file of fs.readdirSync(imgDir)) {
    const filePath = path.join(imgDir, file);
    const data = fs.readFileSync(filePath);

    // Detect MIME type: try extension first, then file magic bytes
    let mime: string | undefined | null = MIME_TYPES[path.extname(file).toLowerCase()];
    if (!mime) mime = detectMimeFromBytes(data);
    if (!mime) continue;

    const dataUri = `data:${mime};base64,${data.toString('base64')}`;

    // Map all the different ways this image might be referenced
    map.set(`../images/${file}`, dataUri);
    map.set(`images/${file}`, dataUri);
  }

  return map;
}

function detectMimeFromBytes(data: Buffer): string | null {
  if (data.length < 4) return null;
  // PNG: 89 50 4E 47
  if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4E && data[3] === 0x47) return 'image/png';
  // JPEG: FF D8 FF
  if (data[0] === 0xFF && data[1] === 0xD8 && data[2] === 0xFF) return 'image/jpeg';
  // GIF: 47 49 46 38
  if (data[0] === 0x47 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x38) return 'image/gif';
  // WebP: 52 49 46 46 ... 57 45 42 50
  if (data[0] === 0x52 && data[1] === 0x49 && data.length > 11 && data[8] === 0x57 && data[9] === 0x45) return 'image/webp';
  // SVG: starts with < (text)
  if (data[0] === 0x3C && data.toString('utf-8', 0, 100).includes('<svg')) return 'image/svg+xml';
  return null;
}

/**
 * Replace image src attributes with base64 data URIs from the map.
 */
function embedImages(html: string, imageMap: Map<string, string>): string {
  return html.replace(/src=["']([^"']+)["']/g, (match, srcPath) => {
    // Try exact match
    const dataUri = imageMap.get(srcPath);
    if (dataUri) return `src="${dataUri}"`;

    // Try with ../images/ prefix stripped
    const stripped = srcPath.replace(/^\.\.\/images\//, 'images/');
    const dataUri2 = imageMap.get(stripped);
    if (dataUri2) return `src="${dataUri2}"`;

    // Fuzzy match: extract original filename from srcPath and match against
    // downloaded filenames (which may have URL-encoded chars converted to underscores)
    const filename = srcPath.split('/').pop();
    if (filename) {
      // Normalize the filename: spaces→_20, /→_2F, etc. (how urlToLocalPath encodes)
      const normalized = filename.replace(/ /g, '_20').replace(/[^a-zA-Z0-9._-]/g, '_');
      for (const [key, value] of imageMap) {
        const keyFile = key.split('/').pop() || '';
        // Match by exact filename or normalized filename
        if (keyFile === filename || keyFile.includes(normalized)) {
          return `src="${value}"`;
        }
      }
    }

    return match; // No match, keep original
  });
}

/**
 * Try to fix malformed pipe-tables that got squished onto single lines.
 * GFM tables need each row on its own line with a separator row.
 */
function fixMarkdownTables(md: string): string {
  // Match lines that contain pipe-separated content with a separator row inline
  // Pattern: "Header1 | Header2 ----|---- Row1 | Row2"
  return md.replace(
    /^(.+?\|.+?)\s+([-|:]+[-| :]+)\s+(.+)$/gm,
    (match, headerPart, separator, bodyPart) => {
      // Validate this looks like a table separator
      const sepCells = separator.split('|').map((s: string) => s.trim());
      if (!sepCells.every((c: string) => /^:?-+:?$/.test(c) || c === '')) return match;

      // Split the body into rows by detecting "content | content" patterns
      // This is a heuristic - look for content followed by newline-like boundaries
      const headerLine = headerPart.trim();
      const sepLine = separator.trim();

      // Count columns from separator
      const colCount = sepLine.split('|').length;

      // Try to split the remaining content into rows
      const bodyLines = splitTableRows(bodyPart, colCount);

      return headerLine + '\n' + sepLine + '\n' + bodyLines.join('\n');
    }
  );
}

function splitTableRows(body: string, colCount: number): string[] {
  // Simple approach: split by pipe and re-group into rows of colCount
  const cells = body.split('|').map(c => c.trim());
  const rows: string[] = [];

  for (let i = 0; i < cells.length; i += colCount) {
    const rowCells = cells.slice(i, i + colCount);
    if (rowCells.length === colCount) {
      rows.push(rowCells.join(' | '));
    } else if (rowCells.join('').trim()) {
      rows.push(rowCells.join(' | '));
    }
  }

  return rows;
}

function stripHtml(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[^;]+;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Generate the self-contained navigator HTML file.
 */
export function generateNavigator(baseDir: string, outputPath: string): void {
  console.log('\n🧭 Generating Documentation Navigator\n');

  const projectDirs = discoverProjects(baseDir);
  if (projectDirs.length === 0) {
    console.error('  No downloaded projects found. Run the download command first.');
    process.exit(1);
  }

  console.log(`  Found ${projectDirs.length} project(s):`);
  const projects: NavProject[] = [];
  for (const dir of projectDirs) {
    const project = loadProject(dir);
    if (project) {
      projects.push(project);
      console.log(`    - ${project.name} (${Object.keys(project.pages).length} pages)`);
    }
  }

  if (projects.length === 0) {
    console.error('  No valid projects found.');
    process.exit(1);
  }

  // Serialize and embed into HTML
  const dataJson = JSON.stringify(projects);
  const html = buildHtml(dataJson, projects.length > 1);

  fs.writeFileSync(outputPath, html, 'utf-8');
  const sizeMB = (Buffer.byteLength(html, 'utf-8') / 1024 / 1024).toFixed(1);
  console.log(`\n  ✓ Navigator generated: ${outputPath} (${sizeMB} MB)`);
  console.log(`  Open in any browser to browse your documentation.\n`);
}

function buildHtml(dataJson: string, multiProject: boolean): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Documentation Navigator</title>
<style>
${CSS}
</style>
</head>
<body>
<aside id="sidebar">
  <div class="sidebar-header">
    <h1 class="logo">Docs Navigator</h1>
    ${multiProject ? '<select id="project-select"></select>' : ''}
    <input type="text" id="search" placeholder="Search docs..." autocomplete="off" />
  </div>
  <nav id="toc"></nav>
</aside>
<main id="content">
  <article id="page">
    <div class="welcome">
      <h1>Documentation Navigator</h1>
      <p>Select a page from the sidebar to get started.</p>
    </div>
  </article>
</main>
<button id="sidebar-toggle" aria-label="Toggle sidebar">&#9776;</button>
<script>
const DATA = ${dataJson};
${JS}
</script>
</body>
</html>`;
}

// ─── Embedded CSS ───────────────────────────────────────────────────────────

const CSS = `
:root {
  --bg: #ffffff;
  --bg-alt: #f6f8fa;
  --bg-sidebar: #1e1e2e;
  --text: #24292f;
  --text-muted: #656d76;
  --text-sidebar: #cdd6f4;
  --text-sidebar-muted: #7f849c;
  --accent: #2f81f7;
  --accent-hover: #1f6feb;
  --border: #d0d7de;
  --code-bg: #f0f2f5;
  --method-get: #22c55e;
  --method-post: #3b82f6;
  --method-put: #f59e0b;
  --method-patch: #f59e0b;
  --method-delete: #ef4444;
  --sidebar-width: 300px;
  --sidebar-active: rgba(47, 129, 247, 0.15);
  --search-bg: rgba(255,255,255,0.08);
}

* { margin: 0; padding: 0; box-sizing: border-box; }

body {
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif;
  color: var(--text);
  background: var(--bg);
  display: flex;
  min-height: 100vh;
}

/* ─── Sidebar ─── */
#sidebar {
  width: var(--sidebar-width);
  min-width: var(--sidebar-width);
  background: var(--bg-sidebar);
  color: var(--text-sidebar);
  display: flex;
  flex-direction: column;
  height: 100vh;
  position: sticky;
  top: 0;
  overflow: hidden;
  z-index: 10;
}

.sidebar-header {
  padding: 16px;
  border-bottom: 1px solid rgba(255,255,255,0.06);
  flex-shrink: 0;
}

.logo {
  font-size: 15px;
  font-weight: 600;
  letter-spacing: -0.3px;
  margin-bottom: 12px;
  color: var(--text-sidebar);
}

#project-select {
  width: 100%;
  padding: 7px 10px;
  border: 1px solid rgba(255,255,255,0.1);
  border-radius: 6px;
  background: var(--search-bg);
  color: var(--text-sidebar);
  font-size: 13px;
  margin-bottom: 10px;
  outline: none;
}
#project-select:focus { border-color: var(--accent); }
#project-select option { background: var(--bg-sidebar); color: var(--text-sidebar); }

#search {
  width: 100%;
  padding: 8px 12px;
  border: 1px solid rgba(255,255,255,0.1);
  border-radius: 6px;
  background: var(--search-bg);
  color: var(--text-sidebar);
  font-size: 13px;
  outline: none;
}
#search::placeholder { color: var(--text-sidebar-muted); }
#search:focus { border-color: var(--accent); }

#toc {
  flex: 1;
  overflow-y: auto;
  padding: 8px 0;
}

.toc-group {
  padding: 18px 16px 6px;
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.5px;
  color: var(--text-sidebar-muted);
}

.toc-item {
  display: flex;
  align-items: center;
  padding: 6px 16px;
  cursor: pointer;
  font-size: 13px;
  color: var(--text-sidebar);
  text-decoration: none;
  border-left: 2px solid transparent;
  transition: background 0.1s, border-color 0.1s;
  gap: 8px;
}
.toc-item:hover { background: rgba(255,255,255,0.04); }
.toc-item.active {
  background: var(--sidebar-active);
  border-left-color: var(--accent);
  color: #ffffff;
}

.toc-item .method-badge {
  font-size: 9px;
  font-weight: 700;
  padding: 2px 5px;
  border-radius: 3px;
  text-transform: uppercase;
  flex-shrink: 0;
  font-family: monospace;
}
.method-get { background: var(--method-get); color: #fff; }
.method-post { background: var(--method-post); color: #fff; }
.method-put { background: var(--method-put); color: #fff; }
.method-patch { background: var(--method-patch); color: #fff; }
.method-delete { background: var(--method-delete); color: #fff; }

.toc-item .title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.search-result { opacity: 0.5; }
.search-result.match { opacity: 1; }

/* ─── Main Content ─── */
main {
  flex: 1;
  min-width: 0;
  padding: 40px 60px;
  max-width: 900px;
}

.welcome { text-align: center; padding: 80px 20px; color: var(--text-muted); }
.welcome h1 { font-size: 24px; margin-bottom: 8px; color: var(--text); }

article h1 { font-size: 28px; font-weight: 600; margin-bottom: 16px; line-height: 1.3; }
article h2 { font-size: 22px; font-weight: 600; margin: 32px 0 12px; padding-bottom: 6px; border-bottom: 1px solid var(--border); }
article h3 { font-size: 18px; font-weight: 600; margin: 24px 0 8px; }
article h4, article h5, article h6 { font-size: 15px; font-weight: 600; margin: 20px 0 8px; }
article p { margin: 8px 0; line-height: 1.7; font-size: 15px; }
article a { color: var(--accent); text-decoration: none; }
article a:hover { text-decoration: underline; }
article ul, article ol { margin: 8px 0 8px 24px; font-size: 15px; line-height: 1.7; }
article li { margin: 4px 0; }
article hr { border: none; border-top: 1px solid var(--border); margin: 24px 0; }
article blockquote {
  border-left: 3px solid var(--accent);
  padding: 8px 16px;
  margin: 12px 0;
  background: var(--bg-alt);
  border-radius: 0 6px 6px 0;
  color: var(--text-muted);
}
article strong { font-weight: 600; }
article img { max-width: 100%; border-radius: 8px; margin: 12px 0; }

/* Code */
article code {
  font-family: 'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, monospace;
  font-size: 13px;
  background: var(--code-bg);
  padding: 2px 6px;
  border-radius: 4px;
}
article pre {
  background: #1e1e2e;
  color: #cdd6f4;
  padding: 16px;
  border-radius: 8px;
  overflow-x: auto;
  margin: 12px 0;
  line-height: 1.5;
}
article pre code {
  background: none;
  padding: 0;
  color: inherit;
  font-size: 13px;
}

/* Tables */
article table {
  width: 100%;
  border-collapse: collapse;
  margin: 12px 0;
  font-size: 14px;
}
article th, article td {
  border: 1px solid var(--border);
  padding: 8px 12px;
  text-align: left;
}
article th { background: var(--bg-alt); font-weight: 600; }
article table ul, article table ol { margin: 4px 0 4px 16px; }
article table li { margin: 2px 0; }

/* ─── Sidebar Toggle (mobile) ─── */
#sidebar-toggle {
  display: none;
  position: fixed;
  top: 12px;
  left: 12px;
  z-index: 20;
  background: var(--bg-sidebar);
  color: var(--text-sidebar);
  border: none;
  border-radius: 6px;
  padding: 8px 12px;
  font-size: 18px;
  cursor: pointer;
}

@media (max-width: 768px) {
  #sidebar {
    position: fixed;
    left: -300px;
    transition: left 0.2s;
    height: 100vh;
  }
  #sidebar.open { left: 0; }
  #sidebar-toggle { display: block; }
  main { padding: 40px 20px; padding-top: 60px; }
}

/* ─── Scrollbar ─── */
#toc::-webkit-scrollbar { width: 6px; }
#toc::-webkit-scrollbar-track { background: transparent; }
#toc::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.1); border-radius: 3px; }
`;

// ─── Embedded JavaScript ────────────────────────────────────────────────────

const JS = `
(function() {
  let currentProject = 0;
  let currentSlug = null;

  const tocEl = document.getElementById('toc');
  const pageEl = document.getElementById('page');
  const searchEl = document.getElementById('search');
  const selectEl = document.getElementById('project-select');
  const toggleEl = document.getElementById('sidebar-toggle');

  // Initialize project selector
  if (selectEl && DATA.length > 1) {
    DATA.forEach((p, i) => {
      const opt = document.createElement('option');
      opt.value = i;
      opt.textContent = p.name;
      selectEl.appendChild(opt);
    });
    selectEl.addEventListener('change', (e) => {
      currentProject = parseInt(e.target.value);
      renderToc();
      showWelcome();
    });
  }

  // Sidebar toggle for mobile
  if (toggleEl) {
    toggleEl.addEventListener('click', () => {
      document.getElementById('sidebar').classList.toggle('open');
    });
  }

  // Search
  searchEl.addEventListener('input', (e) => {
    const q = e.target.value.toLowerCase().trim();
    const items = tocEl.querySelectorAll('.toc-item');
    if (!q) {
      items.forEach(el => { el.style.display = ''; el.classList.remove('search-result', 'match'); });
      tocEl.querySelectorAll('.toc-group').forEach(el => el.style.display = '');
      return;
    }
    tocEl.querySelectorAll('.toc-group').forEach(el => el.style.display = 'none');
    const project = DATA[currentProject];
    items.forEach(el => {
      const slug = el.dataset.slug;
      const page = project.pages[slug];
      const titleMatch = el.querySelector('.title').textContent.toLowerCase().includes(q);
      const bodyMatch = page && page.searchText.includes(q);
      el.classList.add('search-result');
      if (titleMatch || bodyMatch) {
        el.style.display = '';
        el.classList.add('match');
      } else {
        el.style.display = 'none';
        el.classList.remove('match');
      }
    });
  });

  // Keyboard shortcut: / to focus search
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && document.activeElement !== searchEl) {
      e.preventDefault();
      searchEl.focus();
    }
    if (e.key === 'Escape') {
      searchEl.value = '';
      searchEl.dispatchEvent(new Event('input'));
      searchEl.blur();
    }
  });

  function renderToc() {
    tocEl.innerHTML = '';
    const project = DATA[currentProject];
    buildTocItems(project.toc, tocEl);
  }

  function buildTocItems(items, container) {
    for (const item of items) {
      if (!item.slug && item.type === 'group') {
        const groupEl = document.createElement('div');
        groupEl.className = 'toc-group';
        groupEl.textContent = item.title;
        container.appendChild(groupEl);
        if (item.items) buildTocItems(item.items, container);
        continue;
      }

      const el = document.createElement('div');
      el.className = 'toc-item';
      el.dataset.slug = item.slug || '';

      if (item.meta) {
        const badge = document.createElement('span');
        badge.className = 'method-badge method-' + item.meta;
        badge.textContent = item.meta.toUpperCase();
        el.appendChild(badge);
      }

      const titleSpan = document.createElement('span');
      titleSpan.className = 'title';
      titleSpan.textContent = item.title;
      el.appendChild(titleSpan);

      el.addEventListener('click', () => navigateTo(item.slug));
      container.appendChild(el);

      if (item.items) buildTocItems(item.items, container);
    }
  }

  function navigateTo(slug) {
    if (!slug) return;
    currentSlug = slug;
    const project = DATA[currentProject];
    const page = project.pages[slug];

    // Update active state in sidebar
    tocEl.querySelectorAll('.toc-item').forEach(el => {
      el.classList.toggle('active', el.dataset.slug === slug);
    });

    if (page) {
      pageEl.innerHTML = '<h1>' + escapeHtml(page.title) + '</h1>' + page.html;
    } else {
      pageEl.innerHTML = '<div class="welcome"><h1>Page Not Found</h1><p>This page could not be loaded.</p></div>';
    }

    // Close sidebar on mobile
    document.getElementById('sidebar').classList.remove('open');

    // Scroll to top
    window.scrollTo(0, 0);
  }

  function showWelcome() {
    currentSlug = null;
    tocEl.querySelectorAll('.toc-item').forEach(el => el.classList.remove('active'));
    const project = DATA[currentProject];
    pageEl.innerHTML = '<div class="welcome"><h1>' + escapeHtml(project.name) + '</h1><p>' + Object.keys(project.pages).length + ' pages. Select a page from the sidebar.</p></div>';
  }

  function escapeHtml(str) {
    const d = document.createElement('div');
    d.textContent = str;
    return d.innerHTML;
  }

  // Initial render
  renderToc();

  // Auto-navigate to first page
  const firstSlug = findFirstSlug(DATA[currentProject].toc);
  if (firstSlug) navigateTo(firstSlug);
  else showWelcome();

  function findFirstSlug(items) {
    for (const item of items) {
      if (item.slug) return item.slug;
      if (item.items) {
        const found = findFirstSlug(item.items);
        if (found) return found;
      }
    }
    return null;
  }
})();
`;
