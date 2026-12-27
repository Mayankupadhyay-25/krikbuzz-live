import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { AppError } from '../utils/errors.js';

export interface RateLimiterOptions {
  windowMs: number;
  maxRequests: number;
  message?: string;
}

export interface RateLimiterMiddleware extends RequestHandler {
  reset(): void;
}

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

/**
 * Create an isolated fixed-window per-IP rate limiter middleware.
 * Uses req.ip (with Express trust proxy disabled by default) so spoofed proxy headers are ignored.
 */
export function createRateLimiter(options: RateLimiterOptions): RateLimiterMiddleware {
  const { windowMs, maxRequests, message = 'Too many authentication attempts' } = options;
  const store = new Map<string, RateLimitEntry>();

  const middleware = ((req: Request, res: Response, next: NextFunction): void => {
    const key = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();

    const existing = store.get(key);
    if (!existing || existing.resetAt <= now) {
      store.set(key, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }

    existing.count += 1;
    if (existing.count > maxRequests) {
      const retryAfterSeconds = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      next(AppError.tooManyRequests(message));
      return;
    }

    next();
  }) as RateLimiterMiddleware;

  middleware.reset = () => {
    store.clear();
  };

  return middleware;
}
