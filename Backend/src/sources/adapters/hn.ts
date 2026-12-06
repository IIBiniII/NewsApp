import type { FetchedSource, SourceRow } from './types.js';
import type { RawArticle } from '../../pipeline/types.js';
import { normalizeWhitespace } from '../../utils/html.js';

interface HnHit {
  objectID?: string;
  title?: string | null;
  url?: string | null;
  story_url?: string | null;
  author?: string | null;
  created_at?: string | null;
  _tags?: string[];
  story_title?: string | null;
  comment_text?: string | null;
}

interface HnResponse {
  hits?: HnHit[];
}

function toIsoDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

export async function fetchHnSource(source: SourceRow, jsonText: string): Promise<FetchedSource> {
  const payload = JSON.parse(jsonText) as HnResponse;
  const hits = Array.isArray(payload.hits) ? payload.hits : [];
  const warnings: string[] = [];
  const articles: RawArticle[] = [];

  for (const hit of hits.slice(0, source.max_items)) {
    const title = normalizeWhitespace(hit.title ?? hit.story_title ?? undefined);
    if (!title) {
      warnings.push('hit ignoré: titre manquant');
      continue;
    }

    const objectId = hit.objectID?.trim();
    const externalUrl = (hit.url ?? hit.story_url ?? '').trim();
    const url =
      externalUrl || (objectId ? `https://news.ycombinator.com/item?id=${objectId}` : null);
    if (!url) {
      warnings.push('hit ignoré: URL manquante');
      continue;
    }

    articles.push({
      sourceId: source.id,
      sourceName: source.name,
      sourceUrl: source.url,
      url,
      title,
      publishedAt: toIsoDate(hit.created_at),
      excerpt: null,
      content: null,
      author: normalizeWhitespace(hit.author),
      lang: source.lang,
      category: source.category,
    });
  }

  return { articles, warnings };
}
