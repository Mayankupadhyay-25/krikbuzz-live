import type {
  BowlerStats,
  PlayerProfile,
  ScoreSnapshot,
} from './types.js';

/**
 * Format legal balls into standard cricket overs notation (e.g., 14 legal balls -> "2.2").
 */
export function formatOversNotation(legalBalls: number): string {
  if (!Number.isInteger(legalBalls) || legalBalls < 0) {
    throw new Error(`Invalid legalBalls count: ${legalBalls}`);
  }

  const completedOvers = Math.floor(legalBalls / 6);
  const ballsInOver = legalBalls % 6;
  return `${completedOvers}.${ballsInOver}`;
}

/**
 * Compute current run rate as (totalRuns * 6) / legalBalls, rounded to 2 decimal places.
 */
export function calculateCurrentRunRate(totalRuns: number, legalBalls: number): number {
  if (totalRuns < 0 || legalBalls < 0) {
    throw new Error('Runs and legal balls must be non-negative');
  }

  if (legalBalls === 0) {
    return 0;
  }

  return Math.round(((totalRuns * 6) / legalBalls) * 100) / 100;
}

/**
 * Build an immutable score snapshot from runs, wickets, and legal deliveries.
 */
export function createScoreSnapshot(
  totalRuns: number,
  wickets: number,
  legalBalls: number,
): ScoreSnapshot {
  return {
    totalRuns,
    wickets,
    legalBalls,
    oversNotation: formatOversNotation(legalBalls),
    currentRunRate: calculateCurrentRunRate(totalRuns, legalBalls),
  };
}

/**
 * Maximum overs a single bowler may bowl in an innings (4 overs in standard 20-over T20).
 */
export function getBowlerMaxOvers(maxOvers: number): number {
  return Math.max(1, Math.floor(maxOvers / 5));
}

/**
 * Select the next bowler for a new over, respecting consecutive-over and T20 over-quota limits.
 */
export function selectNextBowler(
  bowlingSquad: readonly PlayerProfile[],
  bowlers: Readonly<Record<string, BowlerStats>>,
  previousOverBowlerId: string | null,
  maxOvers: number,
): PlayerProfile {
  if (bowlingSquad.length === 0) {
    throw new Error('Bowling squad cannot be empty');
  }

  const maxLegalBallsPerBowler = getBowlerMaxOvers(maxOvers) * 6;

  const isBowlingCandidate = (player: PlayerProfile): boolean =>
    player.roleHint === 'bowler' || player.roleHint === 'all_rounder';

  const getBowlerLegalBalls = (playerId: string): number =>
    bowlers[playerId]?.legalDeliveries ?? 0;

  const sortCandidates = (candidates: readonly PlayerProfile[]): PlayerProfile[] =>
    [...candidates].sort((a, b) => {
      const ballsDiff = getBowlerLegalBalls(a.id) - getBowlerLegalBalls(b.id);
      if (ballsDiff !== 0) {
        return ballsDiff;
      }
      const specialistDiff =
        Number(b.roleHint === 'bowler') - Number(a.roleHint === 'bowler');
      if (specialistDiff !== 0) {
        return specialistDiff;
      }
      return b.battingOrder - a.battingOrder;
    });

  const filterPool = (
    pool: readonly PlayerProfile[],
    enforcePrevious: boolean,
    enforceLimit: boolean,
  ): PlayerProfile[] =>
    pool.filter((player) => {
      if (enforcePrevious && previousOverBowlerId && player.id === previousOverBowlerId) {
        return false;
      }
      if (enforceLimit && getBowlerLegalBalls(player.id) >= maxLegalBallsPerBowler) {
        return false;
      }
      return true;
    });

  const specialistPool = bowlingSquad.filter(isBowlingCandidate);
  const pools: Array<[readonly PlayerProfile[], boolean, boolean]> = [
    [specialistPool, true, true],
    [bowlingSquad, true, true],
    [specialistPool, true, false],
    [bowlingSquad, true, false],
    [bowlingSquad, false, false],
  ];

  for (const [pool, enforcePrevious, enforceLimit] of pools) {
    const eligible = filterPool(pool, enforcePrevious, enforceLimit);
    const chosen = sortCandidates(eligible)[0];
    if (chosen) {
      return chosen;
    }
  }

  throw new Error('Unable to select a bowler from bowling squad');
}
