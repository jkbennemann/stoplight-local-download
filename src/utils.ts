import * as fs from 'fs';
import * as path from 'path';

export function slugToFilename(slug: string): string {
  return slug
    .replace(/\//g, '_')
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .substring(0, 200);
}

export function parseFrontmatter(content: string): { frontmatter: Record<string, string>; body: string } {
  const match = content.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!match) return { frontmatter: {}, body: content };

  const fm: Record<string, string> = {};
  for (const line of match[1].split('\n')) {
    const kv = line.match(/^(\w+):\s*"?([^"]*)"?\s*$/);
    if (kv) fm[kv[1]] = kv[2];
  }

  return { frontmatter: fm, body: match[2] };
}

/**
 * Discover all downloaded Stoplight projects in a directory.
 * Looks for directories containing an INDEX.md file.
 */
export function discoverProjects(baseDir: string): string[] {
  const projects: string[] = [];

  if (fs.existsSync(path.join(baseDir, 'INDEX.md'))) {
    projects.push(baseDir);
  }

  try {
    for (const entry of fs.readdirSync(baseDir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        const subDir = path.join(baseDir, entry.name);
        if (fs.existsSync(path.join(subDir, 'INDEX.md'))) {
          projects.push(subDir);
        }
      }
    }
  } catch {
    // Can't read directory
  }

  return projects;
}
