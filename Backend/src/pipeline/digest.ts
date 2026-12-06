import type { Db } from '../db/client.js';
import type { DigestBudget } from './summarize.js';
import { localDateString } from '../utils/dates.js';

const SECTION_ORDER = [
  'a_la_une',
  'tech',
  'ai',
  'cyber',
  'france',
  'world',
  'economy',
  'science',
] as const;
type SectionId = (typeof SECTION_ORDER)[number];

const SECTION_LABELS: Record<SectionId, string> = {
  a_la_une: 'À la une',
  tech: 'Tech & dev',
  ai: 'IA',
  cyber: 'Cyber',
  france: 'France',
  world: 'Monde',
  economy: 'Économie',
  science: 'Science',
};

function sectionForCategory(category: string | null): SectionId {
  switch (category) {
    case 'tech':
      return 'tech';
    case 'ai':
      return 'ai';
    case 'cyber':
      return 'cyber';
    case 'france':
      return 'france';
    case 'world':
      return 'world';
    case 'economy':
      return 'economy';
    case 'science':
      return 'science';
    default:
      return 'tech';
  }
}

interface Candidate {
  storyId: number;
  title: string;
  category: string | null;
  sourceName: string;
  sourceUrl: string;
  publishedAt: string | null;
  score: number;
  impact: number;
  density: number;
  clickbait: number;
}

export interface BuildDigestOptions {
  profileId?: number;
  budget: DigestBudget;
  date?: string; // YYYY-MM-DD
  maxItems?: number;
}

export interface BuildDigestReport {
  digestId: number;
  date: string;
  budget: DigestBudget;
  items: number;
  status: 'ready' | 'empty';
}

function getProfileId(db: Db, requested?: number): number {
  if (requested != null) return requested;
  const row = db.prepare('SELECT id FROM profiles ORDER BY id LIMIT 1').get() as
    { id: number } | undefined;
  if (!row) throw new Error('Aucun profil local trouvé');
  return row.id;
}

function getCandidates(db: Db, limit: number): Candidate[] {
  const primary = db
    .prepare(
      `SELECT
         s.id AS storyId,
         s.title,
         a.category,
         src.name AS sourceName,
         a.canonical_url AS sourceUrl,
         a.published_at AS publishedAt,
         COALESCE(sc.score, 0) AS score,
         COALESCE(sc.impact, 0) AS impact,
         COALESCE(sc.density, 0) AS density,
         COALESCE(sc.clickbait, 0) AS clickbait
       FROM stories s
       JOIN story_articles sa ON sa.story_id = s.id AND sa.is_primary = 1
       JOIN articles a ON a.id = sa.article_id
       JOIN sources src ON src.id = a.source_id
       LEFT JOIN scores sc ON sc.story_id = s.id
       WHERE COALESCE(a.published_at, a.fetched_at) >= datetime('now', '-36 hours')
       ORDER BY COALESCE(sc.score, 0) DESC, COALESCE(a.published_at, a.fetched_at) DESC
       LIMIT ?`,
    )
    .all(limit) as Candidate[];
  if (primary.length > 0) return primary;
  return db
    .prepare(
      `SELECT
         s.id AS storyId,
         s.title,
         a.category,
         src.name AS sourceName,
         a.canonical_url AS sourceUrl,
         a.published_at AS publishedAt,
         COALESCE(sc.score, 0) AS score,
         COALESCE(sc.impact, 0) AS impact,
         COALESCE(sc.density, 0) AS density,
         COALESCE(sc.clickbait, 0) AS clickbait
       FROM stories s
       JOIN story_articles sa ON sa.story_id = s.id AND sa.is_primary = 1
       JOIN articles a ON a.id = sa.article_id
       JOIN sources src ON src.id = a.source_id
       LEFT JOIN scores sc ON sc.story_id = s.id
       ORDER BY COALESCE(sc.score, 0) DESC, COALESCE(a.published_at, a.fetched_at) DESC
       LIMIT ?`,
    )
    .all(limit) as Candidate[];
}

export function buildDigest(db: Db, options: BuildDigestOptions): BuildDigestReport {
  const date = options.date ?? localDateString();
  const profileId = getProfileId(db, options.profileId);
  const budget = options.budget;
  const maxItems = options.maxItems ?? (budget === 'short' ? 8 : 15);
  const perSourceCap = 2;

  const candidates = getCandidates(db, 200);
  const selected: Array<Candidate & { section: SectionId; isMustRead: boolean; rank: number }> = [];
  const seenStory = new Set<number>();
  const perSource = new Map<string, number>();
  const perSection = new Map<SectionId, number>();

  const quotas: Partial<Record<SectionId, number>> =
    budget === 'short'
      ? { a_la_une: 1, tech: 2, ai: 1, cyber: 1, france: 1, world: 1, economy: 1 }
      : { a_la_une: 2, tech: 3, ai: 2, cyber: 2, france: 2, world: 2, economy: 1, science: 1 };

  function canTake(c: Candidate, section: SectionId): boolean {
    if (seenStory.has(c.storyId)) return false;
    const srcCount = perSource.get(c.sourceName) ?? 0;
    if (srcCount >= perSourceCap) return false;
    const secCount = perSection.get(section) ?? 0;
    const quota = quotas[section];
    if (quota != null && secCount >= quota) return false;
    return true;
  }

  function take(c: Candidate, section: SectionId): void {
    selected.push({
      ...c,
      section,
      isMustRead: c.impact >= 4 && c.density >= 3,
      rank: selected.length,
    });
    seenStory.add(c.storyId);
    perSource.set(c.sourceName, (perSource.get(c.sourceName) ?? 0) + 1);
    perSection.set(section, (perSection.get(section) ?? 0) + 1);
  }

  for (const c of candidates) {
    if ((perSection.get('a_la_une') ?? 0) >= (quotas.a_la_une ?? 0)) break;
    if (c.impact < 3 && c.score < 2.5) continue;
    if (canTake(c, 'a_la_une')) take(c, 'a_la_une');
  }
  for (const section of SECTION_ORDER) {
    if (section === 'a_la_une') continue;
    for (const c of candidates) {
      if (selected.length >= maxItems) break;
      if (sectionForCategory(c.category) !== section) continue;
      if (canTake(c, section)) take(c, section);
    }
  }
  for (const c of candidates) {
    if (selected.length >= maxItems) break;
    const section = sectionForCategory(c.category);
    if (seenStory.has(c.storyId)) continue;
    if ((perSource.get(c.sourceName) ?? 0) >= perSourceCap) continue;
    take(c, section);
  }

  const upsertDigest = db.prepare(
    `INSERT INTO digests (date, profile_id, budget, status, generated_at, stale)
     VALUES (?, ?, ?, 'ready', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 0)
     ON CONFLICT(date, profile_id, budget) DO UPDATE SET
       status='ready', generated_at=strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), stale=0`,
  );
  const getDigest = db.prepare(
    'SELECT id FROM digests WHERE date = ? AND profile_id = ? AND budget = ?',
  );
  const deleteItems = db.prepare('DELETE FROM digest_items WHERE digest_id = ?');
  const insertItem = db.prepare(
    `INSERT OR REPLACE INTO digest_items (digest_id, story_id, section, rank, is_must_read, is_action)
     VALUES (?, ?, ?, ?, ?, 0)`,
  );

  const digestId = db.transaction(() => {
    upsertDigest.run(date, profileId, budget);
    const row = getDigest.get(date, profileId, budget) as { id: number };
    deleteItems.run(row.id);
    for (const item of selected)
      insertItem.run(row.id, item.storyId, item.section, item.rank, item.isMustRead ? 1 : 0);
    return row.id;
  })();

  return {
    digestId,
    date,
    budget,
    items: selected.length,
    status: selected.length > 0 ? 'ready' : 'empty',
  };
}

export interface DigestItemPayload {
  storyId: number;
  rank: number;
  section: SectionId;
  sectionLabel: string;
  isMustRead: boolean;
  title: string;
  source: { name: string; url: string; publishedAt: string | null };
  category: string | null;
  score: number;
  impact: number;
  density: number;
  clickbait: number;
  summary: {
    tldr: string;
    keyPoints: string[];
    whyItMatters: string;
    context: string | null;
    technical: string | null;
    confidence: number | null;
    model: string | null;
  } | null;
}

export interface DigestPayload {
  id: number;
  date: string;
  budget: DigestBudget;
  status: string;
  generatedAt: string | null;
  stale: boolean;
  itemCount: number;
  sections: Array<{ id: SectionId; label: string; items: DigestItemPayload[] }>;
}

export function getDigestPayload(
  db: Db,
  date: string,
  budget: DigestBudget,
  profileId?: number,
): DigestPayload | null {
  const pid = getProfileId(db, profileId);
  const digest = db
    .prepare(
      'SELECT id, date, budget, status, generated_at, stale FROM digests WHERE date = ? AND profile_id = ? AND budget = ?',
    )
    .get(date, pid, budget) as
    | {
        id: number;
        date: string;
        budget: DigestBudget;
        status: string;
        generated_at: string | null;
        stale: number;
      }
    | undefined;
  if (!digest) return null;

  const rows = db
    .prepare(
      `SELECT
         di.section, di.rank, di.is_must_read,
         s.id AS storyId, s.title,
         src.name AS sourceName, a.canonical_url AS sourceUrl, a.published_at AS publishedAt,
         a.category,
         COALESCE(sc.score, 0) AS score, COALESCE(sc.impact, 0) AS impact,
         COALESCE(sc.density, 0) AS density, COALESCE(sc.clickbait, 0) AS clickbait,
         sm.tldr, sm.key_points, sm.context, sm.why_it_matters, sm.technical, sm.confidence, sm.model
       FROM digest_items di
       JOIN stories s ON s.id = di.story_id
       JOIN story_articles sa ON sa.story_id = s.id AND sa.is_primary = 1
       JOIN articles a ON a.id = sa.article_id
       JOIN sources src ON src.id = a.source_id
       LEFT JOIN scores sc ON sc.story_id = s.id
       LEFT JOIN summaries sm ON sm.story_id = s.id AND sm.budget = ? AND sm.locale = 'fr'
       WHERE di.digest_id = ?
       ORDER BY di.rank ASC`,
    )
    .all(budget, digest.id) as Array<{
    section: SectionId;
    rank: number;
    is_must_read: number;
    storyId: number;
    title: string;
    sourceName: string;
    sourceUrl: string;
    publishedAt: string | null;
    category: string | null;
    score: number;
    impact: number;
    density: number;
    clickbait: number;
    tldr: string | null;
    key_points: string | null;
    context: string | null;
    why_it_matters: string | null;
    technical: string | null;
    confidence: number | null;
    model: string | null;
  }>;

  const items: DigestItemPayload[] = rows.map((r) => ({
    storyId: r.storyId,
    rank: r.rank,
    section: r.section,
    sectionLabel: SECTION_LABELS[r.section] ?? r.section,
    isMustRead: r.is_must_read === 1,
    title: r.title,
    source: { name: r.sourceName, url: r.sourceUrl, publishedAt: r.publishedAt },
    category: r.category,
    score: Number(r.score),
    impact: r.impact,
    density: r.density,
    clickbait: r.clickbait,
    summary: r.tldr
      ? {
          tldr: r.tldr,
          keyPoints: safeParseJsonArray(r.key_points),
          whyItMatters: r.why_it_matters ?? '',
          context: r.context,
          technical: r.technical,
          confidence: r.confidence,
          model: r.model,
        }
      : null,
  }));

  const sectionMap = new Map<SectionId, DigestItemPayload[]>();
  for (const item of items) {
    const arr = sectionMap.get(item.section) ?? [];
    arr.push(item);
    sectionMap.set(item.section, arr);
  }

  const sections = SECTION_ORDER.filter((id) => sectionMap.has(id)).map((id) => ({
    id,
    label: SECTION_LABELS[id],
    items: sectionMap.get(id) ?? [],
  }));

  return {
    id: digest.id,
    date: digest.date,
    budget: digest.budget,
    status: digest.status,
    generatedAt: digest.generated_at,
    stale: digest.stale === 1,
    itemCount: items.length,
    sections,
  };
}

function safeParseJsonArray(value: string | null): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((v) => typeof v === 'string') : [];
  } catch {
    return [];
  }
}
