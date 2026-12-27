import { z } from 'zod';
import {
  buildCommentaryContextFromBallEvent,
  postgresCommentaryRepository,
  type CommentaryRepository,
  type CommentaryTaskContext,
} from '../repositories/commentary.repository.js';
import {
  ballEventPublisher,
  type BallEventPublisher,
  type SerializedBallEvent,
} from '../simulator/events.js';
import {
  geminiService as defaultGeminiService,
  type GeminiService,
} from './gemini.service.js';

const DEFAULT_MAX_QUEUE_SIZE = 50;
const DEFAULT_CONCURRENCY = 2;
const DEFAULT_STARTUP_RECOVERY_LIMIT = 20;
const DEFAULT_COMMENTARY_TIMEOUT_MS = 8_000;

const commentaryOutputSchema = z.object({
  commentary: z
    .string()
    .trim()
    .min(1)
    .max(240)
    .transform((value) => value.replace(/\s+/g, ' ').trim()),
});

const COMMENTARY_RESPONSE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    commentary: { type: 'string' },
  },
  required: ['commentary'],
  additionalProperties: false,
};

const COMMENTARY_SYSTEM_INSTRUCTION = `You are a live cricket commentator for Krikbuzz Live.
Write ONE concise, energetic, single-line commentary sentence (maximum 160 characters) describing the delivery in <delivery_facts>.

Strict rules:
- Use ONLY facts provided in <delivery_facts> (player names, runs, extras, dismissal, over/ball, score, target, result).
- Never invent shot types, fielding positions, weather, crowd details, or unstated events.
- Return ONLY JSON matching {"commentary": "..."} with no line breaks.`;

export interface CommentaryServiceOptions {
  repository?: CommentaryRepository;
  geminiService?: GeminiService;
  eventPublisher?: BallEventPublisher;
  maxQueueSize?: number;
  concurrency?: number;
  startupRecoveryLimit?: number;
  timeoutMs?: number;
  recoverOnStart?: boolean;
  onError?: (error: Error) => void;
}

export interface CommentaryQueueStats {
  running: boolean;
  queuedCount: number;
  activeCount: number;
  maxQueueSize: number;
}

export interface CommentaryService {
  start(): void;
  stop(): Promise<void>;
  enqueueBall(event: SerializedBallEvent): void;
  waitForIdle(): Promise<void>;
  getStats(): CommentaryQueueStats;
}

/**
 * Produce a clearly labeled deterministic commentary line when Gemini is unavailable.
 * Never claims or mimics AI generation.
 */
export function buildDeterministicFallbackCommentary(
  task: CommentaryTaskContext,
): string {
  const deliveryLabel = `${task.overNumber - 1}.${task.deliveryNumber}`;
  let outcomeText: string;

  if (task.isWicket) {
    const dismissal = task.dismissalType
      ? task.dismissalType.replace('_', ' ')
      : 'wicket';
    outcomeText = `WICKET (${dismissal})! ${task.dismissedPlayerName ?? task.batsmanName} departs`;
  } else if (task.extraType === 'wide') {
    outcomeText = `Wide ball, +${task.totalRuns} extra${task.totalRuns === 1 ? '' : 's'}`;
  } else if (task.extraType === 'no_ball') {
    outcomeText = `No-ball, ${task.totalRuns} total run${task.totalRuns === 1 ? '' : 's'}`;
  } else if (task.batRuns === 6) {
    outcomeText = 'SIX runs!';
  } else if (task.batRuns === 4) {
    outcomeText = 'FOUR runs!';
  } else if (task.totalRuns === 0) {
    outcomeText = 'Dot ball';
  } else {
    outcomeText = `${task.totalRuns} run${task.totalRuns === 1 ? '' : 's'}`;
  }

  const scoreText = `${task.battingTeam} ${task.score.totalRuns}/${task.score.wickets} (${task.score.oversNotation} ov)`;
  const suffix =
    task.matchCompleted && task.resultSummary ? ` — ${task.resultSummary}` : '';

  return `[Auto-summary - AI unavailable] Over ${deliveryLabel}: ${task.bowlerName} to ${task.batsmanName}, ${outcomeText}. ${scoreText}${suffix}.`;
}

/**
 * Create an asynchronous bounded-queue commentary service for committed deliveries.
 */
export function createCommentaryService(
  options: CommentaryServiceOptions = {},
): CommentaryService {
  const repository = options.repository ?? postgresCommentaryRepository;
  const gemini = options.geminiService ?? defaultGeminiService;
  const eventPublisher = options.eventPublisher ?? ballEventPublisher;
  const maxQueueSize = Math.max(1, options.maxQueueSize ?? DEFAULT_MAX_QUEUE_SIZE);
  const concurrency = Math.max(1, options.concurrency ?? DEFAULT_CONCURRENCY);
  const startupRecoveryLimit = Math.max(
    1,
    options.startupRecoveryLimit ?? DEFAULT_STARTUP_RECOVERY_LIMIT,
  );
  const timeoutMs = options.timeoutMs ?? DEFAULT_COMMENTARY_TIMEOUT_MS;
  const recoverOnStart = options.recoverOnStart ?? true;
  const onError =
    options.onError ??
    ((error: Error) => {
      console.error(`Commentary worker error: ${error.message}`);
    });

  let running = false;
  let unsubscribeBall: (() => void) | null = null;
  let recoveryPromise: Promise<void> | null = null;
  const queue: CommentaryTaskContext[] = [];
  const queuedBallIds = new Set<string>();
  const activeBallIds = new Set<string>();
  const activePromises = new Set<Promise<void>>();
  const idleWaiters: Array<() => void> = [];

  const notifyIdleIfDone = (): void => {
    if (
      queue.length === 0 &&
      activePromises.size === 0 &&
      recoveryPromise === null &&
      idleWaiters.length > 0
    ) {
      const waiters = idleWaiters.splice(0, idleWaiters.length);
      for (const resolve of waiters) {
        resolve();
      }
    }
  };

  const persistAndBroadcastFallback = async (
    task: CommentaryTaskContext,
  ): Promise<void> => {
    const fallbackText = buildDeterministicFallbackCommentary(task);
    try {
      const saved = await repository.saveCommentaryResult({
        ballId: task.ballId,
        commentary: fallbackText,
        status: 'failed',
      });
      if (saved) {
        eventPublisher.publishMatchEvent({
          type: 'commentary_update',
          matchId: task.matchId,
          seq: task.seq,
          ballId: task.ballId,
          commentary: fallbackText,
          commentaryStatus: 'failed',
          isFallback: true,
          timestamp: new Date().toISOString(),
        });
      }
    } catch (error) {
      onError(error instanceof Error ? error : new Error('Fallback save failed'));
    }
  };

  const generateGroundedCommentary = async (
    task: CommentaryTaskContext,
  ): Promise<{ commentary: string; status: 'completed' | 'failed'; isFallback: boolean }> => {
    const facts = {
      matchId: task.matchId,
      cycle: task.cycleNumber,
      innings: task.inningsNumber,
      battingTeam: task.battingTeam,
      bowlingTeam: task.bowlingTeam,
      overNumber: task.overNumber,
      deliveryNumber: task.deliveryNumber,
      batsman: task.batsmanName,
      bowler: task.bowlerName,
      batRuns: task.batRuns,
      extraRuns: task.extraRuns,
      extraType: task.extraType,
      totalRuns: task.totalRuns,
      isWicket: task.isWicket,
      dismissedPlayer: task.dismissedPlayerName,
      dismissalType: task.dismissalType,
      isFreeHitBall: task.isFreeHitBall,
      overCompleted: task.overCompleted,
      inningsCompleted: task.inningsCompleted,
      matchCompleted: task.matchCompleted,
      resultSummary: task.resultSummary,
      score: {
        runs: task.score.totalRuns,
        wickets: task.score.wickets,
        overs: task.score.oversNotation,
        runRate: task.score.currentRunRate,
        targetRuns: task.targetRuns,
      },
    };

    try {
      const result = await gemini.generateStructuredJson({
        systemInstruction: COMMENTARY_SYSTEM_INSTRUCTION,
        userPrompt: `<delivery_facts>\n${JSON.stringify(facts)}\n</delivery_facts>`,
        schema: commentaryOutputSchema,
        responseJsonSchema: COMMENTARY_RESPONSE_JSON_SCHEMA,
        temperature: 0.3,
        maxOutputTokens: 160,
        timeoutMs,
      });

      return {
        commentary: result.data.commentary,
        status: 'completed',
        isFallback: false,
      };
    } catch {
      return {
        commentary: buildDeterministicFallbackCommentary(task),
        status: 'failed',
        isFallback: true,
      };
    }
  };

  const processTask = async (task: CommentaryTaskContext): Promise<void> => {
    try {
      const claimed = await repository.claimBallForProcessing(task.ballId);
      if (!claimed) {
        return;
      }

      const outcome = await generateGroundedCommentary(task);

      const saved = await repository.saveCommentaryResult({
        ballId: task.ballId,
        commentary: outcome.commentary,
        status: outcome.status,
      });

      if (saved) {
        eventPublisher.publishMatchEvent({
          type: 'commentary_update',
          matchId: task.matchId,
          seq: task.seq,
          ballId: task.ballId,
          commentary: outcome.commentary,
          commentaryStatus: outcome.status,
          isFallback: outcome.isFallback,
          timestamp: new Date().toISOString(),
        });
      }
    } catch (error) {
      onError(error instanceof Error ? error : new Error('Commentary task error'));
    }
  };

  const pumpQueue = (): void => {
    while (running && activePromises.size < concurrency && queue.length > 0) {
      const task = queue.shift()!;
      queuedBallIds.delete(task.ballId);
      activeBallIds.add(task.ballId);

      const promise = processTask(task).finally(() => {
        activeBallIds.delete(task.ballId);
        activePromises.delete(promise);
        if (running) {
          pumpQueue();
        }
        notifyIdleIfDone();
      });

      activePromises.add(promise);
    }
    notifyIdleIfDone();
  };

  const enqueueTask = (task: CommentaryTaskContext): void => {
    if (!running) {
      return;
    }

    if (queuedBallIds.has(task.ballId) || activeBallIds.has(task.ballId)) {
      return;
    }

    if (queue.length >= maxQueueSize) {
      // Bound queue memory strictly and apply deterministic fallback when capacity is full.
      const overflowPromise = persistAndBroadcastFallback(task).finally(() => {
        activePromises.delete(overflowPromise);
        notifyIdleIfDone();
      });
      activePromises.add(overflowPromise);
      return;
    }

    queuedBallIds.add(task.ballId);
    queue.push(task);
    pumpQueue();
  };

  const runStartupRecovery = async (): Promise<void> => {
    try {
      const pendingTasks = await repository.recoverPendingTasks(startupRecoveryLimit);
      if (!running) {
        return;
      }
      for (const task of pendingTasks) {
        enqueueTask(task);
      }
    } catch (error) {
      onError(
        error instanceof Error
          ? error
          : new Error('Pending commentary recovery failed'),
      );
    } finally {
      recoveryPromise = null;
      notifyIdleIfDone();
    }
  };

  return {
    start(): void {
      if (running) {
        return;
      }
      running = true;
      unsubscribeBall = eventPublisher.subscribe((event) => {
        enqueueTask(buildCommentaryContextFromBallEvent(event));
      });

      if (recoverOnStart) {
        recoveryPromise = runStartupRecovery();
      }
    },

    async stop(): Promise<void> {
      running = false;
      if (unsubscribeBall) {
        unsubscribeBall();
        unsubscribeBall = null;
      }

      // Unprocessed queued items remain 'pending' in PostgreSQL for restart recovery.
      queue.length = 0;
      queuedBallIds.clear();

      if (recoveryPromise) {
        await Promise.allSettled([recoveryPromise]);
      }
      if (activePromises.size > 0) {
        await Promise.allSettled(Array.from(activePromises));
      }
      notifyIdleIfDone();
    },

    enqueueBall(event: SerializedBallEvent): void {
      enqueueTask(buildCommentaryContextFromBallEvent(event));
    },

    async waitForIdle(): Promise<void> {
      if (
        queue.length === 0 &&
        activePromises.size === 0 &&
        recoveryPromise === null
      ) {
        return;
      }
      await new Promise<void>((resolve) => {
        idleWaiters.push(resolve);
      });
    },

    getStats(): CommentaryQueueStats {
      return {
        running,
        queuedCount: queue.length,
        activeCount: activePromises.size,
        maxQueueSize,
      };
    },
  };
}
