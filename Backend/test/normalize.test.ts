import { describe, expect, it } from 'vitest';
import { canonicalizeUrl, hashUrl } from '../src/utils/urls.js';
import { htmlToText } from '../src/utils/html.js';
import { normalizeRawArticle } from '../src/pipeline/normalize.js';

describe('normalize', () => {
  it('canonicalise les URLs (tracking, fragment, slash)', () => {
    const url = canonicalizeUrl('HTTP://WWW.Example.com/path/?utm_source=x&b=2&a=1#section');
    expect(url).toBe('https://example.com/path?a=1&b=2');
  });

  it('hash une URL canonicalisée de façon stable', () => {
    expect(hashUrl('https://example.com/a')).toBe(hashUrl('https://example.com/a'));
  });

  it('nettoie le HTML en texte lisible', () => {
    const text = htmlToText('<p>Hello <strong>world</strong>&nbsp;!</p><script>alert(1)</script>');
    expect(text).toContain('Hello world !');
    expect(text).not.toContain('alert');
  });

  it('normalise un article brut', () => {
    const normalized = normalizeRawArticle(
      {
        sourceId: 1,
        sourceName: 'Test',
        sourceUrl: 'https://example.com/feed',
        url: 'https://example.com/article?utm_medium=rss',
        title: '  Hello   world  ',
        publishedAt: '2026-12-04T10:00:00Z',
        excerpt: '<p>Résumé <b>HTML</b></p>',
        content: '<div>Contenu</div>',
        author: '  Jane Doe ',
        lang: 'fr',
        category: 'tech',
      },
      new Date('2026-12-04T12:00:00Z'),
    );

    expect(normalized).not.toBeNull();
    expect(normalized?.canonicalUrl).toBe('https://example.com/article');
    expect(normalized?.title).toBe('Hello world');
    expect(normalized?.excerpt).toContain('Résumé HTML');
    expect(normalized?.author).toBe('Jane Doe');
    expect(normalized?.publishedAt).toBe('2026-12-04T10:00:00.000Z');
  });

  it('rejette un article sans URL valide', () => {
    const normalized = normalizeRawArticle({
      sourceId: 1,
      sourceName: 'Test',
      sourceUrl: 'https://example.com/feed',
      url: 'javascript:alert(1)',
      title: 'Bad',
    });
    expect(normalized).toBeNull();
  });
});
