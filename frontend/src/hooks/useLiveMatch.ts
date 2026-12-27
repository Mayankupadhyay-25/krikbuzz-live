import { useCallback, useEffect, useRef, useState } from 'react'
import {
  getMatchBallsSinceRequest,
  getMatchDetailRequest,
  listMatchesRequest,
} from '../services/api'
import type {
  BatsmanStats,
  BowlerStats,
  InningsScorecard,
  MatchDetail,
  MatchLiveEvent,
  MatchNonBallEvent,
  MatchSummary,
  SerializedBallEvent,
} from '../types/api'
import { useMatchSocket, type SocketConnectionStatus } from './useMatchSocket'

const MAX_RETAINED_BALLS = 200

function updateBatsmanWithBall(
  batsman: BatsmanStats,
  ball: SerializedBallEvent,
): BatsmanStats {
  const { outcome } = ball.delivery
  const isThisBatsman = batsman.playerId === ball.delivery.batsmanId
  const wasDismissed =
    outcome.isWicket && ball.delivery.dismissedPlayerId === batsman.playerId

  if (!isThisBatsman && !wasDismissed) {
    return batsman
  }

  return {
    ...batsman,
    runs: isThisBatsman ? batsman.runs + outcome.batRuns : batsman.runs,
    ballsFaced:
      isThisBatsman && outcome.extraType !== 'wide'
        ? batsman.ballsFaced + 1
        : batsman.ballsFaced,
    fours: isThisBatsman && outcome.batRuns === 4 ? batsman.fours + 1 : batsman.fours,
    sixes: isThisBatsman && outcome.batRuns === 6 ? batsman.sixes + 1 : batsman.sixes,
    isOut: wasDismissed ? true : batsman.isOut,
    dismissalType: wasDismissed ? outcome.dismissalType : batsman.dismissalType,
  }
}

function updateBowlerWithBall(
  bowler: BowlerStats,
  ball: SerializedBallEvent,
): BowlerStats {
  if (bowler.playerId !== ball.delivery.bowlerId) {
    return bowler
  }
  const { outcome } = ball.delivery
  const legalDeliveries = bowler.legalDeliveries + (outcome.isLegalDelivery ? 1 : 0)
  const runsCharged =
    outcome.extraType === 'bye' || outcome.extraType === 'leg_bye'
      ? 0
      : outcome.totalRuns

  return {
    ...bowler,
    legalDeliveries,
    oversCompleted:
      ball.delivery.overCompleted && outcome.isLegalDelivery
        ? bowler.oversCompleted + 1
        : bowler.oversCompleted,
    runsConceded: bowler.runsConceded + runsCharged,
    wickets: bowler.wickets + (outcome.isBowlerWicket ? 1 : 0),
    wides: bowler.wides + (outcome.extraType === 'wide' ? 1 : 0),
    noBalls: bowler.noBalls + (outcome.extraType === 'no_ball' ? 1 : 0),
  }
}

function patchScorecardInnings(
  inningsList: InningsScorecard[],
  ball: SerializedBallEvent,
): InningsScorecard[] {
  return inningsList.map((innings) => {
    if (innings.id !== ball.innings.id) {
      return innings
    }

    const updatedBatting = innings.batting.map((b) => updateBatsmanWithBall(b, ball))

    const bowlerExists = innings.bowling.some(
      (b) => b.playerId === ball.delivery.bowlerId,
    )
    const baseBowling = bowlerExists
      ? innings.bowling
      : [
          ...innings.bowling,
          {
            playerId: ball.delivery.bowlerId,
            playerName: ball.delivery.bowlerName,
            legalDeliveries: 0,
            oversCompleted: 0,
            runsConceded: 0,
            wickets: 0,
            wides: 0,
            noBalls: 0,
          },
        ]
    const updatedBowling = baseBowling.map((b) => updateBowlerWithBall(b, ball))

    return {
      ...innings,
      status: ball.innings.completed ? 'completed' : 'in_progress',
      totalRuns: ball.score.totalRuns,
      wickets: ball.score.wickets,
      legalBalls: ball.score.legalBalls,
      oversNotation: ball.score.oversNotation,
      currentRunRate: ball.score.currentRunRate,
      targetRuns: ball.innings.targetRuns,
      batting: updatedBatting,
      bowling: updatedBowling,
    }
  })
}

function applyBallToMatchDetail(
  detail: MatchDetail,
  ball: SerializedBallEvent,
): { nextDetail: MatchDetail; needsAuthoritativeRefresh: boolean } {
  if (ball.matchId !== detail.id || ball.seq <= detail.lastSequenceNumber) {
    return { nextDetail: detail, needsAuthoritativeRefresh: false }
  }

  const sameCycle = detail.currentCycle?.id === ball.cycle.id
  const sameInnings = detail.currentInnings?.id === ball.innings.id

  const strikerMatches =
    detail.activeBatsmen.striker?.playerId === ball.delivery.batsmanId
  const nonStrikerMatches =
    detail.activeBatsmen.nonStriker?.playerId === ball.delivery.batsmanId
  const bowlerMatches = detail.currentBowler?.playerId === ball.delivery.bowlerId

  const needsAuthoritativeRefresh =
    !sameCycle ||
    !sameInnings ||
    ball.delivery.outcome.isWicket ||
    ball.delivery.overCompleted ||
    ball.innings.completed ||
    ball.matchCompleted ||
    ball.cycle.nextCycleId !== null ||
    (!strikerMatches && !nonStrikerMatches) ||
    !bowlerMatches

  if (!sameCycle || !sameInnings) {
    return {
      nextDetail: {
        ...detail,
        lastSequenceNumber: ball.seq,
        score: ball.score,
        targetRuns: ball.innings.targetRuns,
      },
      needsAuthoritativeRefresh: true,
    }
  }

  const updatedStriker = detail.activeBatsmen.striker
    ? updateBatsmanWithBall(detail.activeBatsmen.striker, ball)
    : null
  const updatedNonStriker = detail.activeBatsmen.nonStriker
    ? updateBatsmanWithBall(detail.activeBatsmen.nonStriker, ball)
    : null

  // Rotate strike locally when odd runs are crossed off the bat/byes/leg-byes or on over end.
  const { outcome } = ball.delivery
  const crossedRuns =
    outcome.batRuns +
    (outcome.extraType === 'bye' || outcome.extraType === 'leg_bye'
      ? outcome.extraRuns
      : 0)
  const shouldSwapEnds =
    !outcome.isWicket &&
    (crossedRuns % 2 === 1) !== ball.delivery.overCompleted

  const nextStriker = shouldSwapEnds ? updatedNonStriker : updatedStriker
  const nextNonStriker = shouldSwapEnds ? updatedStriker : updatedNonStriker

  const updatedBowler = detail.currentBowler
    ? updateBowlerWithBall(detail.currentBowler, ball)
    : null

  const sameOver = detail.currentOver?.id === ball.delivery.overId
  const nextOver = detail.currentOver
    ? {
        ...detail.currentOver,
        number: ball.delivery.overNumber,
        totalRuns: sameOver
          ? detail.currentOver.totalRuns + outcome.totalRuns
          : outcome.totalRuns,
        legalDeliveries: sameOver
          ? detail.currentOver.legalDeliveries + (outcome.isLegalDelivery ? 1 : 0)
          : outcome.isLegalDelivery
            ? 1
            : 0,
        status: (ball.delivery.overCompleted ? 'completed' : 'in_progress') as
          | 'pending'
          | 'in_progress'
          | 'completed',
        bowlerId: ball.delivery.bowlerId,
        bowlerName: ball.delivery.bowlerName,
      }
    : null

  return {
    nextDetail: {
      ...detail,
      status: ball.matchCompleted ? 'completed' : 'live',
      lastSequenceNumber: ball.seq,
      currentInnings: detail.currentInnings
        ? {
            ...detail.currentInnings,
            status: ball.innings.completed ? 'completed' : 'in_progress',
            targetRuns: ball.innings.targetRuns,
            isFreeHit: outcome.nextBallIsFreeHit,
          }
        : null,
      currentOver: nextOver,
      score: ball.score,
      targetRuns: ball.innings.targetRuns,
      activeBatsmen: {
        striker: nextStriker,
        nonStriker: nextNonStriker,
      },
      currentBowler: updatedBowler,
      scorecard: {
        innings: patchScorecardInnings(detail.scorecard.innings, ball),
      },
      recentResult:
        ball.matchCompleted && ball.matchResult
          ? {
              cycleNumber: ball.cycle.number,
              winnerTeam: ball.matchResult.winnerTeam,
              resultSummary: ball.matchResult.summary,
              endedAt: ball.timestamp,
            }
          : detail.recentResult,
    },
    needsAuthoritativeRefresh,
  }
}

export interface UseLiveMatchResult {
  matches: MatchSummary[]
  matchDetail: MatchDetail | null
  balls: SerializedBallEvent[]
  isLoading: boolean
  isRefreshing: boolean
  error: string | null
  socketStatus: SocketConnectionStatus
  reconnectAttempt: number
  reconnectEpoch: number
  lastNonBallEvent: MatchNonBallEvent | null
  subscribeMatchEvents: (listener: (event: MatchLiveEvent) => void) => () => void
  refreshMatch: () => void
  reconnectSocket: () => void
}

export function useLiveMatch(selectedMatchId: string): UseLiveMatchResult {
  const [matches, setMatches] = useState<MatchSummary[]>([])
  const [matchDetail, setMatchDetail] = useState<MatchDetail | null>(null)
  const [balls, setBalls] = useState<SerializedBallEvent[]>([])
  const [initialSinceSeq, setInitialSinceSeq] = useState<number | null>(null)
  const [loadedRequestKey, setLoadedRequestKey] = useState<string | null>(null)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [lastNonBallEvent, setLastNonBallEvent] = useState<MatchNonBallEvent | null>(null)
  const [reconnectEpoch, setReconnectEpoch] = useState(0)
  const [reloadTrigger, setReloadTrigger] = useState(0)

  const currentRequestKey = `${selectedMatchId}:${reloadTrigger}`
  const isLoading = loadedRequestKey !== currentRequestKey

  const activeMatchIdRef = useRef(selectedMatchId)
  const refreshAbortRef = useRef<AbortController | null>(null)
  const commentarySyncAbortRef = useRef<AbortController | null>(null)
  const refreshInFlightRef = useRef(false)
  const refreshQueuedRef = useRef(false)
  const detailGenerationRef = useRef(0)
  const matchEventListenersRef = useRef<Set<(event: MatchLiveEvent) => void>>(new Set())
  const earliestShownSeqRef = useRef(0)

  useEffect(() => {
    activeMatchIdRef.current = selectedMatchId
  }, [selectedMatchId])

  useEffect(() => {
    earliestShownSeqRef.current = balls.length > 0 ? Math.max(0, balls[0]!.seq - 1) : 0
  }, [balls])

  const subscribeMatchEvents = useCallback(
    (listener: (event: MatchLiveEvent) => void) => {
      matchEventListenersRef.current.add(listener)
      return () => {
        matchEventListenersRef.current.delete(listener)
      }
    },
    [],
  )

  const refreshAuthoritativeDetail = useCallback(async (targetMatchId: string) => {
    const executeRefresh = async (id: string): Promise<void> => {
      if (refreshInFlightRef.current) {
        refreshQueuedRef.current = true
        return
      }

      refreshInFlightRef.current = true
      const generation = ++detailGenerationRef.current
      const controller = new AbortController()
      refreshAbortRef.current = controller
      setIsRefreshing(true)

      try {
        const response = await getMatchDetailRequest(id, controller.signal)
        if (
          controller.signal.aborted ||
          activeMatchIdRef.current !== id ||
          generation !== detailGenerationRef.current
        ) {
          return
        }

        setMatchDetail((prev) => {
          // Never overwrite a newer live sequence snapshot with a slightly older REST detail read.
          if (
            prev &&
            prev.id === response.match.id &&
            prev.lastSequenceNumber > response.match.lastSequenceNumber &&
            prev.currentCycle?.id === response.match.currentCycle?.id
          ) {
            return {
              ...response.match,
              lastSequenceNumber: prev.lastSequenceNumber,
              score: prev.score,
            }
          }
          return response.match
        })
      } catch {
        // Non-fatal refresh failures keep existing live view intact.
      } finally {
        if (refreshAbortRef.current === controller) {
          refreshAbortRef.current = null
        }
        refreshInFlightRef.current = false
        setIsRefreshing(false)

        if (refreshQueuedRef.current && activeMatchIdRef.current === id) {
          refreshQueuedRef.current = false
          await executeRefresh(id)
        }
      }
    }

    await executeRefresh(targetMatchId)
  }, [])

  // Initial snapshot load for matches list, selected match detail, and persisted ball history.
  useEffect(() => {
    const controller = new AbortController()
    const targetMatchId = selectedMatchId
    const requestKey = `${selectedMatchId}:${reloadTrigger}`
    detailGenerationRef.current += 1

    if (refreshAbortRef.current) {
      refreshAbortRef.current.abort()
      refreshAbortRef.current = null
    }
    refreshInFlightRef.current = false
    refreshQueuedRef.current = false

    Promise.all([
      listMatchesRequest(controller.signal),
      getMatchDetailRequest(targetMatchId, controller.signal),
      getMatchBallsSinceRequest(targetMatchId, 0, controller.signal),
    ])
      .then(([listRes, detailRes, ballsRes]) => {
        if (controller.signal.aborted || activeMatchIdRef.current !== targetMatchId) {
          return
        }

        const sortedBalls = [...ballsRes.balls].sort((a, b) => a.seq - b.seq)
        const maxBallSeq =
          sortedBalls.length > 0 ? sortedBalls[sortedBalls.length - 1]!.seq : 0
        const baselineSeq = Math.max(detailRes.match.lastSequenceNumber, maxBallSeq)

        setError(null)
        setMatches(listRes.matches)
        setMatchDetail(detailRes.match)
        setBalls(sortedBalls.slice(-MAX_RETAINED_BALLS))
        setInitialSinceSeq(baselineSeq)
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || activeMatchIdRef.current !== targetMatchId) {
          return
        }
        setMatchDetail(null)
        setBalls([])
        setInitialSinceSeq(null)
        setError(err instanceof Error ? err.message : 'Unable to load match data')
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoadedRequestKey(requestKey)
        }
      })

    return () => {
      controller.abort()
      if (refreshAbortRef.current) {
        refreshAbortRef.current.abort()
        refreshAbortRef.current = null
      }
      if (commentarySyncAbortRef.current) {
        commentarySyncAbortRef.current.abort()
        commentarySyncAbortRef.current = null
      }
    }
  }, [selectedMatchId, reloadTrigger])

  const handleBallEvent = useCallback(
    (ball: SerializedBallEvent) => {
      if (ball.matchId !== activeMatchIdRef.current) {
        return
      }

      setBalls((prev) => {
        if (prev.some((existing) => existing.seq === ball.seq)) {
          return prev
        }
        const next = [...prev, ball].sort((a, b) => a.seq - b.seq)
        return next.slice(-MAX_RETAINED_BALLS)
      })

      setMatchDetail((prev) => {
        if (!prev || prev.id !== ball.matchId) {
          return prev
        }
        const { nextDetail, needsAuthoritativeRefresh } = applyBallToMatchDetail(
          prev,
          ball,
        )
        if (needsAuthoritativeRefresh) {
          void refreshAuthoritativeDetail(ball.matchId)
        }
        return nextDetail
      })

      setMatches((prev) =>
        prev.map((summary) =>
          summary.id === ball.matchId
            ? {
                ...summary,
                status: ball.matchCompleted ? 'completed' : 'live',
                currentCycleId: ball.cycle.id,
                currentCycleNumber: ball.cycle.number,
                score: ball.score,
                targetRuns: ball.innings.targetRuns,
                lastSequenceNumber: Math.max(summary.lastSequenceNumber, ball.seq),
              }
            : summary,
        ),
      )

      for (const listener of matchEventListenersRef.current) {
        listener(ball)
      }
    },
    [refreshAuthoritativeDetail],
  )

  const handleNonBallEvent = useCallback(
    (event: MatchNonBallEvent) => {
      setLastNonBallEvent(event)

      if (event.type === 'commentary_update') {
        setBalls((prev) =>
          prev.map((ball) =>
            ball.seq === event.seq || ball.delivery.ballId === event.ballId
              ? {
                  ...ball,
                  delivery: {
                    ...ball.delivery,
                    commentary: event.commentary,
                    commentaryStatus: event.commentaryStatus,
                  },
                }
              : ball,
          ),
        )
      } else if (event.type === 'cycle_reset') {
        void refreshAuthoritativeDetail(event.matchId)
      }

      for (const listener of matchEventListenersRef.current) {
        listener(event)
      }
    },
    [refreshAuthoritativeDetail],
  )

  const handleSocketReconnected = useCallback(() => {
    const targetMatchId = activeMatchIdRef.current
    setReconnectEpoch((prev) => prev + 1)
    void refreshAuthoritativeDetail(targetMatchId)

    if (commentarySyncAbortRef.current) {
      commentarySyncAbortRef.current.abort()
    }
    const controller = new AbortController()
    commentarySyncAbortRef.current = controller

    const sinceSeq = earliestShownSeqRef.current
    void getMatchBallsSinceRequest(targetMatchId, sinceSeq, controller.signal)
      .then((res) => {
        if (controller.signal.aborted || activeMatchIdRef.current !== targetMatchId) {
          return
        }
        const bySeq = new Map(res.balls.map((b) => [b.seq, b]))
        setBalls((prev) => {
          const merged = prev.map((existing) => bySeq.get(existing.seq) ?? existing)
          const existingSeqs = new Set(merged.map((b) => b.seq))
          for (const item of res.balls) {
            if (!existingSeqs.has(item.seq)) {
              merged.push(item)
            }
          }
          merged.sort((a, b) => a.seq - b.seq)
          return merged.slice(-MAX_RETAINED_BALLS)
        })
      })
      .catch(() => {
        // Non-fatal commentary sync error after reconnect.
      })
  }, [refreshAuthoritativeDetail])

  const { status: socketStatus, reconnectAttempt, reconnectNow } = useMatchSocket({
    matchId: initialSinceSeq !== null ? selectedMatchId : null,
    initialSinceSeq,
    enabled: !error,
    onBallEvent: handleBallEvent,
    onNonBallEvent: handleNonBallEvent,
    onReconnected: handleSocketReconnected,
  })

  const refreshMatch = useCallback(() => {
    setReloadTrigger((prev) => prev + 1)
  }, [])

  return {
    matches,
    matchDetail,
    balls,
    isLoading,
    isRefreshing,
    error,
    socketStatus,
    reconnectAttempt,
    reconnectEpoch,
    lastNonBallEvent,
    subscribeMatchEvents,
    refreshMatch,
    reconnectSocket: reconnectNow,
  }
}
