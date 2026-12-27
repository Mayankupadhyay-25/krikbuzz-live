import type { NextFunction, Request, Response } from 'express';
import type { MatchRepository } from '../repositories/match.repository.js';
import type { MatchQaService } from '../services/matchQa.service.js';
import type { SimulatorService } from '../services/simulator.service.js';
import { askQuestionSchema } from '../utils/ask.validation.js';
import { AppError } from '../utils/errors.js';
import type { SlidingWindowRateLimiter } from '../utils/slidingWindowLimiter.js';

function parseSinceQueryParam(rawSince: unknown): number {
  if (rawSince === undefined) {
    return 0;
  }

  if (typeof rawSince !== 'string' || !/^\d+$/.test(rawSince)) {
    throw AppError.badRequest(
      'Query parameter "since" must be a non-negative integer',
    );
  }

  const parsed = Number(rawSince);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw AppError.badRequest(
      'Query parameter "since" must be a non-negative safe integer',
    );
  }

  return parsed;
}

function getMatchIdParam(req: Request): string {
  const id = req.params.id;
  if (typeof id !== 'string' || id.trim().length === 0) {
    throw AppError.badRequest('Match ID is required');
  }
  return id.trim();
}

export interface MatchControllerDependencies {
  matchRepository: MatchRepository;
  simulatorService: SimulatorService;
  matchQaService: MatchQaService;
  askRateLimiter: SlidingWindowRateLimiter;
}

export function createMatchController({
  matchRepository,
  simulatorService,
  matchQaService,
  askRateLimiter,
}: MatchControllerDependencies) {
  return {
    async listMatches(
      _req: Request,
      res: Response,
      next: NextFunction,
    ): Promise<void> {
      try {
        const matches = await matchRepository.listMatches();
        res.status(200).json({ matches });
      } catch (error) {
        next(error);
      }
    },

    async getMatchById(
      req: Request,
      res: Response,
      next: NextFunction,
    ): Promise<void> {
      try {
        const matchId = getMatchIdParam(req);
        const match = await matchRepository.getMatchDetail(matchId);
        if (!match) {
          throw AppError.notFound(`Match "${matchId}" not found`);
        }

        res.status(200).json({ match });
      } catch (error) {
        next(error);
      }
    },

    async getMatchBalls(
      req: Request,
      res: Response,
      next: NextFunction,
    ): Promise<void> {
      try {
        const matchId = getMatchIdParam(req);
        const since = parseSinceQueryParam(req.query.since);

        const exists = await matchRepository.matchExists(matchId);
        if (!exists) {
          throw AppError.notFound(`Match "${matchId}" not found`);
        }

        const balls = await matchRepository.getBallsSince(matchId, since);
        res.status(200).json({ balls });
      } catch (error) {
        next(error);
      }
    },

    async simulateMatchBall(
      req: Request,
      res: Response,
      next: NextFunction,
    ): Promise<void> {
      try {
        const matchId = getMatchIdParam(req);
        const ballEvent = await simulatorService.simulateNextBall(matchId);
        res.status(201).json(ballEvent);
      } catch (error) {
        next(error);
      }
    },

    async askMatchQuestion(
      req: Request,
      res: Response,
      next: NextFunction,
    ): Promise<void> {
      let reservation: ReturnType<SlidingWindowRateLimiter['reserve']> | null = null;
      let releaseOnFailure = true;

      try {
        const matchId = getMatchIdParam(req);
        const parsed = askQuestionSchema.safeParse(req.body);
        if (!parsed.success) {
          const message =
            parsed.error.issues[0]?.message ?? 'Invalid question payload';
          throw AppError.badRequest(message);
        }

        const rateLimitKey =
          req.user?.id ?? req.ip ?? req.socket.remoteAddress ?? 'anonymous';
        reservation = askRateLimiter.reserve(rateLimitKey);
        if (!reservation.allowed) {
          res.setHeader('Retry-After', String(reservation.retryAfterSeconds));
          throw AppError.tooManyRequests(
            'Question rate limit exceeded. Please try again shortly.',
          );
        }

        const match = await matchRepository.getMatchDetail(matchId);
        if (!match) {
          throw AppError.notFound(`Match "${matchId}" not found`);
        }

        const answer = await matchQaService.answerQuestion(
          match,
          parsed.data.question,
        );
        releaseOnFailure = false;

        res.status(200).json({ answer });
      } catch (error) {
        if (releaseOnFailure && reservation?.allowed) {
          reservation.release();
        }
        next(error);
      }
    },
  };
}
