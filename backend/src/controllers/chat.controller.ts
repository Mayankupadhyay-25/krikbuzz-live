import type { NextFunction, Request, Response } from 'express';
import type { ChatRepository } from '../repositories/chat.repository.js';
import type { MatchRepository } from '../repositories/match.repository.js';
import type { ChatModerationService } from '../services/chatModeration.service.js';
import type { BallEventPublisher } from '../simulator/events.js';
import {
  CHAT_DEFAULT_HISTORY_LIMIT,
  CHAT_MAX_HISTORY_LIMIT,
  createChatMessageSchema,
} from '../utils/chat.validation.js';
import { AppError } from '../utils/errors.js';
import type { SlidingWindowRateLimiter } from '../utils/slidingWindowLimiter.js';

function getMatchIdParam(req: Request): string {
  const id = req.params.id;
  if (typeof id !== 'string' || id.trim().length === 0) {
    throw AppError.badRequest('Match ID is required');
  }
  return id.trim();
}

function parseLimitQueryParam(rawLimit: unknown): number {
  if (rawLimit === undefined) {
    return CHAT_DEFAULT_HISTORY_LIMIT;
  }
  if (typeof rawLimit !== 'string' || !/^\d+$/.test(rawLimit)) {
    throw AppError.badRequest(
      `Query parameter "limit" must be an integer between 1 and ${CHAT_MAX_HISTORY_LIMIT}`,
    );
  }
  const parsed = Number(rawLimit);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > CHAT_MAX_HISTORY_LIMIT) {
    throw AppError.badRequest(
      `Query parameter "limit" must be an integer between 1 and ${CHAT_MAX_HISTORY_LIMIT}`,
    );
  }
  return parsed;
}

export interface ChatControllerDependencies {
  chatRepository: ChatRepository;
  matchRepository: MatchRepository;
  moderationService: ChatModerationService;
  eventPublisher: BallEventPublisher;
  rateLimiter: SlidingWindowRateLimiter;
}

export function createChatController({
  chatRepository,
  matchRepository,
  moderationService,
  eventPublisher,
  rateLimiter,
}: ChatControllerDependencies) {
  return {
    async postMessage(
      req: Request,
      res: Response,
      next: NextFunction,
    ): Promise<void> {
      let reservation: ReturnType<SlidingWindowRateLimiter['reserve']> | null = null;
      let releaseOnFailure = true;

      try {
        if (!req.user) {
          throw AppError.unauthorized('Authentication required');
        }
        if (req.user.role !== 'fan') {
          throw AppError.forbidden('Only fan accounts can post chat messages');
        }

        const matchId = getMatchIdParam(req);
        const parsed = createChatMessageSchema.safeParse(req.body);
        if (!parsed.success) {
          const message =
            parsed.error.issues[0]?.message ?? 'Invalid chat message payload';
          throw AppError.badRequest(message);
        }

        // Reserve rate-limit slot synchronously before any async call to prevent concurrent bypass.
        reservation = rateLimiter.reserve(req.user.id);
        if (!reservation.allowed) {
          res.setHeader('Retry-After', String(reservation.retryAfterSeconds));
          throw AppError.tooManyRequests(
            'Chat rate limit exceeded (max 5 messages per 10 seconds)',
          );
        }

        const exists = await matchRepository.matchExists(matchId);
        if (!exists) {
          throw AppError.notFound(`Match "${matchId}" not found`);
        }

        const moderation = await moderationService.moderateMessage({
          matchId,
          userId: req.user.id,
          text: parsed.data.text,
        });
        if (!moderation.allowed) {
          // Consume rate-limit slot on rejected abusive messages so spammers still hit 429.
          releaseOnFailure = false;
          throw AppError.unprocessableEntity(
            moderation.reason ?? 'Message rejected by moderation',
          );
        }

        const message = await chatRepository.createMessage({
          matchId,
          userId: req.user.id,
          text: parsed.data.text,
        });
        releaseOnFailure = false;

        // Broadcast only after database commit succeeds.
        eventPublisher.publishMatchEvent({
          type: 'chat',
          matchId: message.matchId,
          message,
          timestamp: message.timestamp,
        });

        res.status(201).json({ message });
      } catch (error) {
        if (releaseOnFailure && reservation?.allowed) {
          reservation.release();
        }
        next(error);
      }
    },

    async getMessages(
      req: Request,
      res: Response,
      next: NextFunction,
    ): Promise<void> {
      try {
        const matchId = getMatchIdParam(req);
        const limit = parseLimitQueryParam(req.query.limit);

        const exists = await matchRepository.matchExists(matchId);
        if (!exists) {
          throw AppError.notFound(`Match "${matchId}" not found`);
        }

        const messages = await chatRepository.getRecentMessages(matchId, limit);
        res.status(200).json({ matchId, messages });
      } catch (error) {
        next(error);
      }
    },
  };
}
