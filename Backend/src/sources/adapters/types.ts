import type { RawArticle } from '../../pipeline/types.js';

export interface SourceRow {
  id: number;
  name: string;
  url: string;
  kind: string;
  adapter: string;
  category: string;
  lang: string;
  trust: number;
  fetch_interval_minutes: number;
  max_items: number;
  enabled: number;
  terms_url: string | null;
  last_fetch_at: string | null;
  last_error: string | null;
  consecutive_failures: number;
}

export interface FetchSourceOptions {
  timeoutMs?: number;
  maxBytes?: number;
  userAgent?: string;
}

export interface FetchedSource {
  articles: RawArticle[];
  warnings: string[];
}
