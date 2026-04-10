export interface StoplightUrl {
  baseUrl: string;       // e.g. https://iubenda.stoplight.io
  org: string;           // e.g. iubenda
  project: string;       // e.g. integrations-api
  initialSlug: string;   // e.g. x87uwbiyk01k1-01-welcome-page
}

export interface TocItem {
  title: string;
  slug: string;
  type: 'article' | 'model' | 'http_operation' | 'http_service' | 'group' | string;
  uri?: string;
  meta?: string;
  items?: TocItem[];
}

export interface TableOfContents {
  items: TocItem[];
}

export interface PageContent {
  title: string;
  slug: string;
  type: string;
  markdown: string;
  originalHtml?: string;
  images: ImageRef[];
  rawData?: unknown;
}

export interface ImageRef {
  originalUrl: string;
  localPath: string;
}

export interface DiscoveredApi {
  tocUrl: string | null;
  nodeUrlPattern: string | null;
  headers: Record<string, string>;
  toc: TableOfContents | null;
}

export interface DownloadOptions {
  url: string;
  outputDir: string;
  concurrency: number;
  verbose: boolean;
  headless: boolean;
}
