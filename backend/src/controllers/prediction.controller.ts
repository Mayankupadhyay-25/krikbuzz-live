import type { NextFunction, Request, Response } from 'express';
import type { PredictionRepository } from '../repositories/prediction.repository.js';
import { AppError } from '../utils/errors.js';
import { createPredictionSchema } from '../utils/prediction.validation.js';

function getMatchIdParam(req: Request): string {
  const id = req.params.id;
  if (typeof id !== 'string' || id.trim().length === 0) {
    throw AppError.badRequest('Match ID is required');
  }
  return id.trim();
}

export interface PredictionControllerDependencies {
  predictionRepository: PredictionRepository;
}

export function createPredictionController({
  predictionRepository,
}: PredictionControllerDependencies) {
  return {
    async submitPrediction(
      req: Request,
      res: Response,
      next: NextFunction,
    ): Promise<void> {
      try {
        if (!req.user) {
          throw AppError.unauthorized('Authentication required');
        }
        if (req.user.role !== 'fan') {
          throw AppError.forbidden('Only fan accounts can submit predictions');
        }

        const matchId = getMatchIdParam(req);
        const parsed = createPredictionSchema.safeParse(req.body);
        if (!parsed.success) {
          const message =
            parsed.error.issues[0]?.message ?? 'Invalid prediction request body';
          throw AppError.badRequest(message);
        }

        const prediction = await predictionRepository.submitPrediction({
          matchId,
          userId: req.user.id,
          inningsNumber: parsed.data.innings as 1 | 2,
          overNumber: parsed.data.over,
          bucket: parsed.data.bucket,
        });

        res.status(201).json({ prediction });
      } catch (error) {
        next(error);
      }
    },

    async getMyPredictions(
      req: Request,
      res: Response,
      next: NextFunction,
    ): Promise<void> {
      try {
        if (!req.user) {
          throw AppError.unauthorized('Authentication required');
        }

        const matchId = getMatchIdParam(req);
        const result = await predictionRepository.getUserPredictionsForMatch(
          matchId,
          req.user.id,
        );
        if (!result) {
          throw AppError.notFound(`Match "${matchId}" not found`);
        }

        res.status(200).json(result);
      } catch (error) {
        next(error);
      }
    },

    async getLeaderboard(
      req: Request,
      res: Response,
      next: NextFunction,
    ): Promise<void> {
      try {
        const matchId = getMatchIdParam(req);
        const result = await predictionRepository.getLeaderboardForMatch(matchId);
        if (!result) {
          throw AppError.notFound(`Match "${matchId}" not found`);
        }

        res.status(200).json(result);
      } catch (error) {
        next(error);
      }
    },
  };
}
