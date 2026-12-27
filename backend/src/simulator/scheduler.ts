import { sanitizeDatabaseErrorMessage } from '../config/database.js';
import { env } from '../config/env.js';
import {
  simulatorService,
  type SimulatorService,
} from '../services/simulator.service.js';

export interface SimulatorSchedulerOptions {
  matchId?: string;
  intervalMs?: number;
  service?: SimulatorService;
  onError?: (error: Error) => void;
}

export interface SimulatorScheduler {
  start(): void;
  stop(): Promise<void>;
  isRunning(): boolean;
  isTickActive(): boolean;
}

/**
 * Create a non-overlapping interval scheduler for continuous match simulation.
 */
export function createSimulatorScheduler(
  options: SimulatorSchedulerOptions = {},
): SimulatorScheduler {
  const matchId = options.matchId ?? 'demo';
  const intervalMs = options.intervalMs ?? env.SIMULATOR_INTERVAL_MS;
  const service = options.service ?? simulatorService;
  const onError =
    options.onError ??
    ((error: Error) => {
      console.error(
        `Simulator tick failed: ${sanitizeDatabaseErrorMessage(error.message)}`,
      );
    });

  let timer: ReturnType<typeof setInterval> | null = null;
  let running = false;
  let activeTick: Promise<void> | null = null;

  const runTick = (): Promise<void> => {
    if (!running || activeTick) {
      return activeTick ?? Promise.resolve();
    }

    activeTick = service
      .simulateNextBall(matchId)
      .then(() => undefined)
      .catch((error: unknown) => {
        const normalized =
          error instanceof Error ? error : new Error('Unknown simulator error');
        onError(normalized);
      })
      .finally(() => {
        activeTick = null;
      });

    return activeTick;
  };

  return {
    start(): void {
      if (running) {
        return;
      }

      running = true;
      void runTick();
      timer = setInterval(() => {
        void runTick();
      }, intervalMs);
    },

    async stop(): Promise<void> {
      running = false;
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
      if (activeTick !== null) {
        await activeTick;
      }
    },

    isRunning(): boolean {
      return running;
    },

    isTickActive(): boolean {
      return activeTick !== null;
    },
  };
}
