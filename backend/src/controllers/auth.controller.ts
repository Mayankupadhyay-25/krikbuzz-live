import type { NextFunction, Request, Response } from 'express';
import { type AuthService, serializeUser } from '../services/auth.service.js';
import { loginSchema, signupSchema } from '../utils/auth.validation.js';
import { AppError } from '../utils/errors.js';

function formatZodValidationError(issues: ReadonlyArray<{ message: string }>): string {
  return issues[0]?.message ?? 'Invalid request payload';
}

/**
 * Create authentication HTTP controllers backed by the supplied AuthService.
 */
export function createAuthController(authService: AuthService) {
  return {
    async signup(req: Request, res: Response, next: NextFunction): Promise<void> {
      try {
        const parsed = signupSchema.safeParse(req.body);
        if (!parsed.success) {
          throw AppError.badRequest(formatZodValidationError(parsed.error.issues));
        }

        const authResponse = await authService.signup(parsed.data);
        res.status(201).json(authResponse);
      } catch (error) {
        next(error);
      }
    },

    async login(req: Request, res: Response, next: NextFunction): Promise<void> {
      try {
        const parsed = loginSchema.safeParse(req.body);
        if (!parsed.success) {
          throw AppError.badRequest(formatZodValidationError(parsed.error.issues));
        }

        const authResponse = await authService.login(parsed.data);
        res.status(200).json(authResponse);
      } catch (error) {
        next(error);
      }
    },

    me(req: Request, res: Response, next: NextFunction): void {
      if (!req.user) {
        next(AppError.unauthorized('Authentication required'));
        return;
      }

      res.status(200).json({
        user: serializeUser(req.user),
      });
    },
  };
}
