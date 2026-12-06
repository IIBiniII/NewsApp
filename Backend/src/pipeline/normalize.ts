import { htmlToText, normalizeWhitespace, truncateText } from '../utils/html.js';
import { canonicalizeUrl, hashContent, hashUrl } from '../utils/urls.js';
import type { NormalizedArticle, RawArticle } from './types.js';

const MAX_TITLE = 280;
const MAX_EXCERPT = 1200;
const MAX_CONTENT = 8000;
const MAX_AUTHOR = 160;

function normalizeDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const year = date.getUTCFullYear();
  if (year < 2000 || year > 2100) return null;
  return date.toISOString();
}

function cleanTitle(value: string): string | null {
  const text = normalizeWhitespace(htmlToText(value) ?? value);
  if (!text) return null;
  return truncateText(text, MAX_TITLE);
}

function cleanAuthor(value: string | null | undefined): string | null {
  const text = normalizeWhitespace(htmlToText(value) ?? value ?? null);
  return truncateText(text, MAX_AUTHOR);
}

function chooseExcerpt(raw: RawArticle): string | null {
  const fromExcerpt = truncateText(htmlToText(raw.excerpt), MAX_EXCERPT);
  if (fromExcerpt) return fromExcerpt;
  const fromContent = truncateText(htmlToText(raw.content), MAX_EXCERPT);
  return fromContent;
}

function chooseContent(raw: RawArticle): string | null {
  const content = truncateText(htmlToText(raw.content), MAX_CONTENT);
  if (content) return content;
  return truncateText(htmlToText(raw.excerpt), MAX_CONTENT);
}

export function normalizeRawArticle(
  raw: RawArticle,
  fetchedAt: Date = new Date(),
): NormalizedArticle | null {
  const canonicalUrl = canonicalizeUrl(raw.url);
  if (!canonicalUrl) return null;

  const title = cleanTitle(raw.title);
  if (!title) return null;

  const excerpt = chooseExcerpt(raw);
  const content = chooseContent(raw);
  const publishedAt = normalizeDate(raw.publishedAt);
  const fetchedAtIso = fetchedAt.toISOString();
  const author = cleanAuthor(raw.author);
  const lang = normalizeWhitespace(raw.lang ?? null);
  const category = normalizeWhitespace(raw.category ?? null);

  const rawHash = hashContent(
    [canonicalUrl, title, excerpt ?? '', content ?? '', publishedAt ?? ''].join('\n'),
  );

  return {
    sourceId: raw.sourceId,
    sourceName: raw.sourceName,
    url: raw.url.trim(),
    canonicalUrl,
    urlHash: hashUrl(canonicalUrl),
    title,
    excerpt,
    content,
    author,
    publishedAt,
    fetchedAt: fetchedAtIso,
    lang,
    category,
    rawHash,
  };
}

export function normalizeRawArticles(
  items: RawArticle[],
  fetchedAt: Date = new Date(),
): { articles: NormalizedArticle[]; ignored: number } {
  const articles: NormalizedArticle[] = [];
  let ignored = 0;

  for (const item of items) {
    const normalized = normalizeRawArticle(item, fetchedAt);
    if (!normalized) {
      ignored += 1;
      continue;
    }
    articles.push(normalized);
  }

  return { articles, ignored };
}
