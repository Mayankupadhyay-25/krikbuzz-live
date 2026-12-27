import { Bot, Sparkles } from 'lucide-react'
import type {
  BatsmanStats,
  MatchDetail,
  SerializedBallEvent,
} from '../types/api'
import {
  formatBallBadge,
  formatBallHeadline,
  formatEconomyRate,
  formatOversNotation,
  formatStrikeRate,
  type BallTone,
} from '../utils/cricket'

interface LiveTabProps {
  match: MatchDetail
  balls: SerializedBallEvent[]
}

const TONE_CLASSES: Record<BallTone, string> = {
  wicket: 'border-rose-500/50 bg-rose-500/20 text-rose-200',
  boundary: 'border-emerald-400/60 bg-emerald-500/20 text-emerald-200',
  extra: 'border-amber-400/50 bg-amber-500/15 text-amber-200',
  dot: 'border-slate-700 bg-slate-800/80 text-slate-300',
  run: 'border-sky-500/40 bg-sky-500/15 text-sky-200',
}

function BatsmanRow({
  batsman,
  onStrike,
}: {
  batsman: BatsmanStats | null
  onStrike: boolean
}) {
  if (!batsman) {
    return (
      <tr className="border-t border-slate-800/70">
        <td colSpan={6} className="px-3 py-3 text-xs text-slate-500">
          Waiting for batter...
        </td>
      </tr>
    )
  }

  return (
    <tr className="border-t border-slate-800/70">
      <td className="px-3 py-2.5 text-sm font-medium text-white">
        <span className="inline-flex items-center gap-1.5">
          {onStrike && (
            <span
              className="h-2 w-2 rounded-full bg-emerald-400"
              title="On strike"
              aria-label="On strike"
            />
          )}
          <span>
            {batsman.playerName}
            {onStrike ? '*' : ''}
          </span>
        </span>
      </td>
      <td className="px-2 py-2.5 text-right text-sm font-bold text-white tabular-nums">
        {batsman.runs}
      </td>
      <td className="px-2 py-2.5 text-right text-xs text-slate-300 tabular-nums sm:text-sm">
        {batsman.ballsFaced}
      </td>
      <td className="px-2 py-2.5 text-right text-xs text-slate-300 tabular-nums sm:text-sm">
        {batsman.fours}
      </td>
      <td className="px-2 py-2.5 text-right text-xs text-slate-300 tabular-nums sm:text-sm">
        {batsman.sixes}
      </td>
      <td className="px-3 py-2.5 text-right text-xs text-emerald-300 tabular-nums sm:text-sm">
        {formatStrikeRate(batsman.runs, batsman.ballsFaced)}
      </td>
    </tr>
  )
}

export function LiveTab({ match, balls }: LiveTabProps) {
  const currentCycleNumber = match.currentCycle?.number
  const currentInningsBalls = balls.filter(
    (ball) =>
      (currentCycleNumber === undefined || ball.cycle.number === currentCycleNumber) &&
      (!match.currentInnings || ball.innings.id === match.currentInnings.id),
  )

  const recentStrip = currentInningsBalls.slice(-12)
  const timelineBalls = [...balls].reverse().slice(0, 25)
  const { striker, nonStriker } = match.activeBatsmen
  const bowler = match.currentBowler

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Active batters */}
        <section
          aria-label="Active batsmen"
          className="rounded-2xl border border-slate-800/90 bg-[#0b1324] overflow-hidden lg:col-span-7"
        >
          <div className="flex items-center justify-between border-b border-slate-800/80 px-4 py-3">
            <h2 className="text-xs font-bold uppercase tracking-wider text-slate-300">
              At The Crease
            </h2>
            {match.currentInnings && (
              <span className="text-xs text-slate-400">
                {match.currentInnings.battingTeam}
              </span>
            )}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead>
                <tr className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  <th scope="col" className="px-3 py-2">
                    Batter
                  </th>
                  <th scope="col" className="px-2 py-2 text-right">
                    R
                  </th>
                  <th scope="col" className="px-2 py-2 text-right">
                    B
                  </th>
                  <th scope="col" className="px-2 py-2 text-right">
                    4s
                  </th>
                  <th scope="col" className="px-2 py-2 text-right">
                    6s
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">
                    SR
                  </th>
                </tr>
              </thead>
              <tbody>
                <BatsmanRow batsman={striker} onStrike />
                <BatsmanRow batsman={nonStriker} onStrike={false} />
              </tbody>
            </table>
          </div>
        </section>

        {/* Active bowler & current over */}
        <section
          aria-label="Current bowler"
          className="rounded-2xl border border-slate-800/90 bg-[#0b1324] overflow-hidden lg:col-span-5"
        >
          <div className="flex items-center justify-between border-b border-slate-800/80 px-4 py-3">
            <h2 className="text-xs font-bold uppercase tracking-wider text-slate-300">
              Current Bowler
            </h2>
            {match.currentOver && (
              <span className="text-xs text-emerald-300 tabular-nums">
                Over {match.currentOver.number} • {match.currentOver.totalRuns} runs
              </span>
            )}
          </div>

          {bowler ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left">
                <thead>
                  <tr className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    <th scope="col" className="px-3 py-2">
                      Bowler
                    </th>
                    <th scope="col" className="px-2 py-2 text-right">
                      O
                    </th>
                    <th scope="col" className="px-2 py-2 text-right">
                      R
                    </th>
                    <th scope="col" className="px-2 py-2 text-right">
                      W
                    </th>
                    <th scope="col" className="px-3 py-2 text-right">
                      Econ
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <tr className="border-t border-slate-800/70">
                    <td className="px-3 py-2.5 text-sm font-medium text-white">
                      {bowler.playerName}
                    </td>
                    <td className="px-2 py-2.5 text-right text-xs text-slate-300 tabular-nums sm:text-sm">
                      {formatOversNotation(bowler.legalDeliveries)}
                    </td>
                    <td className="px-2 py-2.5 text-right text-xs text-slate-300 tabular-nums sm:text-sm">
                      {bowler.runsConceded}
                    </td>
                    <td className="px-2 py-2.5 text-right text-sm font-bold text-emerald-300 tabular-nums">
                      {bowler.wickets}
                    </td>
                    <td className="px-3 py-2.5 text-right text-xs text-slate-300 tabular-nums sm:text-sm">
                      {formatEconomyRate(bowler.runsConceded, bowler.legalDeliveries)}
                    </td>
                  </tr>
                </tbody>
              </table>
              {(bowler.wides > 0 || bowler.noBalls > 0) && (
                <p className="border-t border-slate-800/70 px-3 py-2 text-xs text-slate-400 tabular-nums">
                  Extras conceded: {bowler.wides} WD, {bowler.noBalls} NB
                </p>
              )}
            </div>
          ) : (
            <p className="px-4 py-6 text-xs text-slate-400">
              Bowler stats will appear once deliveries begin in this over.
            </p>
          )}
        </section>
      </div>

      {/* Recent deliveries strip */}
      <section
        aria-label="Recent deliveries"
        className="rounded-2xl border border-slate-800/90 bg-[#0b1324] p-4"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xs font-bold uppercase tracking-wider text-slate-300">
            Recent Deliveries
          </h2>
          <span className="text-xs text-slate-400 tabular-nums">
            Last {recentStrip.length} ball{recentStrip.length === 1 ? '' : 's'}
          </span>
        </div>

        {recentStrip.length > 0 ? (
          <div className="mt-3 flex flex-wrap gap-2">
            {recentStrip.map((ball) => {
              const badge = formatBallBadge(ball.delivery.outcome)
              return (
                <div
                  key={ball.seq}
                  aria-label={`Over ${ball.delivery.overNumber - 1}.${ball.delivery.deliveryNumber}: ${badge.ariaLabel}`}
                  className={`flex h-9 min-w-[2.25rem] items-center justify-center rounded-lg border px-2 text-xs font-bold tabular-nums ${TONE_CLASSES[badge.tone]}`}
                >
                  {badge.label}
                </div>
              )
            })}
          </div>
        ) : (
          <p className="mt-3 text-xs text-slate-400">
            No deliveries bowled yet in this innings.
          </p>
        )}
      </section>

      {/* Ball-by-ball commentary feed */}
      <section
        aria-label="Ball by ball feed"
        className="rounded-2xl border border-slate-800/90 bg-[#0b1324] overflow-hidden"
      >
        <div className="flex items-center justify-between border-b border-slate-800/80 px-4 py-3">
          <h2 className="text-xs font-bold uppercase tracking-wider text-slate-300">
            Ball-by-Ball Updates
          </h2>
          <span className="text-xs text-slate-400">Newest first</span>
        </div>

        {timelineBalls.length === 0 ? (
          <p className="px-4 py-8 text-center text-sm text-slate-400">
            No deliveries recorded yet. Live balls will stream here automatically.
          </p>
        ) : (
          <ul className="divide-y divide-slate-800/70">
            {timelineBalls.map((ball) => {
              const badge = formatBallBadge(ball.delivery.outcome)
              const { commentary, commentaryStatus } = ball.delivery
              return (
                <li key={ball.seq} className="px-4 py-3.5 transition hover:bg-slate-900/40">
                  <div className="flex items-start gap-3">
                    <span
                      className={`mt-0.5 flex h-8 min-w-[2.25rem] shrink-0 items-center justify-center rounded-lg border px-1.5 text-xs font-bold tabular-nums ${TONE_CLASSES[badge.tone]}`}
                    >
                      {badge.label}
                    </span>

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-xs font-semibold text-white sm:text-sm">
                          {formatBallHeadline(ball)}
                        </p>
                        <span className="text-xs font-medium text-slate-400 tabular-nums">
                          {ball.innings.battingTeam} {ball.score.totalRuns}/{ball.score.wickets} • Seq #{ball.seq}
                        </span>
                      </div>

                      <div className="mt-1.5 flex items-start gap-1.5 text-xs text-slate-300 sm:text-sm">
                        {commentaryStatus === 'completed' && commentary ? (
                          <>
                            <Sparkles
                              className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400"
                              aria-hidden="true"
                            />
                            <p>{commentary}</p>
                          </>
                        ) : commentaryStatus === 'failed' && commentary ? (
                          <>
                            <Bot
                              className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400"
                              aria-hidden="true"
                            />
                            <p className="text-slate-400">{commentary}</p>
                          </>
                        ) : (
                          <p className="italic text-slate-500">Generating commentary...</p>
                        )}
                      </div>
                    </div>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </section>
    </div>
  )
}
