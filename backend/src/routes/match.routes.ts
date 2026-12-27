import { Router } from 'express';
import { createChatController } from '../controllers/chat.controller.js';
import { createMatchController } from '../controllers/match.controller.js';
import { createPredictionController } from '../controllers/prediction.controller.js';
import type { AuthMiddleware } from '../middleware/auth.middleware.js';
import type { ChatRepository } from '../repositories/chat.repository.js';
import type { MatchRepository } from '../repositories/match.repository.js';
import type { PredictionRepository } from '../repositories/prediction.repository.js';
import type { ChatModerationService } from '../services/chatModeration.service.js';
import type { MatchQaService } from '../services/matchQa.service.js';
import type { SimulatorService } from '../services/simulator.service.js';
import type { BallEventPublisher } from '../simulator/events.js';
import type { SlidingWindowRateLimiter } from '../utils/slidingWindowLimiter.js';

export interface MatchRouterDependencies {
  matchRepository: MatchRepository;
  predictionRepository: PredictionRepository;
  chatRepository: ChatRepository;
  chatModerationService: ChatModerationService;
  chatRateLimiter: SlidingWindowRateLimiter;
  matchQaService: MatchQaService;
  askRateLimiter: SlidingWindowRateLimiter;
  eventPublisher: BallEventPublisher;
  simulatorService: SimulatorService;
  authMiddleware: AuthMiddleware;
}

/**
 * Create the /api/matches Express router.
 */
export function createMatchRouter({
  matchRepository,
  predictionRepository,
  chatRepository,
  chatModerationService,
  chatRateLimiter,
  matchQaService,
  askRateLimiter,
  eventPublisher,
  simulatorService,
  authMiddleware,
}: MatchRouterDependencies): Router {
  const router = Router();
  const matchController = createMatchController({
    matchRepository,
    simulatorService,
    matchQaService,
    askRateLimiter,
  });
  const predictionController = createPredictionController({
    predictionRepository,
  });
  const chatController = createChatController({
    chatRepository,
    matchRepository,
    moderationService: chatModerationService,
    eventPublisher,
    rateLimiter: chatRateLimiter,
  });

  router.get('/', matchController.listMatches);
  router.get('/:id', matchController.getMatchById);
  router.get('/:id/balls', matchController.getMatchBalls);
  router.post(
    '/:id/simulate',
    authMiddleware.requireAuth,
    authMiddleware.requireAdmin,
    matchController.simulateMatchBall,
  );
  router.post('/:id/ask', matchController.askMatchQuestion);

  router.post(
    '/:id/predictions',
    authMiddleware.requireAuth,
    authMiddleware.requireFan,
    predictionController.submitPrediction,
  );
  router.get(
    '/:id/predictions/me',
    authMiddleware.requireAuth,
    predictionController.getMyPredictions,
  );
  router.get('/:id/leaderboard', predictionController.getLeaderboard);

  router.post(
    '/:id/chat',
    authMiddleware.requireAuth,
    authMiddleware.requireFan,
    chatController.postMessage,
  );
  router.get('/:id/chat', chatController.getMessages);

  return router;
}
