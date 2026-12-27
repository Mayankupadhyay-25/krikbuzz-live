import type {
  DeliveryOutcome,
  DismissalType,
  RandomSource,
} from './types.js';

export type RawOutcomeKind =
  | 'dot'
  | 'single'
  | 'double'
  | 'triple'
  | 'four'
  | 'six'
  | 'wide'
  | 'no_ball'
  | 'wicket';

export interface RawDeliverySpec {
  kind: RawOutcomeKind;
  dismissalType?: DismissalType;
  runsOnExtra?: number;
}

interface WeightedOption<T> {
  value: T;
  weight: number;
}

const DELIVERY_WEIGHTS: ReadonlyArray<WeightedOption<RawOutcomeKind>> = [
  { value: 'dot', weight: 0.34 },
  { value: 'single', weight: 0.32 },
  { value: 'double', weight: 0.09 },
  { value: 'triple', weight: 0.02 },
  { value: 'four', weight: 0.1 },
  { value: 'six', weight: 0.04 },
  { value: 'wide', weight: 0.03 },
  { value: 'no_ball', weight: 0.015 },
  { value: 'wicket', weight: 0.045 },
];

const DISMISSAL_WEIGHTS: ReadonlyArray<WeightedOption<DismissalType>> = [
  { value: 'caught', weight: 0.5 },
  { value: 'bowled', weight: 0.22 },
  { value: 'lbw', weight: 0.12 },
  { value: 'run_out', weight: 0.1 },
  { value: 'stumped', weight: 0.04 },
  { value: 'hit_wicket', weight: 0.02 },
];

function pickWeighted<T>(
  options: ReadonlyArray<WeightedOption<T>>,
  random: RandomSource,
): T {
  const totalWeight = options.reduce((sum, item) => sum + item.weight, 0);
  const rawRoll = random();
  const clampedRoll = Math.min(Math.max(rawRoll, 0), 0.999999999999);
  let target = clampedRoll * totalWeight;

  for (const option of options) {
    target -= option.weight;
    if (target < 0) {
      return option.value;
    }
  }

  return options[options.length - 1]!.value;
}

/**
 * Normalize a raw delivery specification into a rule-compliant DeliveryOutcome.
 * Enforces cricket rules around wides, no-balls, free hits, and run-out bowler credit.
 */
export function normalizeDeliveryOutcome(
  spec: RawDeliverySpec,
  isFreeHitBall: boolean,
): DeliveryOutcome {
  if (spec.kind === 'wide') {
    const additionalRuns = Math.max(0, spec.runsOnExtra ?? 0);
    const extraRuns = 1 + additionalRuns;
    return {
      batRuns: 0,
      extraRuns,
      extraType: 'wide',
      totalRuns: extraRuns,
      isLegalDelivery: false,
      isWicket: false,
      dismissalType: null,
      isBowlerWicket: false,
      isFreeHitBall,
      // A wide does not consume a free hit.
      nextBallIsFreeHit: isFreeHitBall,
    };
  }

  if (spec.kind === 'no_ball') {
    const batRuns = Math.max(0, spec.runsOnExtra ?? 0);
    const extraRuns = 1;
    return {
      batRuns,
      extraRuns,
      extraType: 'no_ball',
      totalRuns: batRuns + extraRuns,
      isLegalDelivery: false,
      isWicket: false,
      dismissalType: null,
      isBowlerWicket: false,
      isFreeHitBall,
      nextBallIsFreeHit: true,
    };
  }

  if (spec.kind === 'wicket') {
    const dismissalType: DismissalType = spec.dismissalType ?? 'bowled';

    // On a free-hit ball, only run-out dismissals are valid; simplify bowler dismissals to a dot ball.
    if (isFreeHitBall && dismissalType !== 'run_out') {
      return {
        batRuns: 0,
        extraRuns: 0,
        extraType: null,
        totalRuns: 0,
        isLegalDelivery: true,
        isWicket: false,
        dismissalType: null,
        isBowlerWicket: false,
        isFreeHitBall: true,
        nextBallIsFreeHit: false,
      };
    }

    return {
      batRuns: 0,
      extraRuns: 0,
      extraType: null,
      totalRuns: 0,
      isLegalDelivery: true,
      isWicket: true,
      dismissalType,
      isBowlerWicket: dismissalType !== 'run_out',
      isFreeHitBall,
      nextBallIsFreeHit: false,
    };
  }

  const batRunsByKind: Record<
    Exclude<RawOutcomeKind, 'wide' | 'no_ball' | 'wicket'>,
    number
  > = {
    dot: 0,
    single: 1,
    double: 2,
    triple: 3,
    four: 4,
    six: 6,
  };

  const batRuns = batRunsByKind[spec.kind];
  return {
    batRuns,
    extraRuns: 0,
    extraType: null,
    totalRuns: batRuns,
    isLegalDelivery: true,
    isWicket: false,
    dismissalType: null,
    isBowlerWicket: false,
    isFreeHitBall,
    nextBallIsFreeHit: false,
  };
}

/**
 * Generate a weighted cricket delivery outcome using an injectable random source.
 */
export function generateDeliveryOutcome(
  isFreeHitBall: boolean,
  random: RandomSource = Math.random,
): DeliveryOutcome {
  const kind = pickWeighted(DELIVERY_WEIGHTS, random);

  if (kind === 'wicket') {
    const dismissalType = pickWeighted(DISMISSAL_WEIGHTS, random);
    return normalizeDeliveryOutcome({ kind, dismissalType }, isFreeHitBall);
  }

  return normalizeDeliveryOutcome({ kind }, isFreeHitBall);
}
