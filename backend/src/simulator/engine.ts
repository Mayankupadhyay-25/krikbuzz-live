import {
  createScoreSnapshot,
  selectNextBowler,
} from './calculations.js';
import {
  generateDeliveryOutcome,
  normalizeDeliveryOutcome,
  type RawDeliverySpec,
} from './generator.js';
import type {
  BallEvent,
  BatsmanStats,
  BowlerStats,
  DeliveryOutcome,
  InningsState,
  MatchResult,
  MatchState,
  PlayerProfile,
  RandomSource,
} from './types.js';

export interface CreateInningsInput {
  inningsNumber: 1 | 2;
  battingTeam: string;
  bowlingTeam: string;
  battingSquad: readonly PlayerProfile[];
  bowlingSquad: readonly PlayerProfile[];
  maxOvers?: number;
  targetRuns?: number | null;
}

export interface CreateMatchInput {
  matchId: string;
  teamA: string;
  teamB: string;
  teamASquad: readonly PlayerProfile[];
  teamBSquad: readonly PlayerProfile[];
  maxOvers?: number;
}

export interface MatchSquads {
  teamA: readonly PlayerProfile[];
  teamB: readonly PlayerProfile[];
}

function sortSquadByBattingOrder(squad: readonly PlayerProfile[]): PlayerProfile[] {
  return [...squad].sort((a, b) => a.battingOrder - b.battingOrder);
}

function buildInitialBatsmen(
  battingSquad: readonly PlayerProfile[],
): Record<string, BatsmanStats> {
  const batsmen: Record<string, BatsmanStats> = {};
  for (const player of battingSquad) {
    batsmen[player.id] = {
      playerId: player.id,
      playerName: player.playerName,
      battingOrder: player.battingOrder,
      runs: 0,
      ballsFaced: 0,
      fours: 0,
      sixes: 0,
      isOut: false,
      dismissalType: null,
    };
  }
  return batsmen;
}

function buildInitialBowlers(
  bowlingSquad: readonly PlayerProfile[],
): Record<string, BowlerStats> {
  const bowlers: Record<string, BowlerStats> = {};
  for (const player of bowlingSquad) {
    bowlers[player.id] = {
      playerId: player.id,
      playerName: player.playerName,
      legalDeliveries: 0,
      oversCompleted: 0,
      runsConceded: 0,
      wickets: 0,
      wides: 0,
      noBalls: 0,
    };
  }
  return bowlers;
}

/**
 * Initialize a fresh innings with openers at the crease and a pending first over.
 */
export function createInitialInningsState(input: CreateInningsInput): InningsState {
  const maxOvers = input.maxOvers ?? 20;
  const sortedBatting = sortSquadByBattingOrder(input.battingSquad);

  if (sortedBatting.length < 2) {
    throw new Error('Batting squad must contain at least 2 players');
  }

  const striker = sortedBatting[0]!;
  const nonStriker = sortedBatting[1]!;
  const bowlers = buildInitialBowlers(input.bowlingSquad);
  const openingBowler = selectNextBowler(
    input.bowlingSquad,
    bowlers,
    null,
    maxOvers,
  );

  return {
    inningsNumber: input.inningsNumber,
    battingTeam: input.battingTeam,
    bowlingTeam: input.bowlingTeam,
    maxOvers,
    targetRuns: input.targetRuns ?? null,
    status: 'in_progress',
    totalRuns: 0,
    wickets: 0,
    legalBalls: 0,
    strikerId: striker.id,
    nonStrikerId: nonStriker.id,
    nextBatsmanOrder: 3,
    dismissedPlayerIds: [],
    currentOver: {
      overNumber: 1,
      totalRuns: 0,
      legalDeliveries: 0,
      deliveryCount: 0,
      status: 'pending',
      bowlerId: openingBowler.id,
    },
    previousOverBowlerId: null,
    isFreeHit: false,
    batsmen: buildInitialBatsmen(sortedBatting),
    bowlers,
  };
}

/**
 * Initialize a live two-innings cricket match starting in the first innings.
 */
export function createInitialMatchState(input: CreateMatchInput): MatchState {
  const maxOvers = input.maxOvers ?? 20;
  const firstInnings = createInitialInningsState({
    inningsNumber: 1,
    battingTeam: input.teamA,
    bowlingTeam: input.teamB,
    battingSquad: input.teamASquad,
    bowlingSquad: input.teamBSquad,
    maxOvers,
    targetRuns: null,
  });

  return {
    matchId: input.matchId,
    teamA: input.teamA,
    teamB: input.teamB,
    maxOvers,
    status: 'live',
    currentInningsNumber: 1,
    lastSequenceNumber: 0,
    innings: [firstInnings],
    result: null,
  };
}

function getCompletedPhysicalRunsForStrikeRotation(outcome: DeliveryOutcome): number {
  if (outcome.extraType === 'wide') {
    return Math.max(0, outcome.extraRuns - 1);
  }
  if (outcome.extraType === 'no_ball') {
    return outcome.batRuns;
  }
  return outcome.totalRuns;
}

function selectNextBatsman(
  battingSquad: readonly PlayerProfile[],
  dismissedIds: ReadonlySet<string>,
  nonStrikerId: string,
  nextBatsmanOrder: number,
): { player: PlayerProfile; nextOrder: number } {
  const sorted = sortSquadByBattingOrder(battingSquad);
  const candidate = sorted.find(
    (p) =>
      p.battingOrder >= nextBatsmanOrder &&
      !dismissedIds.has(p.id) &&
      p.id !== nonStrikerId,
  );

  if (!candidate) {
    throw new Error('No unused batsman available in batting squad');
  }

  return {
    player: candidate,
    nextOrder: candidate.battingOrder + 1,
  };
}

/**
 * Compute winner or tie result after both innings have completed.
 */
export function computeMatchResult(
  firstInnings: InningsState,
  secondInnings: InningsState,
): MatchResult {
  if (secondInnings.totalRuns > firstInnings.totalRuns) {
    const wicketsRemaining = 10 - secondInnings.wickets;
    const marginText = `${wicketsRemaining} wicket${wicketsRemaining === 1 ? '' : 's'}`;
    return {
      winnerTeam: secondInnings.battingTeam,
      isTie: false,
      marginText,
      summary: `${secondInnings.battingTeam} won by ${marginText}`,
    };
  }

  if (firstInnings.totalRuns > secondInnings.totalRuns) {
    const runMargin = firstInnings.totalRuns - secondInnings.totalRuns;
    const marginText = `${runMargin} run${runMargin === 1 ? '' : 's'}`;
    return {
      winnerTeam: firstInnings.battingTeam,
      isTie: false,
      marginText,
      summary: `${firstInnings.battingTeam} won by ${marginText}`,
    };
  }

  return {
    winnerTeam: null,
    isTie: true,
    marginText: 'Match tied',
    summary: 'Match tied',
  };
}

function isDeliveryOutcomeObject(
  input: DeliveryOutcome | RawDeliverySpec | RandomSource,
): input is DeliveryOutcome {
  return typeof input === 'object' && 'isLegalDelivery' in input;
}

/**
 * Advance the match state by one delivery without mutating the input state.
 */
export function simulateNextDelivery(
  state: MatchState,
  squads: MatchSquads,
  deliveryInput: DeliveryOutcome | RawDeliverySpec | RandomSource = Math.random,
): { nextState: MatchState; event: BallEvent } {
  if (state.status === 'completed') {
    throw new Error('Cannot simulate delivery on a completed match');
  }

  const activeInnings = state.innings[state.currentInningsNumber - 1];
  if (!activeInnings || activeInnings.status === 'completed') {
    throw new Error('Active innings is already completed');
  }

  const battingSquad =
    activeInnings.battingTeam === state.teamA ? squads.teamA : squads.teamB;
  const bowlingSquad =
    activeInnings.bowlingTeam === state.teamA ? squads.teamA : squads.teamB;

  const outcome: DeliveryOutcome =
    typeof deliveryInput === 'function'
      ? generateDeliveryOutcome(activeInnings.isFreeHit, deliveryInput)
      : isDeliveryOutcomeObject(deliveryInput)
        ? deliveryInput
        : normalizeDeliveryOutcome(deliveryInput, activeInnings.isFreeHit);

  const batsmanId = activeInnings.strikerId;
  const bowlerId = activeInnings.currentOver.bowlerId;
  const deliveryNumber = activeInnings.currentOver.deliveryCount + 1;
  const sequenceNumber = state.lastSequenceNumber + 1;

  const newTotalRuns = activeInnings.totalRuns + outcome.totalRuns;
  const newLegalBalls = activeInnings.legalBalls + (outcome.isLegalDelivery ? 1 : 0);
  const newOverRuns = activeInnings.currentOver.totalRuns + outcome.totalRuns;
  const newOverLegalDeliveries =
    activeInnings.currentOver.legalDeliveries + (outcome.isLegalDelivery ? 1 : 0);
  const newWickets = activeInnings.wickets + (outcome.isWicket ? 1 : 0);

  const updatedBatsmen: Record<string, BatsmanStats> = { ...activeInnings.batsmen };
  const currentBatsman = updatedBatsmen[batsmanId];
  if (!currentBatsman) {
    throw new Error(`Striker ${batsmanId} missing from innings batsmen map`);
  }

  const ballFacedIncrement = outcome.extraType === 'wide' ? 0 : 1;
  updatedBatsmen[batsmanId] = {
    ...currentBatsman,
    runs: currentBatsman.runs + outcome.batRuns,
    ballsFaced: currentBatsman.ballsFaced + ballFacedIncrement,
    fours: currentBatsman.fours + (outcome.batRuns === 4 ? 1 : 0),
    sixes: currentBatsman.sixes + (outcome.batRuns === 6 ? 1 : 0),
    isOut: outcome.isWicket ? true : currentBatsman.isOut,
    dismissalType: outcome.isWicket ? outcome.dismissalType : currentBatsman.dismissalType,
  };

  const updatedBowlers: Record<string, BowlerStats> = { ...activeInnings.bowlers };
  const currentBowler = updatedBowlers[bowlerId];
  if (!currentBowler) {
    throw new Error(`Bowler ${bowlerId} missing from innings bowlers map`);
  }

  const overCompleted = newOverLegalDeliveries === 6;
  const bowlerRunsIncrement =
    outcome.extraType === 'bye' || outcome.extraType === 'leg_bye'
      ? 0
      : outcome.totalRuns;

  updatedBowlers[bowlerId] = {
    ...currentBowler,
    legalDeliveries: currentBowler.legalDeliveries + (outcome.isLegalDelivery ? 1 : 0),
    oversCompleted: currentBowler.oversCompleted + (overCompleted ? 1 : 0),
    runsConceded: currentBowler.runsConceded + bowlerRunsIncrement,
    wickets: currentBowler.wickets + (outcome.isBowlerWicket ? 1 : 0),
    wides: currentBowler.wides + (outcome.extraType === 'wide' ? 1 : 0),
    noBalls: currentBowler.noBalls + (outcome.extraType === 'no_ball' ? 1 : 0),
  };

  const maxDismissals = Math.min(10, battingSquad.length - 1);
  const allOut = newWickets >= maxDismissals;
  const maxOversReached = newLegalBalls >= activeInnings.maxOvers * 6;
  const targetReached =
    activeInnings.targetRuns !== null && newTotalRuns >= activeInnings.targetRuns;
  const inningsCompleted = allOut || maxOversReached || targetReached;

  let strikerId = activeInnings.strikerId;
  let nonStrikerId = activeInnings.nonStrikerId;
  let nextBatsmanOrder = activeInnings.nextBatsmanOrder;
  const dismissedPlayerIds = [...activeInnings.dismissedPlayerIds];
  let dismissedPlayerId: string | null = null;

  if (outcome.isWicket) {
    dismissedPlayerId = batsmanId;
    dismissedPlayerIds.push(batsmanId);
    if (!inningsCompleted) {
      const nextBatsman = selectNextBatsman(
        battingSquad,
        new Set(dismissedPlayerIds),
        nonStrikerId,
        nextBatsmanOrder,
      );
      strikerId = nextBatsman.player.id;
      nextBatsmanOrder = nextBatsman.nextOrder;
    }
  }

  if (!inningsCompleted) {
    const physicalRuns = getCompletedPhysicalRunsForStrikeRotation(outcome);
    if (physicalRuns % 2 === 1) {
      [strikerId, nonStrikerId] = [nonStrikerId, strikerId];
    }
    if (overCompleted) {
      [strikerId, nonStrikerId] = [nonStrikerId, strikerId];
    }
  }

  let nextOver = {
    overNumber: activeInnings.currentOver.overNumber,
    totalRuns: newOverRuns,
    legalDeliveries: newOverLegalDeliveries,
    deliveryCount: deliveryNumber,
    status: (overCompleted || inningsCompleted
      ? 'completed'
      : 'in_progress') as InningsState['currentOver']['status'],
    bowlerId,
  };
  let previousOverBowlerId = activeInnings.previousOverBowlerId;

  if (overCompleted && !inningsCompleted) {
    previousOverBowlerId = bowlerId;
    const nextBowler = selectNextBowler(
      bowlingSquad,
      updatedBowlers,
      bowlerId,
      activeInnings.maxOvers,
    );
    nextOver = {
      overNumber: activeInnings.currentOver.overNumber + 1,
      totalRuns: 0,
      legalDeliveries: 0,
      deliveryCount: 0,
      status: 'pending',
      bowlerId: nextBowler.id,
    };
  }

  const updatedActiveInnings: InningsState = {
    ...activeInnings,
    status: inningsCompleted ? 'completed' : 'in_progress',
    totalRuns: newTotalRuns,
    wickets: newWickets,
    legalBalls: newLegalBalls,
    strikerId,
    nonStrikerId,
    nextBatsmanOrder,
    dismissedPlayerIds,
    currentOver: nextOver,
    previousOverBowlerId,
    isFreeHit: inningsCompleted ? false : outcome.nextBallIsFreeHit,
    batsmen: updatedBatsmen,
    bowlers: updatedBowlers,
  };

  let nextInnings: MatchState['innings'];
  let nextInningsNumber: 1 | 2 = state.currentInningsNumber;
  let matchStatus: MatchState['status'] = 'live';
  let result: MatchResult | null = null;
  let matchCompleted = false;

  if (inningsCompleted && activeInnings.inningsNumber === 1) {
    const secondInnings = createInitialInningsState({
      inningsNumber: 2,
      battingTeam: activeInnings.bowlingTeam,
      bowlingTeam: activeInnings.battingTeam,
      battingSquad: bowlingSquad,
      bowlingSquad: battingSquad,
      maxOvers: state.maxOvers,
      targetRuns: newTotalRuns + 1,
    });
    nextInnings = [updatedActiveInnings, secondInnings];
    nextInningsNumber = 2;
  } else if (inningsCompleted && activeInnings.inningsNumber === 2) {
    nextInnings = [state.innings[0], updatedActiveInnings];
    matchStatus = 'completed';
    matchCompleted = true;
    result = computeMatchResult(state.innings[0], updatedActiveInnings);
  } else {
    nextInnings =
      state.innings.length === 2
        ? [state.innings[0], updatedActiveInnings]
        : [updatedActiveInnings];
  }

  const nextState: MatchState = {
    ...state,
    status: matchStatus,
    currentInningsNumber: nextInningsNumber,
    lastSequenceNumber: sequenceNumber,
    innings: nextInnings,
    result,
  };

  const event: BallEvent = {
    sequenceNumber,
    overNumber: activeInnings.currentOver.overNumber,
    deliveryNumber,
    inningsNumber: activeInnings.inningsNumber,
    batsmanId,
    bowlerId,
    dismissedPlayerId,
    outcome,
    scoreAfter: createScoreSnapshot(newTotalRuns, newWickets, newLegalBalls),
    overCompleted,
    inningsCompleted,
    matchCompleted,
  };

  return { nextState, event };
}
