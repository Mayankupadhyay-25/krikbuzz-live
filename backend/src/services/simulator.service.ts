import { type TransactionClient, withTransaction } from '../config/database.js';
import {
  postgresSimulatorRepository,
  type SimulatorRepository,
} from '../repositories/simulator.repository.js';
import {
  ballEventPublisher,
  serializeBallEvent,
  type BallEventPublisher,
  type PublishedBallEvent,
} from '../simulator/events.js';
import {
  simulateNextDelivery,
  type DeliveryOutcome,
  type RandomSource,
  type RawDeliverySpec,
} from '../simulator/index.js';

export type TransactionRunner = <T>(
  callback: (client: TransactionClient) => Promise<T>,
) => Promise<T>;

export interface SimulatorServiceDependencies {
  repository?: SimulatorRepository;
  transactionRunner?: TransactionRunner;
  eventPublisher?: BallEventPublisher;
  randomSource?: RandomSource;
}

export interface SimulatorService {
  simulateNextBall(
    matchId: string,
    deliveryOverride?: DeliveryOutcome | RawDeliverySpec | RandomSource,
  ): Promise<PublishedBallEvent>;
}

/**
 * Create a persistent simulator service that processes each delivery atomically
 * and publishes events only after the database transaction commits.
 */
export function createSimulatorService(
  dependencies: SimulatorServiceDependencies = {},
): SimulatorService {
  const repository = dependencies.repository ?? postgresSimulatorRepository;
  const transactionRunner = dependencies.transactionRunner ?? withTransaction;
  const eventPublisher = dependencies.eventPublisher ?? ballEventPublisher;
  const defaultRandom = dependencies.randomSource ?? Math.random;

  return {
    async simulateNextBall(
      matchId: string,
      deliveryOverride?: DeliveryOutcome | RawDeliverySpec | RandomSource,
    ): Promise<PublishedBallEvent> {
      const committedResult = await transactionRunner(async (client) => {
        const context = await repository.loadMatchStateForUpdate(client, matchId);
        const deliveryInput = deliveryOverride ?? defaultRandom;
        const { nextState, event } = simulateNextDelivery(
          context.matchState,
          context.squads,
          deliveryInput,
        );

        const persisted = await repository.persistBallTransition(client, {
          context,
          nextState,
          event,
        });

        const activeInnings = context.matchState.innings[event.inningsNumber - 1]!;
        return {
          ballPayload: {
            matchId: context.matchState.matchId,
            seq: event.sequenceNumber,
            cycleId: context.cycleId,
            cycleNumber: context.cycleNumber,
            nextCycleId: persisted.nextCycleId,
            nextCycleNumber: persisted.nextCycleNumber,
            inningsId: context.activeInningsId,
            inningsNumber: event.inningsNumber,
            battingTeam: activeInnings.battingTeam,
            bowlingTeam: activeInnings.bowlingTeam,
            targetRuns: activeInnings.targetRuns,
            inningsCompleted: event.inningsCompleted,
            ballId: persisted.ballId,
            overId: context.activeOverId,
            overNumber: event.overNumber,
            deliveryNumber: event.deliveryNumber,
            batsmanId: event.batsmanId,
            batsmanName: context.playerNamesById[event.batsmanId] ?? 'Unknown',
            bowlerId: event.bowlerId,
            bowlerName: context.playerNamesById[event.bowlerId] ?? 'Unknown',
            dismissedPlayerId: event.dismissedPlayerId,
            dismissedPlayerName: event.dismissedPlayerId
              ? (context.playerNamesById[event.dismissedPlayerId] ?? null)
              : null,
            outcome: event.outcome,
            overCompleted: event.overCompleted,
            commentary: null,
            commentaryStatus: 'pending' as const,
            score: event.scoreAfter,
            matchCompleted: event.matchCompleted,
            matchResult: nextState.result,
          },
          persisted,
        };
      });

      const publishedAt = new Date().toISOString();
      const committedEvent = serializeBallEvent({
        ...committedResult.ballPayload,
        timestamp: publishedAt,
      });

      // Publish only after the transaction has committed successfully.
      eventPublisher.publish(committedEvent);

      const { settlement, leaderboard, nextCycleId, nextCycleNumber } =
        committedResult.persisted;

      if (settlement) {
        eventPublisher.publishMatchEvent({
          type: 'prediction_settlement',
          matchId: committedEvent.matchId,
          cycleId: committedEvent.cycle.id,
          cycleNumber: committedEvent.cycle.number,
          inningsId: committedEvent.innings.id,
          inningsNumber: committedEvent.innings.number,
          overId: settlement.overId,
          overNumber: settlement.overNumber,
          overTotalRuns: settlement.overTotalRuns,
          actualBucket: settlement.actualBucket,
          settledCount: settlement.settlements.length,
          cancelledCount: settlement.cancelledPredictionIds.length,
          settlements: settlement.settlements,
          cancelledPredictionIds: settlement.cancelledPredictionIds,
          timestamp: publishedAt,
        });

        if (settlement.settlements.length > 0 && !committedEvent.matchCompleted) {
          eventPublisher.publishMatchEvent({
            type: 'leaderboard_update',
            matchId: committedEvent.matchId,
            cycleId: committedEvent.cycle.id,
            cycleNumber: committedEvent.cycle.number,
            reason: 'settlement',
            leaderboard,
            timestamp: publishedAt,
          });
        }
      }

      if (
        committedEvent.matchCompleted &&
        nextCycleId !== null &&
        nextCycleNumber !== null
      ) {
        eventPublisher.publishMatchEvent({
          type: 'cycle_reset',
          matchId: committedEvent.matchId,
          previousCycleId: committedEvent.cycle.id,
          previousCycleNumber: committedEvent.cycle.number,
          newCycleId: nextCycleId,
          newCycleNumber: nextCycleNumber,
          result: committedEvent.matchResult,
          timestamp: publishedAt,
        });

        eventPublisher.publishMatchEvent({
          type: 'leaderboard_update',
          matchId: committedEvent.matchId,
          cycleId: nextCycleId,
          cycleNumber: nextCycleNumber,
          reason: 'cycle_reset',
          leaderboard: [],
          timestamp: publishedAt,
        });
      }

      return committedEvent;
    },
  };
}

export const simulatorService = createSimulatorService();
