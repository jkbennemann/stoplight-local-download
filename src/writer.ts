import * as fs from 'fs';
import * as path from 'path';
import axios from 'axios';
import type { PageContent, ImageRef, TocItem, TableOfContents } from './types.js';

export async function writePageContent(
  content: PageContent,
  outputDir: string,
  verbose: boolean
): Promise<void> {
  const log = verbose ? console.log.bind(console) : () => {};

  // Determine subdirectory based on content type
  let subDir: string;
  if (content.type === 'http_operation' || content.type === 'http_service' || content.type === 'model') {
    subDir = 'api-reference';
  } else {
    subDir = 'docs';
  }

  const dir = path.join(outputDir, subDir);
  fs.mkdirSync(dir, { recursive: true });

  const filename = slugToFilename(content.slug) + '.md';
  const filePath = path.join(dir, filename);

  // Build markdown with frontmatter
  let md = `---\ntitle: "${escapeYaml(content.title)}"\nslug: "${content.slug}"\ntype: ${content.type}\n---\n\n`;

  // Replace image URLs with local paths
  let body = content.markdown;
  for (const img of content.images) {
    body = body.split(img.originalUrl).join(`../images/${img.localPath}`);
  }

  md += body;
  fs.writeFileSync(filePath, md, 'utf-8');
  log(`[writer] Wrote: ${filePath}`);

  // Write original HTML alongside markdown (for high-fidelity navigator rendering)
  if (content.originalHtml) {
    const htmlDir = path.join(outputDir, 'html');
    fs.mkdirSync(htmlDir, { recursive: true });
    const htmlFilename = slugToFilename(content.slug) + '.html';
    // Replace image URLs in HTML too
    let htmlBody = content.originalHtml;
    for (const img of content.images) {
      htmlBody = htmlBody.split(img.originalUrl).join(`../images/${img.localPath}`);
    }
    fs.writeFileSync(path.join(htmlDir, htmlFilename), htmlBody, 'utf-8');
  }

  // Write YAML/JSON spec if present
  if (content.rawData && (content.rawData as any).yamlContent) {
    const specDir = path.join(outputDir, 'api-specs');
    fs.mkdirSync(specDir, { recursive: true });
    const specFilename = slugToFilename(content.slug) + '.json';
    fs.writeFileSync(
      path.join(specDir, specFilename),
      (content.rawData as any).yamlContent,
      'utf-8'
    );
    log(`[writer] Wrote spec: ${specFilename}`);
  }
}

export async function downloadImages(
  images: ImageRef[],
  outputDir: string,
  verbose: boolean
): Promise<void> {
  const log = verbose ? console.log.bind(console) : () => {};

  if (images.length === 0) return;

  const imgDir = path.join(outputDir, 'images');
  fs.mkdirSync(imgDir, { recursive: true });

  let downloaded = 0;
  let failed = 0;

  for (const img of images) {
    const filePath = path.join(imgDir, img.localPath);
    if (fs.existsSync(filePath)) {
      downloaded++;
      continue;
    }

    try {
      const response = await axios.get(img.originalUrl, {
        responseType: 'arraybuffer',
        timeout: 15000,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
        },
      });
      fs.writeFileSync(filePath, Buffer.from(response.data));
      downloaded++;
      log(`[writer] Image: ${img.localPath}`);
    } catch {
      failed++;
      log(`[writer] Failed image: ${img.originalUrl}`);
    }
  }

  if (failed > 0) {
    console.log(`  ⚠ ${failed} images failed to download`);
  }
}

export function writeTocIndex(
  toc: TableOfContents,
  outputDir: string
): void {
  const lines: string[] = ['# Table of Contents\n'];

  function walk(items: TocItem[], depth: number) {
    for (const item of items) {
      const indent = '  '.repeat(depth);

      if (!item.slug) {
        // Group header (no slug means it's just a section title)
        lines.push(`\n${indent}## ${item.title}\n`);
      } else {
        const subDir = isApiType(item.type) ? 'api-reference' : 'docs';
        const filename = slugToFilename(item.slug) + '.md';
        const methodBadge = item.meta ? ` \`${item.meta.toUpperCase()}\`` : '';
        lines.push(`${indent}- [${item.title}](${subDir}/${filename})${methodBadge}`);
      }

      if (item.items) {
        walk(item.items, depth + 1);
      }
    }
  }

  walk(toc.items, 0);
  fs.writeFileSync(path.join(outputDir, 'INDEX.md'), lines.join('\n'), 'utf-8');
}

function slugToFilename(slug: string): string {
  return slug
    .replace(/\//g, '_')
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .substring(0, 200);
}

function escapeYaml(str: string): string {
  return str.replace(/"/g, '\\"').replace(/\n/g, ' ');
}

function isApiType(type: string): boolean {
  return ['http_operation', 'http_service', 'model'].includes(type);
}
