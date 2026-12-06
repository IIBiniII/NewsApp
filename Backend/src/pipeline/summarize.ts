import type { Db } from '../db/client.js';
import { createLlmClient } from '../llm/index.js';
import { config } from '../config.js';
import type { LlmClient } from '../llm/index.js';

export type DigestBudget = 'short' | 'long';
export const SUMMARY_PROMPT_VERSION = 'summary-v1';

interface StoryRow {
  storyId: number;
  title: string;
  excerpt: string | null;
  content: string | null;
  sourceName: string;
  sourceUrl: string;
  publishedAt: string | null;
  category: string | null;
  impact: number;
  density: number;
  clickbait: number;
}

export interface SummaryRecord {
  tldr: string;
  keyPoints: string[];
  context: string | null;
  whyItMatters: string;
  technical: string | null;
  confidence: number;
  sourceQuote: string | null;
  model: string;
  promptVersion: string;
}

export interface SummarizeOptions {
  limit?: number;
  level?: number;
  budget?: DigestBudget;
  client?: LlmClient;
  model?: string;
  useLlm?: boolean;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function truncate(value: string, max: number): string {
  if (value.length <= max) return value;
  return value.slice(0, max - 1).trimEnd() + '…';
}

function strip(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function extractGroundingSource(story: StoryRow): string {
  const base = story.content ?? story.excerpt ?? story.title;
  return truncate(strip(base), 1800);
}

export function buildHeuristicSummary(
  story: StoryRow,
  level: number,
  budget: DigestBudget,
): SummaryRecord {
  const source = extractGroundingSource(story);
  const sentences = source
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 30);
  const tldr = truncate(
    sentences.slice(0, 2).join(' ') || story.title,
    budget === 'short' ? 220 : 360,
  );
  const keyPoints = (
    sentences.length > 0 ? sentences.slice(0, budget === 'short' ? 2 : 3) : [story.title]
  )
    .map((s) => truncate(s, 160))
    .slice(0, 3);
  const why =
    story.impact >= 4
      ? 'Sujet à impact élevé : à surveiller car il peut avoir des conséquences concrètes.'
      : 'Sujet utile pour la veille du jour, à lire selon ton temps disponible.';
  const context =
    level <= 2
      ? `Contexte : ${story.sourceName} publie cette information dans la catégorie ${story.category ?? 'actualité'}.`
      : null;
  const technical =
    level >= 4
      ? truncate(
          `Source : ${story.sourceName}. Densité ${story.density}/5, impact ${story.impact}/5.`,
          240,
        )
      : null;
  return {
    tldr,
    keyPoints,
    context,
    whyItMatters: why,
    technical,
    confidence: 0.45,
    sourceQuote: sentences[0] ? truncate(sentences[0], 180) : null,
    model: 'heuristic',
    promptVersion: SUMMARY_PROMPT_VERSION,
  };
}

function parseJsonObject(text: string): unknown {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(trimmed.slice(start, end + 1));
    throw new Error('Réponse LLM non JSON');
  }
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((v): v is string => typeof v === 'string')
    .map((v) => v.trim())
    .filter(Boolean)
    .slice(0, 5);
}

function normalizeLlmSummary(raw: unknown, fallback: SummaryRecord): SummaryRecord {
  if (!raw || typeof raw !== 'object') return fallback;
  const obj = raw as Record<string, unknown>;
  const tldr = asString(obj.tldr) ?? fallback.tldr;
  const keyPoints = asStringArray(obj.key_points ?? obj.keyPoints);
  const whyItMatters = asString(obj.why_it_matters ?? obj.whyItMatters) ?? fallback.whyItMatters;
  const context = asString(obj.context);
  const technical = asString(obj.technical);
  const quote = asString(obj.source_quote ?? obj.sourceQuote);
  const confidenceRaw = typeof obj.confidence === 'number' ? obj.confidence : fallback.confidence;
  return {
    tldr: truncate(tldr, 420),
    keyPoints: (keyPoints.length > 0 ? keyPoints : fallback.keyPoints).map((p) => truncate(p, 180)),
    context: context ? truncate(context, 320) : fallback.context,
    whyItMatters: truncate(whyItMatters, 320),
    technical: technical ? truncate(technical, 320) : fallback.technical,
    confidence: clamp(confidenceRaw, 0, 1),
    sourceQuote: quote ? truncate(quote, 220) : fallback.sourceQuote,
    model: fallback.model,
    promptVersion: SUMMARY_PROMPT_VERSION,
  };
}

async function summarizeWithLlm(
  client: LlmClient,
  story: StoryRow,
  level: number,
  budget: DigestBudget,
  model: string,
): Promise<SummaryRecord> {
  const source = extractGroundingSource(story);
  const fallback = { ...buildHeuristicSummary(story, level, budget), model };

  const system = [
    'Tu es un assistant de veille. Tu résumes un article en français.',
    'Règles strictes:',
    '- Utilise UNIQUEMENT les faits présents dans le contenu fourni. N’invente rien.',
    '- Si une information manque, omets-la.',
    '- Pas de sensationnalisme, pas de clickbait.',
    '- Réponds avec un JSON valide uniquement.',
  ].join('\n');

  const user = [
    `Niveau utilisateur (1=débutant,5=expert): ${level}`,
    `Budget lecture: ${budget === 'short' ? '3 minutes' : '15 minutes'}`,
    `Titre: ${story.title}`,
    `Source: ${story.sourceName}`,
    `Catégorie: ${story.category ?? 'inconnue'}`,
    `Date: ${story.publishedAt ?? 'inconnue'}`,
    `Contenu source:\n"""${source}"""`,
    '',
    'Retourne exactement ce JSON:',
    '{"tldr":"2 phrases max","key_points":["point 1","point 2"],"context":"pour niveau 1-2 sinon null","why_it_matters":"pourquoi c est important","technical":"détails techniques pour niveau 4-5 sinon null","confidence":0.0,"source_quote":"courte citation exacte du contenu source"}',
  ].join('\n');

  const rawText = await client.chat(
    [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    { model, temperature: 0.2, json: true, maxTokens: budget === 'short' ? 350 : 700 },
  );

  const parsed = parseJsonObject(rawText);
  const summary = normalizeLlmSummary(parsed, fallback);
  if (summary.sourceQuote) {
    const needle = summary.sourceQuote.toLowerCase().replace(/\s+/g, ' ').trim();
    const hay = source.toLowerCase().replace(/\s+/g, ' ');
    if (needle.length < 12 || !hay.includes(needle.slice(0, Math.min(needle.length, 80)))) {
      summary.sourceQuote = null;
      summary.confidence = clamp(summary.confidence - 0.15, 0, 1);
    }
  } else {
    summary.confidence = clamp(summary.confidence - 0.1, 0, 1);
  }
  return summary;
}

function getStoriesForSummary(db: Db, limit: number): StoryRow[] {
  return db
    .prepare(
      `SELECT
         s.id AS storyId,
         s.title,
         a.excerpt,
         a.content,
         src.name AS sourceName,
         a.canonical_url AS sourceUrl,
         a.published_at AS publishedAt,
         a.category,
         COALESCE(sc.impact, 3) AS impact,
         COALESCE(sc.density, 3) AS density,
         COALESCE(sc.clickbait, 0) AS clickbait
       FROM stories s
       JOIN story_articles sa ON sa.story_id = s.id AND sa.is_primary = 1
       JOIN articles a ON a.id = sa.article_id
       JOIN sources src ON src.id = a.source_id
       LEFT JOIN scores sc ON sc.story_id = s.id
       ORDER BY COALESCE(sc.score, 0) DESC, COALESCE(a.published_at, a.fetched_at) DESC
       LIMIT ?`,
    )
    .all(limit) as StoryRow[];
}

function hasSummary(
  db: Db,
  storyId: number,
  level: number,
  budget: DigestBudget,
  model: string,
): boolean {
  const row = db
    .prepare(
      `SELECT 1 AS ok FROM summaries
       WHERE story_id = ? AND level = ? AND budget = ? AND locale = 'fr' AND model = ? AND prompt_version = ?
       LIMIT 1`,
    )
    .get(storyId, level, budget, model, SUMMARY_PROMPT_VERSION) as { ok: number } | undefined;
  return Boolean(row?.ok);
}

function insertSummary(
  db: Db,
  storyId: number,
  level: number,
  budget: DigestBudget,
  summary: SummaryRecord,
): void {
  db.prepare(
    `INSERT OR REPLACE INTO summaries (
      story_id, level, budget, locale, tldr, key_points, context, why_it_matters, technical,
      confidence, source_quote, model, prompt_version
    ) VALUES (?, ?, ?, 'fr', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    storyId,
    level,
    budget,
    summary.tldr,
    JSON.stringify(summary.keyPoints),
    summary.context,
    summary.whyItMatters,
    summary.technical,
    summary.confidence,
    summary.sourceQuote,
    summary.model,
    summary.promptVersion,
  );
}

export interface SummarizeReport {
  considered: number;
  generated: number;
  heuristic: number;
  llm: number;
  skipped: number;
  errors: number;
}

export async function summarizeTopStories(
  db: Db,
  options: SummarizeOptions = {},
): Promise<SummarizeReport> {
  const limit = options.limit ?? 20;
  const level = options.level ?? 3;
  const budget = options.budget ?? 'short';
  const useLlm = options.useLlm ?? false;
  const client = options.client ?? (useLlm ? createLlmClient(config.llm) : null);
  const model = options.model ?? config.llm.summaryModel;

  const stories = getStoriesForSummary(db, limit);
  let generated = 0;
  let heuristicCount = 0;
  let llmCount = 0;
  let skipped = 0;
  let errors = 0;

  for (const story of stories) {
    const modelName = useLlm ? model : 'heuristic';
    if (hasSummary(db, story.storyId, level, budget, modelName)) {
      skipped += 1;
      continue;
    }

    try {
      let summary: SummaryRecord;
      if (useLlm && client) {
        try {
          summary = await summarizeWithLlm(client, story, level, budget, model);
          llmCount += 1;
        } catch {
          summary = buildHeuristicSummary(story, level, budget);
          heuristicCount += 1;
        }
      } else {
        summary = buildHeuristicSummary(story, level, budget);
        heuristicCount += 1;
      }
      insertSummary(db, story.storyId, level, budget, summary);
      generated += 1;
    } catch {
      errors += 1;
    }
  }

  return {
    considered: stories.length,
    generated,
    heuristic: heuristicCount,
    llm: llmCount,
    skipped,
    errors,
  };
}
