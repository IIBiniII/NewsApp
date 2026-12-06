import type { ErrorRequestHandler, RequestHandler } from 'express';
import { z } from 'zod';
import { logger } from '../utils/logger.js';

export class AppError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export function parseBody<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Données invalides', result.error.issues);
  }
  return result.data;
}

export const notFoundHandler: RequestHandler = (req, res) => {
  res.status(404).json({
    error: {
      code: 'NOT_FOUND',
      message: `Route inconnue : ${req.method} ${req.originalUrl}`,
    },
  });
};

export const errorHandler: ErrorRequestHandler = (error, req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }

  if (error instanceof AppError) {
    res.status(error.statusCode).json({
      error: {
        code: error.code,
        message: error.message,
        details: error.details,
      },
    });
    return;
  }

  const maybeBodyError = error as {
    type?: string;
    status?: number;
    message?: string;
  };
  if (maybeBodyError.type === 'entity.parse.failed') {
    res.status(400).json({
      error: {
        code: 'INVALID_JSON',
        message: 'Le corps de la requête n’est pas un JSON valide.',
      },
    });
    return;
  }

  logger.error({ err: error, method: req.method, url: req.originalUrl }, 'Unhandled request error');

  res.status(500).json({
    error: {
      code: 'INTERNAL_ERROR',
      message:
        process.env['NODE_ENV'] === 'production'
          ? 'Erreur interne du serveur.'
          : (maybeBodyError.message ?? 'Erreur interne du serveur.'),
    },
  });
};
