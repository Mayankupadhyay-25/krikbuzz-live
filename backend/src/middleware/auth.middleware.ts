import type { NextFunction, Request, Response } from 'express';
import {
  postgresUserRepository,
  type UserRepository,
} from '../repositories/user.repository.js';
import { serializeUser, verifyAccessToken } from '../services/auth.service.js';
import { AppError } from '../utils/errors.js';

export interface AuthMiddleware {
  requireAuth: (req: Request, res: Response, next: NextFunction) => Promise<void>;
  requireAdmin: (req: Request, res: Response, next: NextFunction) => void;
  requireFan: (req: Request, res: Response, next: NextFunction) => void;
}

function extractBearerToken(authorizationHeader: string | undefined): string {
  if (!authorizationHeader) {
    throw AppError.unauthorized('Missing authorization header');
  }

  const parts = authorizationHeader.trim().split(/\s+/);
  if (parts.length !== 2 || parts[0]?.toLowerCase() !== 'bearer' || !parts[1]) {
    throw AppError.unauthorized('Malformed authorization header');
  }

  return parts[1];
}

/**
 * Create authentication and role-enforcement middleware backed by the given user repository.
 */
export function createAuthMiddleware(
  userRepository: UserRepository = postgresUserRepository,
  tokenVerifier: (token: string) => string = verifyAccessToken,
): AuthMiddleware {
  const requireAuth = async (
    req: Request,
    _res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const token = extractBearerToken(req.headers.authorization);
      const userId = tokenVerifier(token);

      const user = await userRepository.findById(userId);
      if (!user) {
        throw AppError.unauthorized('Authenticated user does not exist');
      }

      // Always attach the authoritative database user and current database role.
      req.user = serializeUser(user);
      next();
    } catch (error) {
      next(error);
    }
  };

  const requireAdmin = (
    req: Request,
    _res: Response,
    next: NextFunction,
  ): void => {
    if (!req.user) {
      next(AppError.unauthorized('Authentication required'));
      return;
    }

    if (req.user.role !== 'admin') {
      next(AppError.forbidden('Admin privileges required'));
      return;
    }

    next();
  };

  const requireFan = (
    req: Request,
    _res: Response,
    next: NextFunction,
  ): void => {
    if (!req.user) {
      next(AppError.unauthorized('Authentication required'));
      return;
    }

    if (req.user.role !== 'fan') {
      next(AppError.forbidden('Only fan accounts can perform this action'));
      return;
    }

    next();
  };

  return { requireAuth, requireAdmin, requireFan };
}

export const { requireAuth, requireAdmin, requireFan } = createAuthMiddleware();
