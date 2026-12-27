import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Loader2,
  Lock,
  LogIn,
  RefreshCw,
  Trophy,
  XCircle,
} from 'lucide-react'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useAuth } from '../context/authState'
import {
  ApiError,
  getLeaderboardRequest,
  getMyPredictionsRequest,
  submitPredictionRequest,
} from '../services/api'
import type {
  LeaderboardEntry,
  MatchDetail,
  MatchLiveEvent,
  PredictionBucket,
  PredictionRecord,
  PredictionStatus,
  UserPredictionsResponse,
} from '../types/api'

interface PredictionsTabProps {
  match: MatchDetail
  reconnectEpoch: number
  subscribeMatchEvents: (listener: (event: MatchLiveEvent) => void) => () => void
}

const BUCKET_OPTIONS: ReadonlyArray<{
  value: PredictionBucket
  label: string
  hint: string
}> = [
  { value: '0-5', label: '0–5 runs', hint: 'Tight / wicket over' },
  { value: '6-10', label: '6–10 runs', hint: 'Balanced scoring' },
  { value: '11+', label: '11+ runs', hint: 'Big hitting over' },
]

function StatusBadge({ status }: { status: PredictionStatus }) {
  if (status === 'settled') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
        <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
        Settled
      </span>
    )
  }
  if (status === 'locked') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-amber-200">
        <Lock className="h-3 w-3" aria-hidden="true" />
        Locked
      </span>
    )
  }
  if (status === 'cancelled') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-slate-700 bg-slate-800 px-2.5 py-0.5 text-[11px] font-semibold text-slate-400">
        <XCircle className="h-3 w-3" aria-hidden="true" />
        Cancelled
      </span>
    )
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-sky-500/40 bg-sky-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-sky-200">
      <Clock className="h-3 w-3" aria-hidden="true" />
      Pending
    </span>
  )
}

export function PredictionsTab({
  match,
  reconnectEpoch,
  subscribeMatchEvents,
}: PredictionsTabProps) {
  const { user, token, isAuthenticated, openAuthModal, logout } = useAuth()

  const [predictionsData, setPredictionsData] = useState<UserPredictionsResponse | null>(null)
  const [predictionsLoading, setPredictionsLoading] = useState(false)
  const [predictionsError, setPredictionsError] = useState<string | null>(null)

  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([])
  const [leaderboardCycle, setLeaderboardCycle] = useState<number | null>(
    match.currentCycle?.number ?? null,
  )
  const [leaderboardLoading, setLeaderboardLoading] = useState(true)
  const [leaderboardError, setLeaderboardError] = useState<string | null>(null)

  const [chosenOver, setChosenOver] = useState<number | null>(null)
  const [chosenBucket, setChosenBucket] = useState<PredictionBucket>('6-10')
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [submitSuccess, setSubmitSuccess] = useState<string | null>(null)

  const fetchLeaderboard = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const res = await getLeaderboardRequest(match.id, signal)
        if (signal?.aborted) {
          return
        }
        setLeaderboard(res.leaderboard)
        setLeaderboardCycle(res.cycleNumber)
        setLeaderboardError(null)
      } catch (error: unknown) {
        if (signal?.aborted || (error instanceof DOMException && error.name === 'AbortError')) {
          return
        }
        setLeaderboardError(
          error instanceof Error ? error.message : 'Unable to load leaderboard',
        )
      } finally {
        if (!signal?.aborted) {
          setLeaderboardLoading(false)
        }
      }
    },
    [match.id],
  )

  const fetchMyPredictions = useCallback(
    async (signal?: AbortSignal) => {
      if (!token || !isAuthenticated) {
        return
      }
      try {
        const res = await getMyPredictionsRequest(match.id, token, signal)
        if (signal?.aborted) {
          return
        }
        setPredictionsData(res)
        setPredictionsError(null)
      } catch (error: unknown) {
        if (signal?.aborted || (error instanceof DOMException && error.name === 'AbortError')) {
          return
        }
        if (error instanceof ApiError && error.status === 401) {
          logout()
          setPredictionsData(null)
          return
        }
        setPredictionsError(
          error instanceof Error ? error.message : 'Unable to load predictions',
        )
      } finally {
        if (!signal?.aborted) {
          setPredictionsLoading(false)
        }
      }
    },
    [match.id, token, isAuthenticated, logout],
  )

  // Initial & reconnect fetch for public leaderboard.
  useEffect(() => {
    const controller = new AbortController()
    getLeaderboardRequest(match.id, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) {
          return
        }
        setLeaderboard(res.leaderboard)
        setLeaderboardCycle(res.cycleNumber)
        setLeaderboardError(null)
      })
      .catch((error: unknown) => {
        if (
          controller.signal.aborted ||
          (error instanceof DOMException && error.name === 'AbortError')
        ) {
          return
        }
        setLeaderboardError(
          error instanceof Error ? error.message : 'Unable to load leaderboard',
        )
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLeaderboardLoading(false)
        }
      })
    return () => {
      controller.abort()
    }
  }, [match.id, reconnectEpoch])

  // Initial, auth-change & reconnect fetch for authenticated user predictions.
  useEffect(() => {
    if (!isAuthenticated || !token) {
      return
    }
    const controller = new AbortController()
    queueMicrotask(() => {
      if (!controller.signal.aborted) {
        setPredictionsLoading(true)
      }
    })
    getMyPredictionsRequest(match.id, token, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) {
          return
        }
        setPredictionsData(res)
        setPredictionsError(null)
      })
      .catch((error: unknown) => {
        if (
          controller.signal.aborted ||
          (error instanceof DOMException && error.name === 'AbortError')
        ) {
          return
        }
        if (error instanceof ApiError && error.status === 401) {
          logout()
          setPredictionsData(null)
          return
        }
        setPredictionsError(
          error instanceof Error ? error.message : 'Unable to load predictions',
        )
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setPredictionsLoading(false)
        }
      })
    return () => {
      controller.abort()
    }
  }, [match.id, isAuthenticated, token, reconnectEpoch, logout])

  // Subscribe to real-time prediction settlement, leaderboard updates, cycle resets, and over boundaries.
  useEffect(() => {
    return subscribeMatchEvents((event) => {
      if (event.matchId !== match.id) {
        return
      }

      if (event.type === 'leaderboard_update') {
        setLeaderboard(event.leaderboard)
        setLeaderboardCycle(event.cycleNumber)
        setLeaderboardError(null)
        return
      }

      if (event.type === 'cycle_reset') {
        setLeaderboard([])
        setLeaderboardCycle(event.newCycleNumber)
        setSubmitError(null)
        setSubmitSuccess(null)
        if (isAuthenticated && token) {
          void fetchMyPredictions()
        }
        void fetchLeaderboard()
        return
      }

      if (event.type === 'prediction_settlement') {
        setPredictionsData((prev) => {
          if (!prev) {
            return prev
          }
          const settledMap = new Map(event.settlements.map((s) => [s.predictionId, s]))
          const cancelledSet = new Set(event.cancelledPredictionIds)
          return {
            ...prev,
            predictions: prev.predictions.map((pred) => {
              const settled = settledMap.get(pred.id)
              if (settled) {
                return {
                  ...pred,
                  status: 'settled',
                  overStatus: 'completed',
                  actualBucket: settled.actualBucket,
                  points: settled.points,
                  settledAt: event.timestamp,
                }
              }
              if (cancelledSet.has(pred.id)) {
                return {
                  ...pred,
                  status: 'cancelled',
                  cancelledAt: event.timestamp,
                }
              }
              return pred
            }),
          }
        })
        if (isAuthenticated && token) {
          void fetchMyPredictions()
        }
        return
      }

      if (event.type === 'ball') {
        // Refresh open/locked overs when a new over begins (delivery 1 locks predictions) or ends.
        if (
          isAuthenticated &&
          token &&
          (event.delivery.deliveryNumber === 1 ||
            event.delivery.overCompleted ||
            event.innings.completed)
        ) {
          void fetchMyPredictions()
        }
      }
    })
  }, [
    subscribeMatchEvents,
    match.id,
    isAuthenticated,
    token,
    fetchMyPredictions,
    fetchLeaderboard,
  ])

  const activePredictions: PredictionRecord[] =
    isAuthenticated && predictionsData ? predictionsData.predictions : []

  const activeInningsNumber = predictionsData?.activeInnings?.number ?? null
  const predictedOpenOvers = new Set(
    activePredictions
      .filter((p) => activeInningsNumber !== null && p.inningsNumber === activeInningsNumber)
      .map((p) => p.overNumber),
  )

  const openOvers = predictionsData?.openOvers ?? []
  const availableUnpredictedOvers = openOvers.filter((over) => !predictedOpenOvers.has(over))

  const effectiveSelectedOver =
    chosenOver !== null && availableUnpredictedOvers.includes(chosenOver)
      ? chosenOver
      : predictionsData?.nextPredictableOver !== null &&
          predictionsData?.nextPredictableOver !== undefined &&
          availableUnpredictedOvers.includes(predictionsData.nextPredictableOver)
        ? predictionsData.nextPredictableOver
        : (availableUnpredictedOvers[0] ?? null)

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (
      submitting ||
      !token ||
      !predictionsData?.activeInnings ||
      effectiveSelectedOver === null
    ) {
      return
    }

    if (predictedOpenOvers.has(effectiveSelectedOver)) {
      setSubmitError(`You have already submitted a prediction for Over ${effectiveSelectedOver}.`)
      return
    }

    setSubmitting(true)
    setSubmitError(null)
    setSubmitSuccess(null)

    try {
      const response = await submitPredictionRequest(
        match.id,
        {
          innings: predictionsData.activeInnings.number,
          over: effectiveSelectedOver,
          bucket: chosenBucket,
        },
        token,
      )

      setPredictionsData((prev) => {
        if (!prev) {
          return prev
        }
        const alreadyPresent = prev.predictions.some(
          (item) => item.id === response.prediction.id,
        )
        return {
          ...prev,
          predictions: alreadyPresent
            ? prev.predictions
            : [response.prediction, ...prev.predictions],
        }
      })
      setSubmitSuccess(
        `Locked in Over ${response.prediction.overNumber} (${response.prediction.bucket})!`,
      )
      setChosenOver(null)
    } catch (error: unknown) {
      if (error instanceof ApiError) {
        if (error.status === 401) {
          logout()
          openAuthModal('login')
          return
        }
        setSubmitError(error.message)
        if (error.status === 409) {
          void fetchMyPredictions()
        }
      } else {
        setSubmitError('Failed to submit prediction. Please try again.')
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
      {/* Left column: Prediction form + My Predictions */}
      <div className="space-y-5 lg:col-span-7">
        <section
          aria-label="Submit over prediction"
          className="rounded-2xl border border-slate-800/90 bg-[#0b1324] p-4 sm:p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-3">
            <div>
              <h2 className="text-sm font-bold uppercase tracking-wider text-white">
                Over Run Prediction
              </h2>
              <p className="mt-0.5 text-xs text-slate-400">
                Exact bucket = <strong className="text-emerald-300">10 pts</strong> • Adjacent ={' '}
                <strong className="text-sky-300">3 pts</strong>
              </p>
            </div>
            {predictionsData?.cycleNumber && (
              <span className="rounded-md border border-slate-800 bg-slate-900/70 px-2 py-0.5 text-xs text-slate-400">
                Cycle #{predictionsData.cycleNumber}
              </span>
            )}
          </div>

          {!isAuthenticated ? (
            <div className="mt-4 rounded-xl border border-slate-800 bg-[#070d1b] p-5 text-center">
              <p className="text-sm font-medium text-slate-200">
                Sign in as a fan to submit over predictions
              </p>
              <p className="mt-1 text-xs text-slate-400">
                Predict upcoming overs before their first delivery to climb the leaderboard.
              </p>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                <button
                  type="button"
                  onClick={() => openAuthModal('login')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white transition hover:border-slate-500 focus:outline-none focus:ring-2 focus:ring-emerald-400"
                >
                  <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
                  Log in
                </button>
                <button
                  type="button"
                  onClick={() => openAuthModal('signup')}
                  className="rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-300"
                >
                  Sign up as Fan
                </button>
              </div>
            </div>
          ) : user?.role !== 'fan' ? (
            <div
              role="status"
              className="mt-4 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-xs text-amber-200 sm:text-sm"
            >
              Signed in as <strong>{user?.role}</strong>. Only fan accounts can submit over predictions.
            </div>
          ) : predictionsLoading && !predictionsData ? (
            <div className="flex items-center justify-center gap-2 py-8 text-xs text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin text-emerald-400" aria-hidden="true" />
              <span>Loading open overs...</span>
            </div>
          ) : predictionsError ? (
            <div
              role="alert"
              className="mt-4 flex items-center justify-between gap-3 rounded-xl border border-rose-500/40 bg-rose-500/10 p-3.5 text-xs text-rose-200"
            >
              <span>{predictionsError}</span>
              <button
                type="button"
                onClick={() => void fetchMyPredictions()}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 font-semibold text-white hover:bg-slate-800"
              >
                <RefreshCw className="h-3 w-3" aria-hidden="true" />
                Retry
              </button>
            </div>
          ) : !predictionsData?.activeInnings ? (
            <p className="mt-4 text-xs text-slate-400">
              No active innings is currently open for predictions.
            </p>
          ) : (
            <form onSubmit={handleSubmit} className="mt-4 space-y-4">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold uppercase tracking-wide text-slate-300">
                    Open Overs (Innings {predictionsData.activeInnings.number})
                  </span>
                  {predictionsData.lockedOvers.length > 0 && (
                    <span className="text-[11px] text-slate-400">
                      Locked: {predictionsData.lockedOvers.slice(-3).map((o) => `Ov ${o}`).join(', ')}
                    </span>
                  )}
                </div>

                {openOvers.length === 0 ? (
                  <p className="mt-2 rounded-xl border border-slate-800 bg-[#070d1b] px-3.5 py-3 text-xs text-slate-400">
                    All remaining overs in this innings have already started or completed.
                  </p>
                ) : (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {openOvers.map((overNum) => {
                      const alreadyPredicted = predictedOpenOvers.has(overNum)
                      const selected = effectiveSelectedOver === overNum
                      return (
                        <button
                          key={overNum}
                          type="button"
                          disabled={alreadyPredicted}
                          onClick={() => {
                            setChosenOver(overNum)
                            setSubmitError(null)
                            setSubmitSuccess(null)
                          }}
                          className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold tabular-nums transition focus:outline-none focus:ring-2 focus:ring-emerald-400 ${
                            alreadyPredicted
                              ? 'cursor-not-allowed border-emerald-500/30 bg-emerald-500/10 text-emerald-300 opacity-75'
                              : selected
                                ? 'border-emerald-400 bg-emerald-500 text-slate-950 shadow'
                                : 'border-slate-700 bg-[#070d1b] text-slate-200 hover:border-slate-500'
                          }`}
                        >
                          <span>Over {overNum}</span>
                          {alreadyPredicted && (
                            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>

              <div>
                <span className="block text-xs font-semibold uppercase tracking-wide text-slate-300">
                  Runs in Over {effectiveSelectedOver ?? '—'}
                </span>
                <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
                  {BUCKET_OPTIONS.map((option) => {
                    const selected = chosenBucket === option.value
                    return (
                      <button
                        key={option.value}
                        type="button"
                        onClick={() => setChosenBucket(option.value)}
                        className={`rounded-xl border p-3 text-left transition focus:outline-none focus:ring-2 focus:ring-emerald-400 ${
                          selected
                            ? 'border-emerald-400 bg-emerald-500/15 text-white'
                            : 'border-slate-800 bg-[#070d1b] text-slate-300 hover:border-slate-700'
                        }`}
                      >
                        <p className="text-sm font-bold text-white tabular-nums">
                          {option.label}
                        </p>
                        <p className="mt-0.5 text-[11px] text-slate-400">{option.hint}</p>
                      </button>
                    )
                  })}
                </div>
              </div>

              {submitError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" aria-hidden="true" />
                  <span>{submitError}</span>
                </div>
              )}

              {submitSuccess && (
                <div
                  role="status"
                  className="flex items-start gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-200"
                >
                  <CheckCircle2
                    className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400"
                    aria-hidden="true"
                  />
                  <span>{submitSuccess}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={submitting || effectiveSelectedOver === null}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-bold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-emerald-300"
              >
                {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                <span>
                  {effectiveSelectedOver === null
                    ? 'All Open Overs Already Predicted'
                    : submitting
                      ? 'Submitting prediction...'
                      : `Submit Prediction for Over ${effectiveSelectedOver} (${chosenBucket})`}
                </span>
              </button>
            </form>
          )}
        </section>

        {/* My Predictions */}
        {isAuthenticated && (
          <section
            aria-label="My predictions"
            className="rounded-2xl border border-slate-800/90 bg-[#0b1324] overflow-hidden"
          >
            <div className="flex items-center justify-between border-b border-slate-800/80 px-4 py-3">
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-300">
                My Current-Cycle Predictions
              </h2>
              <span className="text-xs text-slate-400 tabular-nums">
                {activePredictions.length} total
              </span>
            </div>

            {activePredictions.length === 0 ? (
              <p className="px-4 py-6 text-center text-xs text-slate-400">
                You have not submitted any predictions in this match cycle yet.
              </p>
            ) : (
              <ul className="divide-y divide-slate-800/70">
                {activePredictions.map((pred) => (
                  <li
                    key={pred.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold text-white tabular-nums">
                          Innings {pred.inningsNumber} • Over {pred.overNumber}
                        </span>
                        <StatusBadge status={pred.status} />
                      </div>
                      <p className="mt-1 text-xs text-slate-400 tabular-nums">
                        Picked: <strong className="text-slate-200">{pred.bucket}</strong>
                        {pred.actualBucket && (
                          <>
                            {' '}
                            • Actual: <strong className="text-white">{pred.actualBucket}</strong>
                          </>
                        )}
                      </p>
                    </div>

                    <div className="text-right tabular-nums">
                      {pred.status === 'settled' && pred.points !== null ? (
                        <span
                          className={`text-sm font-extrabold ${
                            pred.points === 10
                              ? 'text-emerald-300'
                              : pred.points === 3
                                ? 'text-sky-300'
                                : 'text-slate-400'
                          }`}
                        >
                          +{pred.points} pts
                        </span>
                      ) : pred.status === 'cancelled' ? (
                        <span className="text-xs text-slate-500">Unplayed</span>
                      ) : (
                        <span className="text-xs text-slate-500">Awaiting over end</span>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </div>

      {/* Right column: Live Leaderboard */}
      <section
        aria-label="Live cycle leaderboard"
        className="rounded-2xl border border-slate-800/90 bg-[#0b1324] overflow-hidden lg:col-span-5 lg:self-start"
      >
        <div className="flex items-center justify-between border-b border-slate-800/80 px-4 py-3">
          <div className="flex items-center gap-2">
            <Trophy className="h-4 w-4 text-amber-400" aria-hidden="true" />
            <h2 className="text-xs font-bold uppercase tracking-wider text-slate-200">
              Live Leaderboard
            </h2>
          </div>
          {leaderboardCycle !== null && (
            <span className="text-xs text-slate-400 tabular-nums">
              Cycle #{leaderboardCycle}
            </span>
          )}
        </div>

        {leaderboardLoading ? (
          <div className="flex items-center justify-center gap-2 py-10 text-xs text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin text-emerald-400" aria-hidden="true" />
            <span>Loading rankings...</span>
          </div>
        ) : leaderboardError ? (
          <div className="p-4 text-center text-xs text-rose-300">
            <p>{leaderboardError}</p>
            <button
              type="button"
              onClick={() => void fetchLeaderboard()}
              className="mt-2 inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-white hover:bg-slate-800"
            >
              <RefreshCw className="h-3 w-3" aria-hidden="true" />
              Retry
            </button>
          </div>
        ) : leaderboard.length === 0 ? (
          <p className="px-4 py-10 text-center text-xs text-slate-400">
            No settled predictions yet in this cycle. Rankings update automatically after each over.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead>
                <tr className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  <th scope="col" className="px-4 py-2.5">
                    #
                  </th>
                  <th scope="col" className="px-2 py-2.5">
                    Fan
                  </th>
                  <th scope="col" className="px-2 py-2.5 text-right">
                    Exact
                  </th>
                  <th scope="col" className="px-2 py-2.5 text-right">
                    Settled
                  </th>
                  <th scope="col" className="px-4 py-2.5 text-right">
                    Pts
                  </th>
                </tr>
              </thead>
              <tbody>
                {leaderboard.map((entry) => {
                  const isCurrentUser = user?.id === entry.userId
                  return (
                    <tr
                      key={entry.userId}
                      className={`border-t border-slate-800/70 ${
                        isCurrentUser ? 'bg-emerald-500/10' : ''
                      }`}
                    >
                      <td className="px-4 py-2.5 text-xs font-bold text-slate-300 tabular-nums">
                        {entry.rank}
                      </td>
                      <td className="px-2 py-2.5 text-sm font-medium text-white">
                        <span className="truncate">{entry.name}</span>
                        {isCurrentUser && (
                          <span className="ml-1.5 rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-bold uppercase text-emerald-300">
                            You
                          </span>
                        )}
                      </td>
                      <td className="px-2 py-2.5 text-right text-xs text-slate-300 tabular-nums">
                        {entry.correctPredictions}
                      </td>
                      <td className="px-2 py-2.5 text-right text-xs text-slate-400 tabular-nums">
                        {entry.settledPredictions}
                      </td>
                      <td className="px-4 py-2.5 text-right text-sm font-extrabold text-emerald-300 tabular-nums">
                        {entry.totalPoints}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}
