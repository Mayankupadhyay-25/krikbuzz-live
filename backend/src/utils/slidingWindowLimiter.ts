export interface SlidingWindowOptions {
  windowMs: number;
  maxRequests: number;
  maxTrackedKeys?: number;
  now?: () => number;
}

export type RateLimitReservation =
  | {
      allowed: true;
      release(): void;
    }
  | {
      allowed: false;
      retryAfterSeconds: number;
    };

export interface SlidingWindowRateLimiter {
  reserve(key: string): RateLimitReservation;
  reset(): void;
  size(): number;
}

/**
 * Bounded in-memory per-key sliding-window rate limiter.
 * Note: Enforces limits within a single backend instance; multi-instance deployments
 * require a shared distributed store.
 */
export function createSlidingWindowRateLimiter(
  options: SlidingWindowOptions,
): SlidingWindowRateLimiter {
  const {
    windowMs,
    maxRequests,
    maxTrackedKeys = 10_000,
    now = () => Date.now(),
  } = options;

  const timestampsByKey = new Map<string, number[]>();
  let opsSinceSweep = 0;

  const pruneExpired = (cutoff: number): void => {
    for (const [key, list] of timestampsByKey.entries()) {
      const active = list.filter((ts) => ts > cutoff);
      if (active.length === 0) {
        timestampsByKey.delete(key);
      } else {
        timestampsByKey.set(key, active);
      }
    }
  };

  return {
    reserve(key: string): RateLimitReservation {
      const currentMs = now();
      const cutoff = currentMs - windowMs;

      opsSinceSweep += 1;
      if (opsSinceSweep >= 200 || timestampsByKey.size > maxTrackedKeys) {
        opsSinceSweep = 0;
        pruneExpired(cutoff);
      }

      const existing = timestampsByKey.get(key) ?? [];
      const active = existing.filter((ts) => ts > cutoff);

      if (active.length >= maxRequests) {
        if (active.length > 0) {
          timestampsByKey.set(key, active);
        } else {
          timestampsByKey.delete(key);
        }
        const oldestActive = active[0] ?? currentMs;
        const retryAfterMs = Math.max(1, oldestActive + windowMs - currentMs);
        return {
          allowed: false,
          retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
        };
      }

      // Evict oldest key if map remains at capacity after pruning
      if (!timestampsByKey.has(key) && timestampsByKey.size >= maxTrackedKeys) {
        const oldestKey = timestampsByKey.keys().next().value;
        if (oldestKey !== undefined) {
          timestampsByKey.delete(oldestKey);
        }
      }

      const entryToken = currentMs;
      active.push(entryToken);
      timestampsByKey.set(key, active);

      let released = false;
      return {
        allowed: true,
        release(): void {
          if (released) {
            return;
          }
          released = true;
          const currentList = timestampsByKey.get(key);
          if (!currentList) {
            return;
          }
          const idx = currentList.lastIndexOf(entryToken);
          if (idx !== -1) {
            currentList.splice(idx, 1);
          }
          if (currentList.length === 0) {
            timestampsByKey.delete(key);
          }
        },
      };
    },

    reset(): void {
      timestampsByKey.clear();
      opsSinceSweep = 0;
    },

    size(): number {
      return timestampsByKey.size;
    },
  };
}
