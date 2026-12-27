import { Flame, RefreshCw, Target, Trophy } from 'lucide-react'
import type { MatchDetail } from '../types/api'
import { formatRequiredRate } from '../utils/cricket'

interface ScoreboardHeroProps {
  match: MatchDetail
  isRefreshing: boolean
}

export function ScoreboardHero({ match, isRefreshing }: ScoreboardHeroProps) {
  const { currentInnings, currentCycle, score, targetRuns, recentResult } = match
  const chase =
    currentInnings && score
      ? formatRequiredRate(
          targetRuns,
          score.totalRuns,
          score.legalBalls,
          currentInnings.maxOvers,
        )
      : null

  return (
    <section
      aria-label="Live match scoreboard"
      className="rounded-2xl border border-slate-800/90 bg-gradient-to-br from-[#0c162b] via-[#091224] to-[#070d1b] p-4 shadow-xl sm:p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-0.5 text-xs font-bold uppercase tracking-wider text-emerald-300">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" aria-hidden="true" />
            {match.status === 'live' ? 'Live' : match.status}
          </span>
          <span className="rounded-md border border-slate-700/80 bg-slate-900/90 px-2 py-0.5 text-xs font-semibold text-slate-300">
            {match.format}
          </span>
          {currentCycle && (
            <span className="rounded-md border border-slate-800 bg-slate-900/70 px-2 py-0.5 text-xs font-medium text-slate-400">
              Cycle #{currentCycle.number}
            </span>
          )}
          {currentInnings?.isFreeHit && (
            <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/50 bg-amber-500/15 px-2.5 py-0.5 text-xs font-bold uppercase tracking-wide text-amber-300">
              <Flame className="h-3.5 w-3.5" aria-hidden="true" />
              Free Hit
            </span>
          )}
        </div>

        <div className="flex items-center gap-3 text-xs text-slate-400">
          {isRefreshing && (
            <span className="inline-flex items-center gap-1 text-emerald-300" role="status">
              <RefreshCw className="h-3 w-3 animate-spin" aria-hidden="true" />
              Syncing
            </span>
          )}
          <span className="tabular-nums">Seq #{match.lastSequenceNumber}</span>
        </div>
      </div>

      <div className="mt-4 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            {match.title}
          </p>
          {currentInnings ? (
            <div className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h1 className="text-2xl font-bold tracking-tight text-white sm:text-3xl">
                {currentInnings.battingTeam}
              </h1>
              <span className="text-xs font-medium text-slate-400 sm:text-sm">
                vs {currentInnings.bowlingTeam} • Innings {currentInnings.number}
              </span>
            </div>
          ) : (
            <h1 className="mt-1 text-2xl font-bold tracking-tight text-white sm:text-3xl">
              {match.title}
            </h1>
          )}
        </div>

        {score && currentInnings ? (
          <div className="flex flex-wrap items-baseline gap-4 sm:text-right">
            <div>
              <p
                className="text-4xl font-extrabold tracking-tight text-white tabular-nums sm:text-5xl"
                aria-label={`Score ${score.totalRuns} for ${score.wickets}`}
              >
                {score.totalRuns}/{score.wickets}
              </p>
              <p className="mt-1 text-xs font-medium text-slate-300 tabular-nums sm:text-sm">
                {score.oversNotation} / {currentInnings.maxOvers} overs
              </p>
            </div>

            <div className="flex gap-3 rounded-xl border border-slate-800/90 bg-[#070d1b]/90 px-3.5 py-2">
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  CRR
                </p>
                <p className="text-sm font-bold text-emerald-300 tabular-nums sm:text-base">
                  {score.currentRunRate.toFixed(2)}
                </p>
              </div>
              {targetRuns !== null && (
                <div className="border-l border-slate-800 pl-3">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    Target
                  </p>
                  <p className="text-sm font-bold text-white tabular-nums sm:text-base">
                    {targetRuns}
                  </p>
                </div>
              )}
            </div>
          </div>
        ) : (
          <p className="text-sm text-slate-400">Waiting for first delivery...</p>
        )}
      </div>

      {(chase || recentResult?.resultSummary) && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800/80 bg-[#070d1b]/70 px-3.5 py-2.5 text-xs sm:text-sm">
          {chase ? (
            <p className="inline-flex items-center gap-2 font-medium text-emerald-200 tabular-nums">
              <Target className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
              {chase.runsNeeded === 0 ? (
                <span>Target reached!</span>
              ) : (
                <span>
                  Need <strong>{chase.runsNeeded}</strong> run
                  {chase.runsNeeded === 1 ? '' : 's'} from{' '}
                  <strong>{chase.ballsRemaining}</strong> ball
                  {chase.ballsRemaining === 1 ? '' : 's'}
                  {chase.requiredRunRate !== null && ` • RRR ${chase.requiredRunRate}`}
                </span>
              )}
            </p>
          ) : (
            <span className="text-slate-400">First innings in progress</span>
          )}

          {recentResult?.resultSummary && (
            <p className="inline-flex items-center gap-1.5 text-slate-300">
              <Trophy className="h-3.5 w-3.5 shrink-0 text-amber-400" aria-hidden="true" />
              <span>
                Cycle #{recentResult.cycleNumber}: {recentResult.resultSummary}
              </span>
            </p>
          )}
        </div>
      )}
    </section>
  )
}
