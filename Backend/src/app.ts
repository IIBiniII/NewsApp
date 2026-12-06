import fs from 'node:fs';
import path from 'node:path';
import express, { type Express } from 'express';
import { config } from './config.js';
import type { Db } from './db/client.js';
import { createHealthRouter, type LlmCheck } from './api/health.js';
import { createProfileRouter } from './api/profile.js';
import { createSourcesRouter } from './api/sources.js';
import { createDigestRouter } from './api/digest.js';
import { errorHandler, notFoundHandler } from './api/errors.js';
import {
  apiRateLimit,
  authMiddleware,
  corsMiddleware,
  helmetMiddleware,
} from './api/middleware.js';
import { httpLogger } from './utils/logger.js';

export interface AppOptions {
  db: Db;
  llmCheck?: LlmCheck;
  httpLogging?: boolean;
}

export function createApp({ db, llmCheck, httpLogging = true }: AppOptions): Express {
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', false);

  app.use(helmetMiddleware);
  if (httpLogging) {
    app.use(httpLogger);
  }
  app.use(express.json({ limit: '256kb' }));
  app.use(authMiddleware);

  // Alias simple pour les sondes locales.
  app.use(createHealthRouter(db, llmCheck));

  const api = express.Router();
  api.use(corsMiddleware);
  api.use(apiRateLimit);
  api.use(createHealthRouter(db, llmCheck));
  api.use(createProfileRouter(db));
  api.use(createSourcesRouter(db));
  api.use(createDigestRouter(db));
  app.use('/api/v1', api);

  const frontendIndex = path.join(config.frontendDist, 'index.html');
  if (config.serveFrontend && fs.existsSync(frontendIndex)) {
    app.use(
      express.static(config.frontendDist, {
        index: false,
        maxAge: '1h',
      }),
    );

    app.get(/^(?!\/api(?:\/|$)).*/, (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(frontendIndex);
    });
  }

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
