import * as fs from 'fs';
import * as path from 'path';
import { slugToFilename, parseFrontmatter, discoverProjects } from './utils.js';

interface DocChunk {
  id: string;
  project: string;
  title: string;
  slug: string;
  type: string;
  section: string;
  content: string;
  metadata: {
    source: string;
    pageTitle: string;
    pageType: string;
    httpMethod?: string;
  };
}

interface ParsedPage {
  title: string;
  slug: string;
  type: string;
  body: string;
  filePath: string;
}

/**
 * Generate RAG-ready output for AI tools.
 * Produces:
 *   - CLAUDE.md — index file optimized for LLM context windows
 *   - rag/flat/ — clean text files (one per page, no frontmatter)
 *   - rag/chunks.json — semantic chunks with metadata for vector DBs
 */
export function generateRagOutput(baseDir: string, outputDir: string): void {
  console.log('\n🤖 Generating RAG-Ready Output\n');

  const projectDirs = discoverProjects(baseDir);
  if (projectDirs.length === 0) {
    console.error('  No downloaded projects found.');
    process.exit(1);
  }

  fs.mkdirSync(outputDir, { recursive: true });

  const allPages: Array<ParsedPage & { project: string }> = [];
  const projectSummaries: string[] = [];

  for (const dir of projectDirs) {
    const projectName = path.basename(dir);
    const pages = loadAllPages(dir);

    console.log(`  Project: ${projectName} (${pages.length} pages)`);

    allPages.push(...pages.map(p => ({ ...p, project: projectName })));

    // Build project summary for CLAUDE.md
    const articles = pages.filter(p => p.type === 'article');
    const operations = pages.filter(p => p.type === 'http_operation');
    const models = pages.filter(p => p.type === 'model');

    projectSummaries.push(`## ${projectName}\n`);
    if (articles.length) {
      projectSummaries.push(`### Documentation (${articles.length} pages)\n`);
      for (const p of articles) {
        projectSummaries.push(`- **${p.title}** — \`rag/flat/${projectName}/${slugToFilename(p.slug)}.txt\``);
      }
      projectSummaries.push('');
    }
    if (operations.length) {
      projectSummaries.push(`### API Endpoints (${operations.length})\n`);
      for (const p of operations) {
        projectSummaries.push(`- **${p.title}** — \`rag/flat/${projectName}/${slugToFilename(p.slug)}.txt\``);
      }
      projectSummaries.push('');
    }
    if (models.length) {
      projectSummaries.push(`### Data Models (${models.length})\n`);
      for (const p of models) {
        projectSummaries.push(`- **${p.title}** — \`rag/flat/${projectName}/${slugToFilename(p.slug)}.txt\``);
      }
      projectSummaries.push('');
    }
  }

  // 1. Generate CLAUDE.md
  const claudeMd = buildClaudeMd(projectSummaries, allPages);
  fs.writeFileSync(path.join(outputDir, 'CLAUDE.md'), claudeMd, 'utf-8');
  console.log(`  ✓ CLAUDE.md generated`);

  // 2. Generate flat text files
  const flatDir = path.join(outputDir, 'rag', 'flat');
  let flatCount = 0;
  for (const page of allPages) {
    const projDir = path.join(flatDir, page.project);
    fs.mkdirSync(projDir, { recursive: true });
    const filename = slugToFilename(page.slug) + '.txt';
    const content = `# ${page.title}\n\n${page.body}`;
    fs.writeFileSync(path.join(projDir, filename), content, 'utf-8');
    flatCount++;
  }
  console.log(`  ✓ ${flatCount} flat text files generated in rag/flat/`);

  // 3. Generate chunked JSON
  const chunks = chunkAllPages(allPages);
  const chunksPath = path.join(outputDir, 'rag', 'chunks.json');
  fs.writeFileSync(chunksPath, JSON.stringify(chunks, null, 2), 'utf-8');
  console.log(`  ✓ ${chunks.length} chunks generated in rag/chunks.json`);

  console.log(`\n  Output directory: ${outputDir}\n`);
}

function buildClaudeMd(projectSummaries: string[], allPages: Array<ParsedPage & { project: string }>): string {
  const totalPages = allPages.length;
  const totalArticles = allPages.filter(p => p.type === 'article').length;
  const totalEndpoints = allPages.filter(p => p.type === 'http_operation').length;
  const totalModels = allPages.filter(p => p.type === 'model').length;

  return `# API Documentation Reference

This directory contains downloaded API documentation optimized for AI/LLM consumption.

## Overview

- **Total pages:** ${totalPages}
- **Articles/Guides:** ${totalArticles}
- **API Endpoints:** ${totalEndpoints}
- **Data Models:** ${totalModels}

## How to Use

### With Claude Code / Cursor / AI IDEs
Point your AI tool at this directory. The flat text files in \`rag/flat/\` are clean,
frontmatter-free documentation that fits well in context windows.

### With RAG / Vector Databases
Import \`rag/chunks.json\` into your vector database. Each chunk includes:
- \`id\` — unique identifier
- \`content\` — the text content
- \`metadata.source\` — source project
- \`metadata.pageTitle\` — original page title
- \`metadata.pageType\` — article, http_operation, model, etc.

## Projects

${projectSummaries.join('\n')}
`;
}

function loadAllPages(projectDir: string): ParsedPage[] {
  const pages: ParsedPage[] = [];
  const subDirs = ['docs', 'api-reference'];

  for (const subDir of subDirs) {
    const dir = path.join(projectDir, subDir);
    if (!fs.existsSync(dir)) continue;

    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith('.md')) continue;

      const filePath = path.join(dir, file);
      const content = fs.readFileSync(filePath, 'utf-8');
      const { frontmatter, body } = parseFrontmatter(content);

      pages.push({
        title: frontmatter.title || file.replace('.md', ''),
        slug: frontmatter.slug || file.replace('.md', ''),
        type: frontmatter.type || 'article',
        body: body.trim(),
        filePath: path.relative(projectDir, filePath),
      });
    }
  }

  return pages;
}

/**
 * Split pages into semantic chunks for vector database ingestion.
 * Chunks at heading boundaries, keeping chunks between 200-1500 chars.
 */
function chunkAllPages(pages: Array<ParsedPage & { project: string }>): DocChunk[] {
  const chunks: DocChunk[] = [];

  for (const page of pages) {
    const sections = splitIntoSections(page.body);
    let chunkIndex = 0;

    for (const section of sections) {
      // Skip very short sections
      if (section.content.trim().length < 50) continue;

      // Split large sections into ~1000 char chunks
      const subChunks = splitLargeSection(section.content, 1200);

      for (const content of subChunks) {
        chunks.push({
          id: `${page.project}/${page.slug}/${chunkIndex}`,
          project: page.project,
          title: page.title,
          slug: page.slug,
          type: page.type,
          section: section.heading || page.title,
          content: content.trim(),
          metadata: {
            source: page.project,
            pageTitle: page.title,
            pageType: page.type,
          },
        });
        chunkIndex++;
      }
    }
  }

  return chunks;
}

interface Section {
  heading: string;
  content: string;
}

function splitIntoSections(body: string): Section[] {
  const sections: Section[] = [];
  const lines = body.split('\n');
  let currentHeading = '';
  let currentContent: string[] = [];

  for (const line of lines) {
    const headingMatch = line.match(/^#{1,3}\s+(.+)/);
    if (headingMatch) {
      // Save previous section
      if (currentContent.length > 0) {
        sections.push({ heading: currentHeading, content: currentContent.join('\n') });
      }
      currentHeading = headingMatch[1];
      currentContent = [];
    } else {
      currentContent.push(line);
    }
  }

  // Save last section
  if (currentContent.length > 0) {
    sections.push({ heading: currentHeading, content: currentContent.join('\n') });
  }

  return sections;
}

function splitLargeSection(content: string, maxChars: number): string[] {
  if (content.length <= maxChars) return [content];

  const chunks: string[] = [];
  const paragraphs = content.split(/\n\n+/);
  let current = '';

  for (const para of paragraphs) {
    if (current.length + para.length > maxChars && current.length > 0) {
      chunks.push(current);
      current = para;
    } else {
      current += (current ? '\n\n' : '') + para;
    }
  }

  if (current) chunks.push(current);
  return chunks;
}

