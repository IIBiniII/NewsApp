export interface RawArticle {
  sourceId: number;
  sourceName: string;
  sourceUrl: string;
  url: string;
  title: string;
  publishedAt?: string | null;
  excerpt?: string | null;
  content?: string | null;
  author?: string | null;
  lang?: string | null;
  category?: string | null;
}

export interface NormalizedArticle {
  sourceId: number;
  sourceName: string;
  url: string;
  canonicalUrl: string;
  urlHash: string;
  title: string;
  excerpt: string | null;
  content: string | null;
  author: string | null;
  publishedAt: string | null;
  fetchedAt: string;
  lang: string | null;
  category: string | null;
  rawHash: string;
}

export interface IngestSourceResult {
  sourceId: number;
  sourceName: string;
  status: 'success' | 'partial' | 'error' | 'skipped';
  fetched: number;
  inserted: number;
  duplicates: number;
  ignored: number;
  error?: string;
  durationMs: number;
}

export interface IngestReport {
  startedAt: string;
  finishedAt: string;
  sources: IngestSourceResult[];
  totals: {
    sources: number;
    fetched: number;
    inserted: number;
    duplicates: number;
    ignored: number;
    errors: number;
  };
}
