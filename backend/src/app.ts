import cors, { type CorsOptions } from 'cors';
import express, { type Express, type Request, type Response } from 'express';
import helmet from 'helmet';
import { env } from './config/env.js';
import { createAuthMiddleware } from './middleware/auth.middleware.js';
import { errorHandler } from './middleware/error.middleware.js';
import {
  postgresChatRepository,
  type ChatRepository,
} from './repositories/chat.repository.js';
import {
  postgresMatchRepository,
  type MatchRepository,
} from './repositories/match.repository.js';
import {
  postgresPredictionRepository,
  type PredictionRepository,
} from './repositories/prediction.repository.js';
import {
  postgresUserRepository,
  type UserRepository,
} from './repositories/user.repository.js';
import { createAuthRouter } from './routes/auth.routes.js';
import healthRouter from './routes/health.routes.js';
import { createMatchRouter } from './routes/match.routes.js';
import { createAuthService } from './services/auth.service.js';
import {
  createGeminiChatModerationService,
  type ChatModerationService,
} from './services/chatModeration.service.js';
import {
  createGeminiMatchQaService,
  type MatchQaService,
} from './services/matchQa.service.js';
import {
  simulatorService as defaultSimulatorService,
  type SimulatorService,
} from './services/simulator.service.js';
import {
  ballEventPublisher,
  type BallEventPublisher,
} from './simulator/events.js';
import {
  createSlidingWindowRateLimiter,
  type SlidingWindowRateLimiter,
} from './utils/slidingWindowLimiter.js';

const allowedOrigin = new URL(env.FRONTEND_URL).origin;

const corsOptions: CorsOptions = {
  origin(origin, callback) {
    if (!origin || origin === allowedOrigin) {
      callback(null, true);
      return;
    }

    callback(null, false);
  },
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Authorization', 'Content-Type'],
  credentials: true,
  optionsSuccessStatus: 204,
};

export interface CreateAppOptions {
  userRepository?: UserRepository;
  matchRepository?: MatchRepository;
  predictionRepository?: PredictionRepository;
  chatRepository?: ChatRepository;
  chatModerationService?: ChatModerationService;
  chatRateLimiter?: SlidingWindowRateLimiter;
  matchQaService?: MatchQaService;
  askRateLimiter?: SlidingWindowRateLimiter;
  eventPublisher?: BallEventPublisher;
  simulatorService?: SimulatorService;
}

/**
 * Create a configured Express application instance.
 * Accepting optional dependencies allows tests to inject mock repositories with isolated rate limiters.
 */
export function createApp(options: CreateAppOptions = {}): Express {
  const userRepository = options.userRepository ?? postgresUserRepository;
  const matchRepository = options.matchRepository ?? postgresMatchRepository;
  const predictionRepository =
    options.predictionRepository ?? postgresPredictionRepository;
  const chatRepository = options.chatRepository ?? postgresChatRepository;
  const chatModerationService =
    options.chatModerationService ?? createGeminiChatModerationService();
  const chatRateLimiter =
    options.chatRateLimiter ??
    createSlidingWindowRateLimiter({
      windowMs: 10_000,
      maxRequests: 5,
    });
  const matchQaService =
    options.matchQaService ?? createGeminiMatchQaService();
  const askRateLimiter =
    options.askRateLimiter ??
    createSlidingWindowRateLimiter({
      windowMs: 60_000,
      maxRequests: 10,
    });
  const eventPublisher = options.eventPublisher ?? ballEventPublisher;
  const simulatorService = options.simulatorService ?? defaultSimulatorService;
  const authService = createAuthService(userRepository);
  const authMiddleware = createAuthMiddleware(userRepository);

  const app = express();

  // Do not blindly trust X-Forwarded-For / proxy headers unless deployed behind a configured proxy.
  app.set('trust proxy', false);

  app.use(helmet());
  app.use(cors(corsOptions));
  app.use(express.json({ limit: '100kb' }));

  app.get('/', (_req: Request, res: Response) => {
    res.status(200).json({
      message: 'Krikbuzz Live backend initialized',
    });
  });

  app.use('/api/health', healthRouter);
  app.use('/api/auth', createAuthRouter({ authService, authMiddleware }));
  app.use(
    '/api/matches',
    createMatchRouter({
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
    }),
  );

  app.use(errorHandler);

  return app;
}

const app = createApp();

export default app;
