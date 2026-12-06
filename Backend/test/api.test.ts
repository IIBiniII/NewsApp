import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Db } from '../src/db/client.js';
import { openDatabase } from '../src/db/client.js';
import { migrate } from '../src/db/migrate.js';
import { seed } from '../src/db/seed.js';
import { createApp } from '../src/app.js';
import type { LlmHealth } from '../src/llm/index.js';

const llmDown = async (): Promise<LlmHealth> => ({
  provider: 'lmstudio',
  status: 'down',
  baseUrl: 'http://127.0.0.1:1234/v1',
  isLocal: true,
  models: [],
  configuredModels: {
    score: 'qwen2.5-3b-instruct',
    summary: 'qwen2.5-7b-instruct',
    embed: 'text-embedding-nomic-embed-text-v1.5',
  },
  error: 'test',
});

describe('API locale', () => {
  let db: Db;

  beforeEach(() => {
    db = openDatabase(':memory:');
    migrate(db);
    seed(db);
  });

  afterEach(() => {
    db.close();
  });

  const app = () => createApp({ db, llmCheck: llmDown, httpLogging: false });

  it('répond à /health avec la base et le LLM', async () => {
    const response = await request(app()).get('/health').expect(200);

    expect(response.body.status).toBe('degraded');
    expect(response.body.db.ok).toBe(true);
    expect(response.body.db.migrationVersion).toBe(2);
    expect(response.body.db.sourceCount).toBeGreaterThan(10);
    expect(response.body.db.profileCount).toBe(1);
    expect(response.body.llm.status).toBe('down');
    expect(response.body.llm.provider).toBe('lmstudio');
    expect(response.body.llm.isLocal).toBe(true);
  });

  it('expose le profil local avec ses catégories', async () => {
    const response = await request(app()).get('/api/v1/profile').expect(200);

    expect(response.body.name).toBe('Moi');
    expect(response.body.onboarded).toBe(false);
    expect(response.body.llm).toEqual({
      provider: null,
      baseUrl: null,
      modelScore: null,
      modelSummary: null,
      modelEmbed: null,
    });
    expect(response.body.categories.map((entry: { category: string }) => entry.category)).toEqual(
      expect.arrayContaining(['tech', 'ai', 'cyber', 'france', 'world', 'economy', 'science']),
    );
  });

  it('met à jour le profil et les niveaux', async () => {
    const response = await request(app())
      .put('/api/v1/profile')
      .send({
        name: 'Alex',
        onboarded: true,
        llm: {
          provider: 'lmstudio',
          baseUrl: 'http://127.0.0.1:1234/v1',
          modelSummary: 'qwen2.5-7b-instruct',
        },
        categories: [{ category: 'tech', level: 5, enabled: true }],
      })
      .expect(200);

    expect(response.body.name).toBe('Alex');
    expect(response.body.onboarded).toBe(true);
    expect(response.body.llm.provider).toBe('lmstudio');

    const tech = response.body.categories.find(
      (entry: { category: string }) => entry.category === 'tech',
    );
    expect(tech).toMatchObject({ level: 5, enabled: true });
  });

  it('refuse un profil invalide avec une erreur normalisée', async () => {
    const response = await request(app())
      .put('/api/v1/profile')
      .send({ categories: [{ category: 'tech', level: 9, enabled: true }] })
      .expect(400);

    expect(response.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('liste les sources seedées sans clé API', async () => {
    const response = await request(app()).get('/api/v1/sources').expect(200);

    expect(Array.isArray(response.body.sources)).toBe(true);
    expect(response.body.sources.length).toBeGreaterThan(10);
    const names = response.body.sources.map((source: { name: string }) => source.name);
    expect(names).toContain('next.ink');
    expect(names).toContain('CERT-FR');
    expect(names).toContain('Hacker News (front page)');
  });

  it('renvoie une 404 JSON normalisée', async () => {
    const response = await request(app()).get('/api/v1/unknown').expect(404);

    expect(response.body.error.code).toBe('NOT_FOUND');
  });

  it('est idempotent sur les migrations et le seed', () => {
    expect(() => {
      migrate(db);
      seed(db);
      seed(db);
    }).not.toThrow();

    const profiles = db.prepare('SELECT COUNT(*) AS n FROM profiles').get() as { n: number };
    const sources = db.prepare('SELECT COUNT(*) AS n FROM sources').get() as { n: number };
    expect(profiles.n).toBe(1);
    expect(sources.n).toBeGreaterThan(10);
  });
});
