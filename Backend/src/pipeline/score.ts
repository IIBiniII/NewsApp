import type { Db } from '../db/client.js';

const MODEL = 'heuristic:v1';
const PROMPT_VERSION = 'heuristic-v1';

export interface ScoreReport {
  scored: number;
  skipped: number;
}

const CLICKBAIT_PATTERNS: RegExp[] = [
  /\b(incroyable|choquant|shocking|you won'?t believe|what happened next|mind[- ]?blowing|secret|miracle)\b/i,
  /\b\d+\s+(astuces|trucs|secrets|ways|things|reasons)\b/i,
  /[!?]{2,}/,
  /\b(?:must see|doit absolument|tout le monde parle)\b/i,
];

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function countMatches(text: string, patterns: RegExp[]): number {
  let count = 0;
  for (const pattern of patterns) {
    if (pattern.test(text)) count += 1;
  }
  return count;
}

function uppercaseRatio(text: string): number {
  const letters = text.replace(/[^A-Za-zÀ-ÿ]/g, '');
  if (letters.length < 20) return 0;
  const upper = letters.replace(/[^A-ZÀ-ÖØ-Ý]/g, '').length;
  return upper / letters.length;
}

function hasConcreteSignals(text: string): boolean {
  return /(\d|%|\b20\d{2}\b|\bCVE-\d{4}-\d+\b|\bv?\d+\.\d+)/i.test(text);
}

function freshnessScore(publishedAt: string | null, fetchedAt: string): number {
  const ref = publishedAt ?? fetchedAt;
  const ts = new Date(ref).getTime();
  if (Number.isNaN(ts)) return 1;
  const ageHours = (Date.now() - ts) / (1000 * 60 * 60);
  if (ageHours <= 6) return 5;
  if (ageHours <= 24) return 4;
  if (ageHours <= 72) return 3;
  if (ageHours <= 168) return 2;
  return 1;
}

function densityScore(title: string, excerpt: string | null, content: string | null): number {
  const text = [title, excerpt ?? '', content ?? ''].join(' ').trim();
  const len = text.length;
  let score = 1;
  if (len >= 180) score = 2;
  if (len >= 450) score = 3;
  if (len >= 900) score = 4;
  if (len >= 1600) score = 5;
  if (hasConcreteSignals(text)) score += 1;
  return clamp(score, 0, 5);
}

function clickbaitScore(title: string, excerpt: string | null): number {
  const text = `${title}\n${excerpt ?? ''}`;
  let score = countMatches(text, CLICKBAIT_PATTERNS);
  if (uppercaseRatio(title) > 0.35) score += 2;
  if ((title.match(/!/g) ?? []).length >= 2) score += 1;
  return clamp(score, 0, 5);
}

function impactScore(
  category: string | null,
  trust: number,
  density: number,
  freshness: number,
): number {
  const categoryBoost: Record<string, number> = {
    cyber: 1,
    ai: 1,
    tech: 0,
    economy: 0,
    science: 0,
    world: 0,
    france: 0,
  };
  const boost = category ? (categoryBoost[category] ?? 0) : 0;
  const raw = 1 + (trust - 3) * 0.6 + density * 0.35 + freshness * 0.25 + boost;
  return clamp(Math.round(raw), 0, 5);
}

interface StoryToScore {
  storyId: number;
  title: string;
  excerpt: string | null;
  content: string | null;
  publishedAt: string | null;
  fetchedAt: string;
  category: string | null;
  trust: number;
}

function getStoriesToScore(db: Db): StoryToScore[] {
  return db
    .prepare(
      `SELECT
         s.id AS storyId,
         s.title,
         a.excerpt,
         a.content,
         a.published_at AS publishedAt,
         a.fetched_at AS fetchedAt,
         a.category,
         src.trust
       FROM stories s
       JOIN story_articles sa ON sa.story_id = s.id AND sa.is_primary = 1
       JOIN articles a ON a.id = sa.article_id
       JOIN sources src ON src.id = a.source_id
       LEFT JOIN scores sc ON sc.story_id = s.id AND sc.model = ? AND sc.prompt_version = ?
       WHERE sc.id IS NULL
       ORDER BY COALESCE(a.published_at, a.fetched_at) DESC
       LIMIT 500`,
    )
    .all(MODEL, PROMPT_VERSION) as StoryToScore[];
}

export function scoreStories(db: Db): ScoreReport {
  const rows = getStoriesToScore(db);
  const insert = db.prepare(`
    INSERT INTO scores (
      story_id, impact, density, clickbait, relevance, novelty, score, reason, model, prompt_version
    ) VALUES (
      @storyId, @impact, @density, @clickbait, @relevance, @novelty, @score, @reason, @model, @promptVersion
    )
    ON CONFLICT(story_id, model, prompt_version) DO UPDATE SET
      impact = excluded.impact,
      density = excluded.density,
      clickbait = excluded.clickbait,
      relevance = excluded.relevance,
      novelty = excluded.novelty,
      score = excluded.score,
      reason = excluded.reason,
      created_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  `);

  const tx = db.transaction((items: StoryToScore[]) => {
    for (const item of items) {
      const density = densityScore(item.title, item.excerpt, item.content);
      const freshness = freshnessScore(item.publishedAt, item.fetchedAt);
      const clickbait = clickbaitScore(item.title, item.excerpt);
      const relevance = 3;
      const novelty = clamp(Math.round((freshness + (item.category === 'tech' ? 4 : 3)) / 2), 0, 5);
      const impact = impactScore(item.category, item.trust, density, freshness);
      const score =
        0.3 * impact +
        0.2 * density +
        0.15 * relevance +
        0.15 * novelty +
        0.1 * item.trust -
        0.3 * clickbait;

      const reason = `heuristique: impact=${impact} densité=${density} fraîcheur=${freshness} clickbait=${clickbait} confiance=${item.trust}`;

      insert.run({
        storyId: item.storyId,
        impact,
        density,
        clickbait,
        relevance,
        novelty,
        score: Number(score.toFixed(3)),
        reason,
        model: MODEL,
        promptVersion: PROMPT_VERSION,
      });
    }
  });

  tx(rows);
  return { scored: rows.length, skipped: 0 };
}
