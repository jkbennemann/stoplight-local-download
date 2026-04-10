import type { StoplightUrl } from './types.js';

/**
 * Parse a Stoplight documentation URL into its components.
 *
 * Supported formats:
 *   https://{org}.stoplight.io/docs/{project}/{slug}
 *   https://{org}.stoplight.io/docs/{project}
 */
export function parseStoplightUrl(url: string): StoplightUrl {
  const parsed = new URL(url);

  const hostMatch = parsed.hostname.match(/^(.+)\.stoplight\.io$/);
  if (!hostMatch) {
    throw new Error(
      `Invalid Stoplight URL: ${url}\nExpected format: https://{org}.stoplight.io/docs/{project}/...`
    );
  }

  const org = hostMatch[1];

  // Path: /docs/{project}/{slug} or /docs/{project}
  const pathParts = parsed.pathname.split('/').filter(Boolean);
  if (pathParts[0] !== 'docs' || !pathParts[1]) {
    throw new Error(
      `Invalid Stoplight docs URL: ${url}\nExpected /docs/{project}/... path`
    );
  }

  const project = pathParts[1];
  const initialSlug = pathParts.slice(2).join('/') || '';

  return {
    baseUrl: `${parsed.protocol}//${parsed.hostname}`,
    org,
    project,
    initialSlug,
  };
}
