import { Router } from 'express';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { AppError, parseBody } from './errors.js';

interface ProfileRow {
  id: number;
  name: string;
  timezone: string;
  language: string;
  onboarded: number;
  llm_provider: string | null;
  llm_base_url: string | null;
  llm_model_score: string | null;
  llm_model_summary: string | null;
  llm_model_embed: string | null;
  created_at: string;
  updated_at: string;
}

interface ProfileCategoryRow {
  category: string;
  level: number;
  enabled: number;
}

interface ProfileResponse {
  id: number;
  name: string;
  timezone: string;
  language: string;
  onboarded: boolean;
  llm: {
    provider: string | null;
    baseUrl: string | null;
    modelScore: string | null;
    modelSummary: string | null;
    modelEmbed: string | null;
  };
  categories: Array<{ category: string; level: number; enabled: boolean }>;
  createdAt: string;
  updatedAt: string;
}

const categorySchema = z.object({
  category: z.string().min(1).max(40),
  level: z.number().int().min(1).max(5),
  enabled: z.boolean(),
});

const updateProfileSchema = z.object({
  name: z.string().min(1).max(80).optional(),
  timezone: z.string().min(1).max(80).optional(),
  language: z.string().length(2).optional(),
  onboarded: z.boolean().optional(),
  llm: z
    .object({
      provider: z.enum(['lmstudio', 'ollama', 'openai-compatible']).nullable().optional(),
      baseUrl: z.string().url().nullable().optional(),
      modelScore: z.string().min(1).max(200).nullable().optional(),
      modelSummary: z.string().min(1).max(200).nullable().optional(),
      modelEmbed: z.string().min(1).max(200).nullable().optional(),
    })
    .optional(),
  categories: z.array(categorySchema).max(20).optional(),
});

function getProfileRow(db: Db): ProfileRow {
  const profile = db.prepare('SELECT * FROM profiles ORDER BY id LIMIT 1').get() as
    ProfileRow | undefined;

  if (!profile) {
    throw new AppError(500, 'PROFILE_MISSING', 'Aucun profil local n’est initialisé.');
  }

  return profile;
}

function toProfileResponse(db: Db, profile: ProfileRow): ProfileResponse {
  const rows = db
    .prepare(
      'SELECT category, level, enabled FROM profile_categories WHERE profile_id = ? ORDER BY category',
    )
    .all(profile.id) as ProfileCategoryRow[];

  return {
    id: profile.id,
    name: profile.name,
    timezone: profile.timezone,
    language: profile.language,
    onboarded: profile.onboarded === 1,
    llm: {
      provider: profile.llm_provider,
      baseUrl: profile.llm_base_url,
      modelScore: profile.llm_model_score,
      modelSummary: profile.llm_model_summary,
      modelEmbed: profile.llm_model_embed,
    },
    categories: rows.map((row) => ({
      category: row.category,
      level: row.level,
      enabled: row.enabled === 1,
    })),
    createdAt: profile.created_at,
    updatedAt: profile.updated_at,
  };
}

export function createProfileRouter(db: Db): Router {
  const router = Router();

  router.get('/profile', (_req, res) => {
    const profile = getProfileRow(db);
    res.json(toProfileResponse(db, profile));
  });

  router.put('/profile', (req, res) => {
    const input = parseBody(updateProfileSchema, req.body);
    const profile = getProfileRow(db);

    const update = db.transaction(() => {
      const fields: string[] = [];
      const values: unknown[] = [];

      if (input.name !== undefined) {
        fields.push('name = ?');
        values.push(input.name);
      }
      if (input.timezone !== undefined) {
        fields.push('timezone = ?');
        values.push(input.timezone);
      }
      if (input.language !== undefined) {
        fields.push('language = ?');
        values.push(input.language);
      }
      if (input.onboarded !== undefined) {
        fields.push('onboarded = ?');
        values.push(input.onboarded ? 1 : 0);
      }
      if (input.llm?.provider !== undefined) {
        fields.push('llm_provider = ?');
        values.push(input.llm.provider);
      }
      if (input.llm?.baseUrl !== undefined) {
        fields.push('llm_base_url = ?');
        values.push(input.llm.baseUrl);
      }
      if (input.llm?.modelScore !== undefined) {
        fields.push('llm_model_score = ?');
        values.push(input.llm.modelScore);
      }
      if (input.llm?.modelSummary !== undefined) {
        fields.push('llm_model_summary = ?');
        values.push(input.llm.modelSummary);
      }
      if (input.llm?.modelEmbed !== undefined) {
        fields.push('llm_model_embed = ?');
        values.push(input.llm.modelEmbed);
      }

      if (fields.length > 0) {
        fields.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')");
        values.push(profile.id);
        db.prepare(`UPDATE profiles SET ${fields.join(', ')} WHERE id = ?`).run(...values);
      }

      if (input.categories) {
        const upsert = db.prepare(`
          INSERT INTO profile_categories (profile_id, category, level, enabled)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(profile_id, category) DO UPDATE SET
            level = excluded.level,
            enabled = excluded.enabled
        `);

        for (const category of input.categories) {
          upsert.run(profile.id, category.category, category.level, category.enabled ? 1 : 0);
        }
      }
    });

    update();
    res.json(toProfileResponse(db, getProfileRow(db)));
  });

  return router;
}
