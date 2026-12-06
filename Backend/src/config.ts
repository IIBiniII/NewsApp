import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const backendRoot = path.resolve(currentDir, '..');
const projectRoot = path.resolve(backendRoot, '..');

// Charge .env à la racine puis dans Backend/.env si présent.
// Le premier fichier trouvé gagne grâce à override: false.
for (const envPath of [path.join(projectRoot, '.env'), path.join(backendRoot, '.env')]) {
  if (fs.existsSync(envPath)) {
    dotenv.config({ path: envPath, override: false });
  }
}

const emptyToUndefined = (value: unknown): unknown =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

const booleanFromEnv = z
  .union([z.boolean(), z.string()])
  .default(true)
  .transform((value) => {
    if (typeof value === 'boolean') return value;
    return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
  });

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().positive().max(65535).default(8035),
  TZ: z.string().min(1).default('Europe/Paris'),
  APP_TOKEN: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  DB_PATH: z.string().min(1).default('data/news.db'),
  LOG_DIR: z.string().min(1).default('logs'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  BACKUP_DIR: z.string().min(1).default('backups'),
  SERVE_FRONTEND: booleanFromEnv.default(false),
  FRONTEND_DIST: z.string().min(1).default('../NewsApp/dist/NewsApp/browser'),
  CORS_ORIGINS: z.string().default('http://localhost:4200,http://127.0.0.1:4200'),

  // LLM (LM Studio par défaut ; Ollama / API OpenAI-compatible supportés)
  LLM_PROVIDER: z.enum(['lmstudio', 'ollama', 'openai-compatible']).default('lmstudio'),
  LLM_BASE_URL: z.preprocess(emptyToUndefined, z.string().url().optional()),
  LLM_API_KEY: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  LLM_MODEL_SCORE: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  LLM_MODEL_SUMMARY: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  LLM_MODEL_EMBED: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  LLM_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),

  // Compat ascendante (déprécié) — utilisé seulement si LLM_* absent
  OLLAMA_URL: z.preprocess(emptyToUndefined, z.string().url().optional()),
  OLLAMA_MODEL_SCORE: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  OLLAMA_MODEL_SUMMARY: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  OLLAMA_MODEL_EMBED: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  OLLAMA_TIMEOUT_MS: z.coerce.number().int().positive().optional(),

  DIGEST_HOUR: z.coerce.number().int().min(0).max(23).default(6),
  DIGEST_MINUTE: z.coerce.number().int().min(0).max(59).default(30),
  SCHEDULER_ENABLED: booleanFromEnv.default(false),
  TLS_CERT: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  TLS_KEY: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  HTTPS_PORT: z.coerce.number().int().positive().max(65535).default(8443),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('Configuration invalide :');
  for (const issue of parsed.error.issues) {
    console.error(`- ${issue.path.join('.') || '(racine)'} : ${issue.message}`);
  }
  process.exit(1);
}

const env = parsed.data;

// Applique le fuseau horaire avant toute utilisation de Date/Intl.
process.env['TZ'] = env.TZ;

const resolveBackendPath = (value: string): string =>
  path.isAbsolute(value) ? value : path.resolve(backendRoot, value);

function normalizeBaseUrl(url: string): string {
  return url.replace(/\/+$/, '');
}

function defaultBaseUrl(provider: 'lmstudio' | 'ollama' | 'openai-compatible'): string {
  switch (provider) {
    case 'ollama':
      return 'http://127.0.0.1:11434';
    case 'lmstudio':
    case 'openai-compatible':
    default:
      return 'http://127.0.0.1:1234/v1';
  }
}

const legacyOllama = Boolean(
  env.OLLAMA_URL || env.OLLAMA_MODEL_SCORE || env.OLLAMA_MODEL_SUMMARY || env.OLLAMA_MODEL_EMBED,
);
const llmProviderExplicit =
  process.env['LLM_PROVIDER'] !== undefined || process.env['LLM_BASE_URL'] !== undefined;
const effectiveProvider = !llmProviderExplicit && legacyOllama ? 'ollama' : env.LLM_PROVIDER;
const llmBaseUrl = normalizeBaseUrl(
  env.LLM_BASE_URL ?? env.OLLAMA_URL ?? defaultBaseUrl(effectiveProvider),
);

const defaultScoreModel =
  effectiveProvider === 'ollama' ? 'qwen2.5:3b-instruct' : 'qwen2.5-3b-instruct';
const defaultSummaryModel =
  effectiveProvider === 'ollama' ? 'qwen2.5:7b-instruct' : 'qwen2.5-7b-instruct';
const defaultEmbedModel =
  effectiveProvider === 'ollama' ? 'nomic-embed-text' : 'text-embedding-nomic-embed-text-v1.5';

function isLocalHost(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname;
    return ['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0'].includes(host);
  } catch {
    return false;
  }
}

export const config = {
  env: env.NODE_ENV,
  isProduction: env.NODE_ENV === 'production',
  host: env.HOST,
  port: env.PORT,
  timezone: env.TZ,
  appToken: env.APP_TOKEN,
  dbPath: resolveBackendPath(env.DB_PATH),
  logDir: resolveBackendPath(env.LOG_DIR),
  logLevel: env.LOG_LEVEL,
  backupDir: resolveBackendPath(env.BACKUP_DIR),
  serveFrontend: env.SERVE_FRONTEND,
  frontendDist: path.resolve(backendRoot, env.FRONTEND_DIST),
  corsOrigins: env.CORS_ORIGINS.split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
  llm: {
    provider: effectiveProvider,
    baseUrl: llmBaseUrl,
    apiKey: env.LLM_API_KEY,
    scoreModel: env.LLM_MODEL_SCORE ?? env.OLLAMA_MODEL_SCORE ?? defaultScoreModel,
    summaryModel: env.LLM_MODEL_SUMMARY ?? env.OLLAMA_MODEL_SUMMARY ?? defaultSummaryModel,
    embedModel: env.LLM_MODEL_EMBED ?? env.OLLAMA_MODEL_EMBED ?? defaultEmbedModel,
    timeoutMs: env.LLM_TIMEOUT_MS ?? env.OLLAMA_TIMEOUT_MS ?? 120_000,
    isLocal: isLocalHost(llmBaseUrl),
  },
  digest: {
    hour: env.DIGEST_HOUR,
    minute: env.DIGEST_MINUTE,
  },
  schedulerEnabled: env.SCHEDULER_ENABLED,
  tls: {
    cert: env.TLS_CERT ? resolveBackendPath(env.TLS_CERT) : undefined,
    key: env.TLS_KEY ? resolveBackendPath(env.TLS_KEY) : undefined,
    port: env.HTTPS_PORT,
  },
  backendRoot,
  projectRoot,
} as const;

export type Config = typeof config;
