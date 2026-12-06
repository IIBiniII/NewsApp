import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { openDatabase } from '../src/db/client.js';
import { migrate } from '../src/db/migrate.js';
import { seed } from '../src/db/seed.js';
import { createApp } from '../src/app.js';
import type { Db } from '../src/db/client.js';
import { summarizeTopStories } from '../src/pipeline/summarize.js';
import { buildDigest } from '../src/pipeline/digest.js';

const llmDown = async () => ({
  provider: 'lmstudio' as const,
  status: 'down' as const,
  baseUrl: 'http://127.0.0.1:1234/v1',
  isLocal: true,
  models: [],
  configuredModels: { score: 's', summary: 's', embed: 'e' },
  error: 'test',
});

function seedContent(db: Db) {
  const sourceId = Number(
    db.prepare(`INSERT INTO sources (name,url,kind,adapter,category,lang,trust,fetch_interval_minutes,max_items,enabled)
      VALUES ('Test','https://test/feed','rss','rss','tech','fr',4,60,10,1)`).run().lastInsertRowid,
  );
  const insertArticle = db.prepare(`INSERT INTO articles (source_id,url,canonical_url,url_hash,title,excerpt,content,author,published_at,fetched_at,lang,category,raw_hash)
    VALUES (?,?,?,?,?,?,?,?,?,datetime('now'),?,?,?)`);
  const insertStory = db.prepare(`INSERT INTO stories (story_key,title,first_seen_at,last_seen_at,article_count) VALUES (?,?,?,?,1)`);
  const link = db.prepare(`INSERT INTO story_articles (story_id,article_id,similarity,is_primary) VALUES (?,?,1,1)`);
  const score = db.prepare(`INSERT INTO scores (story_id,impact,density,clickbait,relevance,novelty,score,reason,model,prompt_version) VALUES (?,?,?,?,?,?,?,?,?,?)`);

  for (let i = 1; i <= 6; i++) {
    const aId = Number(insertArticle.run(sourceId, `https://t/${i}`, `https://t/${i}`, `h${i}`, `Titre ${i}`, `Résumé ${i} avec des détails 2026.`, `Contenu ${i} assez long.`, 'Auteur', new Date().toISOString(), 'fr', i % 2 === 0 ? 'tech' : 'cyber', `r${i}`).lastInsertRowid);
    const sId = Number(insertStory.run(`k${i}`, `Titre ${i}`, new Date().toISOString(), new Date().toISOString()).lastInsertRowid);
    link.run(sId, aId);
    score.run(sId, 4, 4, 0, 3, 4, 3.5 - i * 0.1, 'test', 'heuristic:v1', 'heuristic-v1');
  }
}

describe('digest', () => {
  let db: Db;
  beforeEach(() => { db = openDatabase(':memory:'); migrate(db); seed(db); seedContent(db); });
  afterEach(() => { db.close(); });

  it('construit un digest avec résumés heuristiques', async () => {
    const sum = await summarizeTopStories(db, { budget: 'short', limit: 10, useLlm: false });
    expect(sum.generated).toBeGreaterThan(0);
    const built = buildDigest(db, { budget: 'short', date: '2026-12-05' });
    expect(built.items).toBeGreaterThan(0);

    const app = createApp({ db, llmCheck: llmDown, httpLogging: false });
    const res = await request(app).get('/api/v1/digest/2026-12-05?budget=short').expect(200);
    expect(res.body.date).toBe('2026-12-05');
    expect(res.body.itemCount).toBeGreaterThan(0);
    expect(res.body.sections.length).toBeGreaterThan(0);
    const first = res.body.sections[0].items[0];
    expect(first.summary.tldr).toBeTruthy();
    expect(Array.isArray(first.summary.keyPoints)).toBe(true);
  });

  it('renvoie 404 si digest absent', async () => {
    const app = createApp({ db, llmCheck: llmDown, httpLogging: false });
    const res = await request(app).get('/api/v1/digest/2099-01-01?budget=short').expect(404);
    expect(res.body.error.code).toBe('DIGEST_NOT_FOUND');
  });
});
