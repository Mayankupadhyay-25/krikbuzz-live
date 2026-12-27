import { Router } from 'express';
import { createAuthController } from '../controllers/auth.controller.js';
import type { AuthMiddleware } from '../middleware/auth.middleware.js';
import { createRateLimiter } from '../middleware/rateLimit.middleware.js';
import type { AuthService } from '../services/auth.service.js';

const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;

export interface AuthRouterDependencies {
  authService: AuthService;
  authMiddleware: AuthMiddleware;
}

/**
 * Create the /api/auth Express router with isolated rate limiters.
 */
export function createAuthRouter({
  authService,
  authMiddleware,
}: AuthRouterDependencies): Router {
  const router = Router();
  const controller = createAuthController(authService);

  const signupRateLimiter = createRateLimiter({
    windowMs: FIFTEEN_MINUTES_MS,
    maxRequests: 10,
    message: 'Too many signup attempts, please try again later',
  });

  const loginRateLimiter = createRateLimiter({
    windowMs: FIFTEEN_MINUTES_MS,
    maxRequests: 20,
    message: 'Too many login attempts, please try again later',
  });

  router.post('/signup', signupRateLimiter, controller.signup);
  router.post('/login', loginRateLimiter, controller.login);
  router.get('/me', authMiddleware.requireAuth, controller.me);

  return router;
}
