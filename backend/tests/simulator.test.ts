import { describe, expect, it } from 'vitest';
import {
  calculateCurrentRunRate,
  createInitialMatchState,
  formatOversNotation,
  generateDeliveryOutcome,
  getBowlerMaxOvers,
  normalizeDeliveryOutcome,
  simulateNextDelivery,
  type MatchSquads,
  type MatchState,
  type PlayerProfile,
  type PlayerRoleHint,
  type RandomSource,
} from '../src/simulator/index.js';

function createSquad(teamName: string): PlayerProfile[] {
  const roles: PlayerRoleHint[] = [
    'batsman',
    'batsman',
    'batsman',
    'wicket_keeper',
    'batsman',
    'all_rounder',
    'all_rounder',
    'bowler',
    'bowler',
    'bowler',
    'bowler',
  ];

  return roles.map((roleHint, index) => ({
    id: `${teamName.toLowerCase()}-${index + 1}`,
    teamName,
    playerName: `${teamName} Player ${index + 1}`,
    battingOrder: index + 1,
    roleHint,
  }));
}

function createDemoSquads(): MatchSquads {
  return {
    teamA: createSquad('India'),
    teamB: createSquad('Australia'),
  };
}

function createSeededRandom(seed = 42): RandomSource {
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function playBalls(
  initial: MatchState,
  squads: MatchSquads,
  specs: Array<Parameters<typeof simulateNextDelivery>[2]>,
) {
  let current = initial;
  let lastEvent;
  for (const spec of specs) {
    const step = simulateNextDelivery(current, squads, spec);
    current = step.nextState;
    lastEvent = step.event;
  }
  return { state: current, lastEvent };
}

describe('cricket score calculations', () => {
  it('formats overs notation accurately', () => {
    expect(formatOversNotation(0)).toBe('0.0');
    expect(formatOversNotation(6)).toBe('1.0');
    expect(formatOversNotation(14)).toBe('2.2');
    expect(formatOversNotation(120)).toBe('20.0');
    expect(() => formatOversNotation(-1)).toThrow();
  });

  it('calculates current run rate as total runs * 6 / legal balls', () => {
    expect(calculateCurrentRunRate(0, 0)).toBe(0);
    expect(calculateCurrentRunRate(36, 24)).toBe(9);
    expect(calculateCurrentRunRate(45, 14)).toBe(19.29);
  });
});

describe('cricket scoring, extras, overs, and strike rotation', () => {
  it('tracks scoring deliveries, batsman stats, and odd-run strike rotation', () => {
    const squads = createDemoSquads();
    let state = createInitialMatchState({
      matchId: 'demo',
      teamA: 'India',
      teamB: 'Australia',
      teamASquad: squads.teamA,
      teamBSquad: squads.teamB,
    });

    const opener1 = squads.teamA[0]!.id;
    const opener2 = squads.teamA[1]!.id;

    ({ state } = playBalls(state, squads, [
      { kind: 'four' },
      { kind: 'single' },
      { kind: 'six' },
    ]));

    const innings = state.innings[0];
    expect(innings.totalRuns).toBe(11);
    expect(innings.legalBalls).toBe(3);
    expect(innings.strikerId).toBe(opener2);
    expect(innings.nonStrikerId).toBe(opener1);
    expect(innings.batsmen[opener1]).toMatchObject({
      runs: 5,
      ballsFaced: 2,
      fours: 1,
      sixes: 0,
    });
    expect(innings.batsmen[opener2]).toMatchObject({
      runs: 6,
      ballsFaced: 1,
      fours: 0,
      sixes: 1,
    });
  });

  it('does not count wides or no-balls as legal deliveries and rotates strike on no-ball runs', () => {
    const squads = createDemoSquads();
    let state = createInitialMatchState({
      matchId: 'demo',
      teamA: 'India',
      teamB: 'Australia',
      teamASquad: squads.teamA,
      teamBSquad: squads.teamB,
    });

    const opener1 = squads.teamA[0]!.id;
    const opener2 = squads.teamA[1]!.id;
    const openingBowler = state.innings[0].currentOver.bowlerId;

    // Wide does not rotate strike or increment legalBalls or batsman ballsFaced
    ({ state } = playBalls(state, squads, [{ kind: 'wide' }]));
    expect(state.innings[0].totalRuns).toBe(1);
    expect(state.innings[0].legalBalls).toBe(0);
    expect(state.innings[0].strikerId).toBe(opener1);
    expect(state.innings[0].batsmen[opener1]?.ballsFaced).toBe(0);
    expect(state.innings[0].bowlers[openingBowler]?.wides).toBe(1);

    // No-ball with 1 bat run gives 2 total runs, keeps legalBalls at 0, sets free hit, and rotates strike
    ({ state } = playBalls(state, squads, [{ kind: 'no_ball', runsOnExtra: 1 }]));
    expect(state.innings[0].totalRuns).toBe(3);
    expect(state.innings[0].legalBalls).toBe(0);
    expect(state.innings[0].isFreeHit).toBe(true);
    expect(state.innings[0].strikerId).toBe(opener2);
    expect(state.innings[0].batsmen[opener1]).toMatchObject({
      runs: 1,
      ballsFaced: 1,
    });
    expect(state.innings[0].bowlers[openingBowler]).toMatchObject({
      noBalls: 1,
      runsConceded: 3,
      legalDeliveries: 0,
    });
  });

  it('completes an over after 6 legal deliveries, rotates strike and bowler, and enforces T20 bowler limits', () => {
    const squads = createDemoSquads();
    let state = createInitialMatchState({
      matchId: 'demo',
      teamA: 'India',
      teamB: 'Australia',
      teamASquad: squads.teamA,
      teamBSquad: squads.teamB,
      maxOvers: 20,
    });

    const opener1 = squads.teamA[0]!.id;
    const opener2 = squads.teamA[1]!.id;
    const firstBowler = state.innings[0].currentOver.bowlerId;

    // 5 dots + 1 single on ball 6: odd run swaps strike, then over completion swaps back to opener1
    const result = playBalls(state, squads, [
      { kind: 'dot' },
      { kind: 'dot' },
      { kind: 'dot' },
      { kind: 'dot' },
      { kind: 'dot' },
      { kind: 'single' },
    ]);
    state = result.state;

    expect(result.lastEvent?.overCompleted).toBe(true);
    expect(state.innings[0].legalBalls).toBe(6);
    expect(state.innings[0].currentOver.overNumber).toBe(2);
    expect(state.innings[0].currentOver.status).toBe('pending');
    expect(state.innings[0].currentOver.bowlerId).not.toBe(firstBowler);
    expect(state.innings[0].strikerId).toBe(opener1);
    expect(state.innings[0].nonStrikerId).toBe(opener2);
    expect(state.innings[0].bowlers[firstBowler]?.oversCompleted).toBe(1);

    // Complete remaining 19 overs of dots and verify T20 max overs per bowler (4 overs = 24 legal balls)
    let previousBowler = firstBowler;
    for (let i = 0; i < 19 * 6; i++) {
      const step = simulateNextDelivery(state, squads, { kind: 'dot' });
      state = step.nextState;
      if (step.event.overCompleted && !step.event.inningsCompleted) {
        const nextBowler = state.innings[0].currentOver.bowlerId;
        expect(nextBowler).not.toBe(previousBowler);
        previousBowler = step.event.bowlerId;
      }
    }

    expect(state.currentInningsNumber).toBe(2);
    const maxBallsPerBowler = getBowlerMaxOvers(20) * 6;
    for (const bowler of Object.values(state.innings[0].bowlers)) {
      expect(bowler.legalDeliveries).toBeLessThanOrEqual(maxBallsPerBowler);
    }
  });
});

describe('wickets, free hits, and batting order replacement', () => {
  it('replaces dismissed batsmen in batting order without reusing dismissed players and excludes run-outs from bowler wickets', () => {
    const squads = createDemoSquads();
    let state = createInitialMatchState({
      matchId: 'demo',
      teamA: 'India',
      teamB: 'Australia',
      teamASquad: squads.teamA,
      teamBSquad: squads.teamB,
    });

    const opener1 = squads.teamA[0]!.id;
    const thirdBatsman = squads.teamA[2]!.id;
    const fourthBatsman = squads.teamA[3]!.id;
    const bowlerId = state.innings[0].currentOver.bowlerId;

    ({ state } = playBalls(state, squads, [
      { kind: 'wicket', dismissalType: 'bowled' },
    ]));
    expect(state.innings[0].wickets).toBe(1);
    expect(state.innings[0].strikerId).toBe(thirdBatsman);
    expect(state.innings[0].batsmen[opener1]?.isOut).toBe(true);
    expect(state.innings[0].bowlers[bowlerId]?.wickets).toBe(1);

    ({ state } = playBalls(state, squads, [
      { kind: 'wicket', dismissalType: 'run_out' },
    ]));
    expect(state.innings[0].wickets).toBe(2);
    expect(state.innings[0].strikerId).toBe(fourthBatsman);
    expect(state.innings[0].dismissedPlayerIds).toEqual([opener1, thirdBatsman]);
    // Run-out must NOT be credited to the bowler
    expect(state.innings[0].bowlers[bowlerId]?.wickets).toBe(1);
  });

  it('prevents bowler dismissals on free hits, preserves free hit across wides, and allows run-outs', () => {
    const squads = createDemoSquads();
    let state = createInitialMatchState({
      matchId: 'demo',
      teamA: 'India',
      teamB: 'Australia',
      teamASquad: squads.teamA,
      teamBSquad: squads.teamB,
    });

    // No-ball triggers free hit
    ({ state } = playBalls(state, squads, [{ kind: 'no_ball' }]));
    expect(state.innings[0].isFreeHit).toBe(true);

    // Wide on a free hit does not consume free hit and cannot dismiss batsman
    ({ state } = playBalls(state, squads, [{ kind: 'wide' }]));
    expect(state.innings[0].isFreeHit).toBe(true);
    expect(state.innings[0].wickets).toBe(0);

    // Caught/bowled on a free hit simplifies to a legal dot ball and consumes free hit
    ({ state } = playBalls(state, squads, [
      { kind: 'wicket', dismissalType: 'caught' },
    ]));
    expect(state.innings[0].wickets).toBe(0);
    expect(state.innings[0].legalBalls).toBe(1);
    expect(state.innings[0].isFreeHit).toBe(false);

    // Another no-ball followed by run_out on the free hit IS a valid wicket (not credited to bowler)
    ({ state } = playBalls(state, squads, [
      { kind: 'no_ball' },
      { kind: 'wicket', dismissalType: 'run_out' },
    ]));
    expect(state.innings[0].wickets).toBe(1);
    expect(state.innings[0].isFreeHit).toBe(false);
    expect(
      state.innings[0].bowlers[state.innings[0].currentOver.bowlerId]?.wickets,
    ).toBe(0);

    const normalizedWide = normalizeDeliveryOutcome({ kind: 'wide' }, true);
    expect(normalizedWide.isWicket).toBe(false);
    expect(normalizedWide.isLegalDelivery).toBe(false);
    expect(normalizedWide.nextBallIsFreeHit).toBe(true);
  });
});

describe('innings completion, chase, defense, and ties', () => {
  it('ends first innings mid-over on 10th wicket and sets target = first innings runs + 1', () => {
    const squads = createDemoSquads();
    let state = createInitialMatchState({
      matchId: 'demo',
      teamA: 'India',
      teamB: 'Australia',
      teamASquad: squads.teamA,
      teamBSquad: squads.teamB,
      maxOvers: 20,
    });

    // Score 6 runs then lose 10 wickets (10th wicket falls mid-over in over 2)
    ({ state } = playBalls(state, squads, [
      { kind: 'six' },
      ...Array.from({ length: 10 }, () => ({
        kind: 'wicket' as const,
        dismissalType: 'bowled' as const,
      })),
    ]));

    expect(state.innings[0].status).toBe('completed');
    expect(state.innings[0].wickets).toBe(10);
    expect(state.innings[0].legalBalls).toBe(11);
    expect(state.innings[0].currentOver.status).toBe('completed');
    expect(state.currentInningsNumber).toBe(2);
    expect(state.innings[1]?.targetRuns).toBe(7);
    expect(state.innings[1]?.battingTeam).toBe('Australia');
  });

  it('ends chase immediately mid-over when target is reached', () => {
    const squads = createDemoSquads();
    let state = createInitialMatchState({
      matchId: 'demo',
      teamA: 'India',
      teamB: 'Australia',
      teamASquad: squads.teamA,
      teamBSquad: squads.teamB,
      maxOvers: 2,
    });

    // Innings 1: 12 balls -> 10 runs (target 11)
    ({ state } = playBalls(state, squads, [
      { kind: 'four' },
      { kind: 'six' },
      ...Array.from({ length: 10 }, () => ({ kind: 'dot' as const })),
    ]));

    expect(state.currentInningsNumber).toBe(2);
    expect(state.innings[1]?.targetRuns).toBe(11);

    // Innings 2: two sixes on balls 1 and 2 -> 12 runs -> chase complete mid-over!
    const chase = playBalls(state, squads, [{ kind: 'six' }, { kind: 'six' }]);
    state = chase.state;

    expect(chase.lastEvent?.inningsCompleted).toBe(true);
    expect(chase.lastEvent?.matchCompleted).toBe(true);
    expect(state.status).toBe('completed');
    expect(state.innings[1]?.legalBalls).toBe(2);
    expect(state.innings[1]?.currentOver.status).toBe('completed');
    expect(state.result).toEqual({
      winnerTeam: 'Australia',
      isTie: false,
      marginText: '10 wickets',
      summary: 'Australia won by 10 wickets',
    });
  });

  it('awards win by runs when chasing team finishes short and detects ties accurately', () => {
    const squads = createDemoSquads();

    // Case 1: Team A defends 12 (2 overs)
    let defended = createInitialMatchState({
      matchId: 'demo',
      teamA: 'India',
      teamB: 'Australia',
      teamASquad: squads.teamA,
      teamBSquad: squads.teamB,
      maxOvers: 2,
    });
    ({ state: defended } = playBalls(defended, squads, [
      { kind: 'six' },
      { kind: 'six' },
      ...Array.from({ length: 10 }, () => ({ kind: 'dot' as const })),
      { kind: 'four' },
      ...Array.from({ length: 11 }, () => ({ kind: 'dot' as const })),
    ]));

    expect(defended.status).toBe('completed');
    expect(defended.result).toEqual({
      winnerTeam: 'India',
      isTie: false,
      marginText: '8 runs',
      summary: 'India won by 8 runs',
    });

    // Case 2: Tied match (both teams finish on 6)
    let tied = createInitialMatchState({
      matchId: 'demo',
      teamA: 'India',
      teamB: 'Australia',
      teamASquad: squads.teamA,
      teamBSquad: squads.teamB,
      maxOvers: 1,
    });
    ({ state: tied } = playBalls(tied, squads, [
      { kind: 'six' },
      ...Array.from({ length: 5 }, () => ({ kind: 'dot' as const })),
      { kind: 'six' },
      ...Array.from({ length: 5 }, () => ({ kind: 'dot' as const })),
    ]));

    expect(tied.status).toBe('completed');
    expect(tied.result).toEqual({
      winnerTeam: null,
      isTie: true,
      marginText: 'Match tied',
      summary: 'Match tied',
    });
  });

  it('supports deterministic weighted delivery generation and full seeded match simulation', () => {
    const squads = createDemoSquads();
    let state = createInitialMatchState({
      matchId: 'demo',
      teamA: 'India',
      teamB: 'Australia',
      teamASquad: squads.teamA,
      teamBSquad: squads.teamB,
      maxOvers: 20,
    });

    // Deterministic roll checks across weighted outcomes
    expect(generateDeliveryOutcome(false, () => 0.01).batRuns).toBe(0);
    expect(generateDeliveryOutcome(false, () => 0.99).isWicket).toBe(true);

    const rng = createSeededRandom(12345);
    let safetyLimit = 400;
    while (state.status !== 'completed' && safetyLimit > 0) {
      const step = simulateNextDelivery(state, squads, rng);
      state = step.nextState;
      safetyLimit -= 1;
    }

    expect(state.status).toBe('completed');
    expect(state.result).not.toBeNull();
    expect(state.lastSequenceNumber).toBeGreaterThan(0);
  });
});
