import type { RequestHandler } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { config } from '../config.js';

export const helmetMiddleware = helmet({
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false,
});

export const corsMiddleware = cors({
  origin: config.corsOrigins.length > 0 ? config.corsOrigins : false,
});

export const apiRateLimit = rateLimit({
  windowMs: 60_000,
  limit: 240,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: {
    error: {
      code: 'RATE_LIMITED',
      message: 'Trop de requêtes. Réessaie dans une minute.',
    },
  },
});

/**
 * Token optionnel pour l'accès LAN.
 * En local (APP_TOKEN vide), aucune authentification n'est demandée.
 */
export const authMiddleware: RequestHandler = (req, res, next) => {
  const token = config.appToken;
  if (!token) {
    next();
    return;
  }

  const isHealth = req.path === '/health' || req.path === '/api/v1/health';
  const isApi = req.path.startsWith('/api/');
  if (req.method === 'OPTIONS' || isHealth || !isApi) {
    next();
    return;
  }

  if (req.header('x-app-token') === token) {
    next();
    return;
  }

  res.status(401).json({
    error: {
      code: 'UNAUTHORIZED',
      message: 'Token applicatif requis.',
    },
  });
};
