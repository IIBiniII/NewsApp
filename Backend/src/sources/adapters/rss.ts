import Parser from 'rss-parser';
import type { FetchedSource, FetchSourceOptions, SourceRow } from './types.js';
import type { RawArticle } from '../../pipeline/types.js';
import { normalizeWhitespace } from '../../utils/html.js';

type FeedItem = {
  title?: string;
  link?: string;
  isoDate?: string;
  pubDate?: string;
  creator?: string;
  author?: string;
  content?: string;
  contentSnippet?: string;
  summary?: string;
  contentEncoded?: string;
  ['content:encoded']?: string;
  id?: string;
  guid?: string;
  categories?: string[];
};

const parser = new Parser<Record<string, unknown>, FeedItem>({
  timeout: 10_000,
  headers: { 'User-Agent': 'NewsAppLocal/0.1 (+https://localhost)' },
  customFields: {
    item: [
      ['content:encoded', 'contentEncoded'],
      ['dc:creator', 'creator'],
      ['description', 'summary'],
    ],
  },
});

function firstNonEmpty(...values: Array<string | undefined | null>): string | undefined {
  for (const value of values) {
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed) return trimmed;
    }
  }
  return undefined;
}

function toIsoDate(value: string | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

export async function fetchRssSource(
  source: SourceRow,
  xml: string,
  _options?: FetchSourceOptions,
): Promise<FetchedSource> {
  const feed = await parser.parseString(xml);
  const items = Array.isArray(feed.items) ? feed.items : [];
  const warnings: string[] = [];

  const articles: RawArticle[] = [];
  for (const item of items.slice(0, source.max_items)) {
    const url = firstNonEmpty(item.link, item.guid, item.id);
    const title = normalizeWhitespace(firstNonEmpty(item.title)) ?? undefined;
    if (!url || !title) {
      warnings.push('item ignoré: titre ou URL manquant');
      continue;
    }

    const content = firstNonEmpty(
      item.contentEncoded,
      item['content:encoded'],
      item.content,
      item.summary,
    );
    const excerpt = firstNonEmpty(item.contentSnippet, item.summary, item.content);
    const publishedAt = toIsoDate(firstNonEmpty(item.isoDate, item.pubDate));
    const author = normalizeWhitespace(firstNonEmpty(item.creator, item.author));

    articles.push({
      sourceId: source.id,
      sourceName: source.name,
      sourceUrl: source.url,
      url,
      title,
      publishedAt,
      excerpt: excerpt ?? null,
      content: content ?? null,
      author: author ?? null,
      lang: source.lang,
      category: source.category,
    });
  }

  return { articles, warnings };
}
