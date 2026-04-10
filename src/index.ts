#!/usr/bin/env node

import { Command } from 'commander';
import * as fs from 'fs';
import * as path from 'path';
import { parseStoplightUrl } from './url-parser.js';
import { discoverApi } from './discovery.js';
import { fetchPageContent } from './fetcher.js';
import { writePageContent, downloadImages, writeTocIndex } from './writer.js';
import { generateNavigator } from './navigator.js';
import { generateRagOutput } from './rag.js';
import type { TocItem } from './types.js';

const program = new Command();

program
  .name('stoplight-download')
  .description('Download and navigate Stoplight-hosted documentation')
  .version('1.0.0');

// ─── Download command (default) ──────────────────────────────────────────────

program
  .command('download')
  .description('Download documentation from a Stoplight-hosted site')
  .argument('<url>', 'Stoplight documentation URL (e.g. https://org.stoplight.io/docs/project/...)')
  .option('-o, --output <dir>', 'Output directory', './output')
  .option('-v, --verbose', 'Verbose output', false)
  .option('--no-headless', 'Show the browser window (useful for debugging)')
  .action(async (url: string, opts: { output: string; verbose: boolean; headless: boolean }) => {
    try {
      await runDownload(url, opts);
    } catch (err) {
      console.error('Fatal error:', err);
      process.exit(1);
    }
  });

// ─── Navigator command ───────────────────────────────────────────────────────

program
  .command('nav')
  .description('Generate a self-contained HTML navigator for downloaded docs')
  .argument('[dir]', 'Directory containing downloaded docs (or parent with multiple)', './output')
  .option('-o, --output <file>', 'Output HTML file path', './navigator.html')
  .action((dir: string, opts: { output: string }) => {
    const baseDir = path.resolve(dir || './output');
    const outputPath = path.resolve(opts.output);
    generateNavigator(baseDir, outputPath);
  });

// ─── RAG command ─────────────────────────────────────────────────────────────

program
  .command('rag')
  .description('Generate RAG-ready output (CLAUDE.md + chunked JSON) for AI tools')
  .argument('[dir]', 'Directory containing downloaded docs (or parent with multiple)', './output')
  .option('-o, --output <dir>', 'Output directory for RAG files', '.')
  .action((dir: string, opts: { output: string }) => {
    const baseDir = path.resolve(dir || './output');
    const outputDir = path.resolve(opts.output);
    generateRagOutput(baseDir, outputDir);
  });

// ─── Backward compatibility: if first arg looks like a URL, treat as download

const args = process.argv.slice(2);
if (args.length > 0 && args[0].startsWith('http') && !['download', 'nav', 'rag'].includes(args[0])) {
  // Insert 'download' command for backward compat
  process.argv.splice(2, 0, 'download');
}

program.parse();

// ─── Download implementation ─────────────────────────────────────────────────

async function runDownload(
  url: string,
  opts: { output: string; verbose: boolean; headless: boolean }
) {
  const verbose = opts.verbose;

  console.log(`\n📖 Stoplight Documentation Downloader\n`);
  const stoplightUrl = parseStoplightUrl(url);
  console.log(`  Organization: ${stoplightUrl.org}`);
  console.log(`  Project:      ${stoplightUrl.project}`);
  console.log(`  Output:       ${path.resolve(opts.output)}\n`);

  const outputDir = path.resolve(opts.output);
  fs.mkdirSync(outputDir, { recursive: true });

  // Phase 1: Discovery
  console.log('🔍 Phase 1: Discovering API endpoints and page structure...');
  const { api, browser, page } = await discoverApi(stoplightUrl, opts.headless, verbose);

  if (api.toc) {
    const totalItems = countTocItems(api.toc.items);
    console.log(`  ✓ Found ${totalItems} documentation pages`);
    if (api.tocUrl) {
      console.log(`  ✓ Discovered TOC API: ${api.tocUrl.length > 80 ? api.tocUrl.substring(0, 80) + '...' : api.tocUrl}`);
    }
    if (api.nodeUrlPattern) {
      console.log(`  ✓ Discovered content API pattern`);
    }
  } else {
    console.error('  ✗ Failed to discover any pages. The site structure may not be supported.');
    await browser.close();
    process.exit(1);
  }

  writeTocIndex(api.toc!, outputDir);

  // Phase 2: Fetch all pages
  const allItems = flattenTocItems(api.toc!.items);
  console.log(`\n📥 Phase 2: Downloading ${allItems.length} pages...`);

  const allImages: Array<{ originalUrl: string; localPath: string }> = [];
  let succeeded = 0;
  let failed = 0;

  for (let i = 0; i < allItems.length; i++) {
    const item = allItems[i];
    const progress = `[${i + 1}/${allItems.length}]`;

    process.stdout.write(`  ${progress} ${item.title.substring(0, 60).padEnd(60)} `);

    const content = await fetchPageContent(item, stoplightUrl, api, page, verbose);

    if (content) {
      await writePageContent(content, outputDir, verbose);
      allImages.push(...content.images);
      succeeded++;
      process.stdout.write('✓\n');
    } else {
      failed++;
      process.stdout.write('✗\n');
    }
  }

  // Phase 3: Download images
  const uniqueImages = deduplicateByUrl(allImages);
  if (uniqueImages.length > 0) {
    console.log(`\n🖼  Phase 3: Downloading ${uniqueImages.length} images...`);
    await downloadImages(uniqueImages, outputDir, verbose);
    console.log(`  ✓ Images downloaded`);
  }

  await browser.close();

  console.log(`\n✅ Download complete!`);
  console.log(`  Pages downloaded: ${succeeded}`);
  if (failed > 0) console.log(`  Pages failed:     ${failed}`);
  console.log(`  Images:           ${uniqueImages.length}`);
  console.log(`  Output directory:  ${outputDir}`);
  console.log(`\n  Next steps:`);
  console.log(`    npx tsx src/index.ts nav ${opts.output}    — Generate HTML navigator`);
  console.log(`    npx tsx src/index.ts rag ${opts.output}    — Generate RAG output for AI tools\n`);
}

function flattenTocItems(items: TocItem[]): TocItem[] {
  const result: TocItem[] = [];
  for (const item of items) {
    if (item.slug) {
      result.push(item);
    }
    if (item.items) {
      result.push(...flattenTocItems(item.items));
    }
  }
  return result;
}

function countTocItems(items: TocItem[]): number {
  return flattenTocItems(items).length;
}

function deduplicateByUrl(images: Array<{ originalUrl: string; localPath: string }>) {
  const seen = new Set<string>();
  return images.filter((img) => {
    if (seen.has(img.originalUrl)) return false;
    seen.add(img.originalUrl);
    return true;
  });
}
