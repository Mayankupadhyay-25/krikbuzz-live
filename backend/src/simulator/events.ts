import type { PredictionPoints } from '../utils/prediction.scoring.js';
import type { PredictionBucket } from '../utils/prediction.validation.js';
import type { DeliveryOutcome, MatchResult, ScoreSnapshot } from './types.js';

export type CommentaryStatus = 'pending' | 'processing' | 'completed' | 'failed';

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  totalPoints: number;
  correctPredictions: number;
  settledPredictions: number;
}

export interface SerializedBallEvent {
  type: 'ball';
  matchId: string;
  seq: number;
  cycle: {
    id: string;
    number: number;
    nextCycleId: string | null;
    nextCycleNumber: number | null;
  };
  innings: {
    id: string;
    number: 1 | 2;
    battingTeam: string;
    bowlingTeam: string;
    targetRuns: number | null;
    completed: boolean;
  };
  delivery: {
    ballId: string;
    overId: string;
    overNumber: number;
    deliveryNumber: number;
    batsmanId: string;
    batsmanName: string;
    bowlerId: string;
    bowlerName: string;
    dismissedPlayerId: string | null;
    dismissedPlayerName: string | null;
    outcome: DeliveryOutcome;
    overCompleted: boolean;
    commentary: string | null;
    commentaryStatus: CommentaryStatus;
  };
  score: ScoreSnapshot;
  matchCompleted: boolean;
  matchResult: MatchResult | null;
  timestamp: string;
}

export interface SettledPredictionRecord {
  predictionId: string;
  userId: string;
  predictedBucket: PredictionBucket;
  actualBucket: PredictionBucket;
  points: PredictionPoints;
}

export interface PredictionSettlementEvent {
  type: 'prediction_settlement';
  matchId: string;
  cycleId: string;
  cycleNumber: number;
  inningsId: string;
  inningsNumber: 1 | 2;
  overId: string;
  overNumber: number;
  overTotalRuns: number;
  actualBucket: PredictionBucket;
  settledCount: number;
  cancelledCount: number;
  settlements: SettledPredictionRecord[];
  cancelledPredictionIds: string[];
  timestamp: string;
}

export interface LeaderboardUpdateEvent {
  type: 'leaderboard_update';
  matchId: string;
  cycleId: string;
  cycleNumber: number;
  reason: 'settlement' | 'cycle_reset';
  leaderboard: LeaderboardEntry[];
  timestamp: string;
}

export interface CycleResetEvent {
  type: 'cycle_reset';
  matchId: string;
  previousCycleId: string;
  previousCycleNumber: number;
  newCycleId: string;
  newCycleNumber: number;
  result: MatchResult | null;
  timestamp: string;
}

export interface ChatMessagePayload {
  id: string;
  matchId: string;
  userId: string;
  senderName: string;
  text: string;
  timestamp: string;
}

export interface ChatBroadcastEvent {
  type: 'chat';
  matchId: string;
  message: ChatMessagePayload;
  timestamp: string;
}

export interface CommentaryUpdateEvent {
  type: 'commentary_update';
  matchId: string;
  seq: number;
  ballId: string;
  commentary: string;
  commentaryStatus: Extract<CommentaryStatus, 'completed' | 'failed'>;
  isFallback: boolean;
  timestamp: string;
}

export type MatchLiveEvent =
  | SerializedBallEvent
  | PredictionSettlementEvent
  | LeaderboardUpdateEvent
  | CycleResetEvent
  | ChatBroadcastEvent
  | CommentaryUpdateEvent;

export type PublishedBallEvent = SerializedBallEvent;

export interface SerializeBallEventInput {
  matchId: string;
  seq: number;
  cycleId: string;
  cycleNumber: number;
  nextCycleId: string | null;
  nextCycleNumber: number | null;
  inningsId: string;
  inningsNumber: 1 | 2;
  battingTeam: string;
  bowlingTeam: string;
  targetRuns: number | null;
  inningsCompleted: boolean;
  ballId: string;
  overId: string;
  overNumber: number;
  deliveryNumber: number;
  batsmanId: string;
  batsmanName: string;
  bowlerId: string;
  bowlerName: string;
  dismissedPlayerId: string | null;
  dismissedPlayerName: string | null;
  outcome: DeliveryOutcome;
  overCompleted: boolean;
  commentary: string | null;
  commentaryStatus: CommentaryStatus;
  score: ScoreSnapshot;
  matchCompleted: boolean;
  matchResult: MatchResult | null;
  timestamp: string;
}

/**
 * Serialize a ball transition or persisted ball row into the shared REST and WebSocket event format.
 */
export function serializeBallEvent(
  input: SerializeBallEventInput,
): SerializedBallEvent {
  return {
    type: 'ball',
    matchId: input.matchId,
    seq: input.seq,
    cycle: {
      id: input.cycleId,
      number: input.cycleNumber,
      nextCycleId: input.nextCycleId,
      nextCycleNumber: input.nextCycleNumber,
    },
    innings: {
      id: input.inningsId,
      number: input.inningsNumber,
      battingTeam: input.battingTeam,
      bowlingTeam: input.bowlingTeam,
      targetRuns: input.targetRuns,
      completed: input.inningsCompleted,
    },
    delivery: {
      ballId: input.ballId,
      overId: input.overId,
      overNumber: input.overNumber,
      deliveryNumber: input.deliveryNumber,
      batsmanId: input.batsmanId,
      batsmanName: input.batsmanName,
      bowlerId: input.bowlerId,
      bowlerName: input.bowlerName,
      dismissedPlayerId: input.dismissedPlayerId,
      dismissedPlayerName: input.dismissedPlayerName,
      outcome: input.outcome,
      overCompleted: input.overCompleted,
      commentary: input.commentary,
      commentaryStatus: input.commentaryStatus,
    },
    score: input.score,
    matchCompleted: input.matchCompleted,
    matchResult: input.matchResult,
    timestamp: input.timestamp,
  };
}

export type BallEventListener = (event: PublishedBallEvent) => void;
export type MatchEventListener = (event: MatchLiveEvent) => void;

/**
 * Typed in-process event publisher for committed ball, settlement, leaderboard, and cycle events.
 */
export class BallEventPublisher {
  private readonly ballListeners = new Set<BallEventListener>();
  private readonly matchListeners = new Set<MatchEventListener>();

  subscribe(listener: BallEventListener): () => void {
    this.ballListeners.add(listener);
    return () => {
      this.ballListeners.delete(listener);
    };
  }

  subscribeMatchEvents(listener: MatchEventListener): () => void {
    this.matchListeners.add(listener);
    return () => {
      this.matchListeners.delete(listener);
    };
  }

  publish(event: PublishedBallEvent): void {
    for (const listener of this.ballListeners) {
      try {
        listener(event);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown listener error';
        console.error(`Ball event listener error: ${message}`);
      }
    }
    this.publishMatchEvent(event);
  }

  publishMatchEvent(event: MatchLiveEvent): void {
    for (const listener of this.matchListeners) {
      try {
        listener(event);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown listener error';
        console.error(`Match event listener error: ${message}`);
      }
    }
  }

  listenerCount(): number {
    return this.ballListeners.size + this.matchListeners.size;
  }

  clear(): void {
    this.ballListeners.clear();
    this.matchListeners.clear();
  }
}

export const ballEventPublisher = new BallEventPublisher();
