import type { NextFunction, Request, Response } from 'express';
import { sanitizeDatabaseErrorMessage } from '../config/database.js';
import { AppError } from '../utils/errors.js';

interface BodyParserError extends SyntaxError {
  status?: number;
  type?: string;
}

function isBodyParserSyntaxError(error: unknown): error is BodyParserError {
  return (
    error instanceof SyntaxError &&
    typeof (error as BodyParserError).status === 'number' &&
    'body' in error
  );
}

function isPayloadTooLargeError(error: unknown): error is BodyParserError {
  return (
    typeof error === 'object' &&
    error !== null &&
    ((error as BodyParserError).type === 'entity.too.large' ||
      (error as BodyParserError).status === 413)
  );
}

/**
 * Centralized Express error handler that avoids leaking internal details or credentials.
 */
export function errorHandler(
  error: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (error instanceof AppError) {
    res.status(error.statusCode).json({ error: error.message });
    return;
  }

  if (isPayloadTooLargeError(error)) {
    res.status(413).json({ error: 'Request payload too large' });
    return;
  }

  if (isBodyParserSyntaxError(error)) {
    res.status(400).json({ error: 'Invalid JSON request body' });
    return;
  }

  const message =
    error instanceof Error ? sanitizeDatabaseErrorMessage(error.message) : 'Unknown error';
  console.error(`Unhandled server error: ${message}`);

  res.status(500).json({ error: 'Internal server error' });
}
