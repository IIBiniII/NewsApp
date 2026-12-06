import type { Db } from '../db/client.js';

const STOPWORDS = new Set([
  // fr
  'le',
  'la',
  'les',
  'un',
  'une',
  'des',
  'du',
  'de',
  'd',
  'l',
  'et',
  'ou',
  'a',
  'à',
  'au',
  'aux',
  'en',
  'pour',
  'par',
  'sur',
  'dans',
  'avec',
  'sans',
  'ce',
  'cet',
  'cette',
  'ces',
  'son',
  'sa',
  'ses',
  'leur',
  'leurs',
  'qui',
  'que',
  'quoi',
  'dont',
  'où',
  'est',
  'sont',
  'plus',
  'moins',
  'pas',
  'ne',
  'se',
  'son',
  'ses',
  'aux',
  'il',
  'elle',
  'ils',
  'elles',
  'nous',
  'vous',
  'mais',
  'ou',
  'donc',
  'or',
  'ni',
  'car',
  'comme',
  'comment',
  'quand',
  'pourquoi',
  'contre',
  'apres',
  'après',
  'avant',
  'entre',
  'depuis',
  'vers',
  'chez',
  // en
  'the',
  'a',
  'an',
  'and',
  'or',
  'to',
  'of',
  'in',
  'for',
  'on',
  'with',
  'without',
  'by',
  'at',
  'from',
  'as',
  'is',
  'are',
  'was',
  'were',
  'be',
  'been',
  'it',
  'its',
  'this',
  'that',
  'these',
  'those',
  'how',
  'why',
  'what',
  'when',
  'where',
  'who',
  'which',
  'new',
  'says',
  'say',
  'after',
  'before',
  'over',
  'into',
  'about',
  'up',
  'out',
  'not',
  'no',
  'more',
  'less',
  'than',
]);

export interface DedupeReport {
  storiesCreated: number;
  storiesUpdated: number;
  linksCreated: number;
}

function stripAccents(value: string): string {
  return value.normalize('NFD').replace(/\p{Diacritic}/gu, '');
}

export function normalizeTitle(title: string): string {
  return stripAccents(title.toLowerCase())
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function titleTokens(title: string): Set<string> {
  const tokens = normalizeTitle(title)
    .split(' ')
    .filter((t) => t.length >= 2 && !STOPWORDS.has(t) && !/^\d+$/.test(t));
  return new Set(tokens);
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const token of a) {
    if (b.has(token)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

interface ArticleRow {
  id: number;
  source_id: number;
  title: string;
  published_at: string | null;
  fetched_at: string;
  excerpt: string | null;
  content: string | null;
  url_hash: string;
  category: string | null;
}

interface StoryRow {
  id: number;
  title: string;
  story_key: string;
  last_seen_at: string;
}

interface StoryCandidate {
  storyId: number;
  title: string;
  category: string | null;
  lastSeenAt: string;
}

export function buildStoryKey(article: ArticleRow): string {
  return `url:${article.url_hash}`;
}

function getUnlinkedArticles(db: Db, limit = 500): ArticleRow[] {
  return db
    .prepare(
      `SELECT a.id, a.source_id, a.title, a.published_at, a.fetched_at, a.excerpt, a.content, a.url_hash, a.category
       FROM articles a
       LEFT JOIN story_articles sa ON sa.article_id = a.id
       WHERE sa.article_id IS NULL
       ORDER BY COALESCE(a.published_at, a.fetched_at) DESC
       LIMIT ?`,
    )
    .all(limit) as ArticleRow[];
}

function recentStoryCandidates(db: Db, category: string | null): StoryCandidate[] {
  // Fenêtre 72h ; si catégorie connue, on limite à la catégorie pour réduire les faux positifs.
  const params: unknown[] = [];
  let sql = `
    SELECT s.id AS storyId, s.title, s.last_seen_at AS lastSeenAt, a.category
    FROM stories s
    JOIN story_articles sa ON sa.story_id = s.id AND sa.is_primary = 1
    JOIN articles a ON a.id = sa.article_id
    WHERE s.last_seen_at >= datetime('now', '-72 hours')
  `;
  if (category) {
    sql += ' AND a.category = ?';
    params.push(category);
  }
  sql += ' ORDER BY s.last_seen_at DESC LIMIT 200';
  return db.prepare(sql).all(...params) as StoryCandidate[];
}

function attachToStory(
  db: Db,
  storyId: number,
  articleId: number,
  similarity: number,
  isPrimary: boolean,
): void {
  db.prepare(
    `INSERT OR IGNORE INTO story_articles (story_id, article_id, similarity, is_primary)
     VALUES (?, ?, ?, ?)`,
  ).run(storyId, articleId, similarity, isPrimary ? 1 : 0);

  db.prepare(
    `UPDATE stories
     SET article_count = (SELECT COUNT(*) FROM story_articles WHERE story_id = ?),
         last_seen_at = MAX(last_seen_at, (SELECT COALESCE(published_at, fetched_at) FROM articles WHERE id = ?))
     WHERE id = ?`,
  ).run(storyId, articleId, storyId);
}

function createStory(db: Db, article: ArticleRow): number {
  const seenAt = article.published_at ?? article.fetched_at;
  const result = db
    .prepare(
      `INSERT INTO stories (story_key, title, first_seen_at, last_seen_at, article_count)
       VALUES (?, ?, ?, ?, 1)`,
    )
    .run(buildStoryKey(article), article.title, seenAt, seenAt);
  const storyId = Number(result.lastInsertRowid);
  db.prepare(
    `INSERT OR IGNORE INTO story_articles (story_id, article_id, similarity, is_primary)
     VALUES (?, ?, 1, 1)`,
  ).run(storyId, article.id);
  return storyId;
}

function maybePromotePrimary(db: Db, storyId: number): void {
  // Choisit l'article le plus informatif comme primaire (contenu le plus long, puis fraîcheur).
  const best = db
    .prepare(
      `SELECT a.id
       FROM story_articles sa
       JOIN articles a ON a.id = sa.article_id
       WHERE sa.story_id = ?
       ORDER BY LENGTH(COALESCE(a.content, a.excerpt, '')) DESC,
                COALESCE(a.published_at, a.fetched_at) DESC
       LIMIT 1`,
    )
    .get(storyId) as { id: number } | undefined;
  if (!best) return;
  db.prepare('UPDATE story_articles SET is_primary = 0 WHERE story_id = ?').run(storyId);
  db.prepare('UPDATE story_articles SET is_primary = 1 WHERE story_id = ? AND article_id = ?').run(
    storyId,
    best.id,
  );
}

export function dedupeArticles(db: Db): DedupeReport {
  const report: DedupeReport = { storiesCreated: 0, storiesUpdated: 0, linksCreated: 0 };

  while (true) {
    const batch = getUnlinkedArticles(db, 300);
    if (batch.length === 0) break;

    const tx = db.transaction((articles: ArticleRow[]) => {
      for (const article of articles) {
        // Exact story by URL hash.
        const existing = db
          .prepare('SELECT id FROM stories WHERE story_key = ?')
          .get(buildStoryKey(article)) as { id: number } | undefined;
        if (existing) {
          attachToStory(db, existing.id, article.id, 1, false);
          maybePromotePrimary(db, existing.id);
          report.storiesUpdated += 1;
          report.linksCreated += 1;
          continue;
        }

        // Near-duplicate by normalized title within recent window/category.
        const candidates = recentStoryCandidates(db, article.category);
        const tokens = titleTokens(article.title);
        let best: { id: number; score: number } | null = null;
        for (const candidate of candidates) {
          const score = jaccard(tokens, titleTokens(candidate.title));
          if (score >= 0.8 && (!best || score > best.score)) {
            best = { id: candidate.storyId, score };
          }
        }

        if (best) {
          attachToStory(db, best.id, article.id, best.score, false);
          maybePromotePrimary(db, best.id);
          report.storiesUpdated += 1;
          report.linksCreated += 1;
        } else {
          createStory(db, article);
          report.storiesCreated += 1;
          report.linksCreated += 1;
        }
      }
    });

    tx(batch);
  }

  return report;
}
