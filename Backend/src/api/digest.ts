import { Router } from 'express';
import type { Db } from '../db/client.js';
import { getDigestPayload } from '../pipeline/digest.js';
import type { DigestBudget } from '../pipeline/summarize.js';
import { localDateString } from '../utils/dates.js';

function parseBudget(value: unknown): DigestBudget {
  return value === 'long' ? 'long' : 'short';
}

function isDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

export function createDigestRouter(db: Db): Router {
  const router = Router();

  router.get('/digest/today', (req, res) => {
    const budget = parseBudget(req.query.budget);
    const date = localDateString();
    const payload = getDigestPayload(db, date, budget);
    if (!payload) {
      res.status(404).json({
        error: { code: 'DIGEST_NOT_FOUND', message: `Aucun digest ${budget} pour ${date}.` },
      });
      return;
    }
    res.json(payload);
  });

  router.get('/digest/:date', (req, res) => {
    const date = String(req.params.date ?? '');
    if (!isDate(date)) {
      res
        .status(400)
        .json({ error: { code: 'INVALID_DATE', message: 'Format de date attendu: YYYY-MM-DD.' } });
      return;
    }
    const budget = parseBudget(req.query.budget);
    const payload = getDigestPayload(db, date, budget);
    if (!payload) {
      res.status(404).json({
        error: { code: 'DIGEST_NOT_FOUND', message: `Aucun digest ${budget} pour ${date}.` },
      });
      return;
    }
    res.json(payload);
  });

  return router;
}
