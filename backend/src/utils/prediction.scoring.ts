import { PREDICTION_BUCKETS, type PredictionBucket } from './prediction.validation.js';

export type PredictionPoints = 0 | 3 | 10;

export interface SettledPredictionOutcome {
  actualBucket: PredictionBucket;
  points: PredictionPoints;
}

/**
 * Determine the actual run bucket for a completed or partially played over.
 */
export function getActualBucket(overTotalRuns: number): PredictionBucket {
  if (!Number.isInteger(overTotalRuns) || overTotalRuns < 0) {
    throw new Error(`Invalid over total runs: ${overTotalRuns}`);
  }

  if (overTotalRuns <= 5) {
    return '0-5';
  }
  if (overTotalRuns <= 10) {
    return '6-10';
  }
  return '11+';
}

/**
 * Calculate prediction points: 10 for exact match, 3 for adjacent bucket, 0 otherwise.
 */
export function calculatePredictionPoints(
  predictedBucket: PredictionBucket,
  actualBucket: PredictionBucket,
): PredictionPoints {
  if (predictedBucket === actualBucket) {
    return 10;
  }

  const predictedIndex = PREDICTION_BUCKETS.indexOf(predictedBucket);
  const actualIndex = PREDICTION_BUCKETS.indexOf(actualBucket);
  if (Math.abs(predictedIndex - actualIndex) === 1) {
    return 3;
  }

  return 0;
}

/**
 * Score a single prediction against an over's total runs (including extras).
 */
export function scorePrediction(
  predictedBucket: PredictionBucket,
  overTotalRuns: number,
): SettledPredictionOutcome {
  const actualBucket = getActualBucket(overTotalRuns);
  return {
    actualBucket,
    points: calculatePredictionPoints(predictedBucket, actualBucket),
  };
}
