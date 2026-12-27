import { useState } from 'react'
import type { InningsScorecard, MatchDetail } from '../types/api'
import {
  formatDismissalText,
  formatEconomyRate,
  formatOversNotation,
  formatStrikeRate,
} from '../utils/cricket'

interface ScorecardTabProps {
  match: MatchDetail
}

function InningsCard({ innings }: { innings: InningsScorecard }) {
  const batted = innings.batting.filter(
    (b) => b.ballsFaced > 0 || b.runs > 0 || b.isOut,
  )
  const yetToBat = innings.batting.filter(
    (b) => b.ballsFaced === 0 && b.runs === 0 && !b.isOut,
  )

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-800/90 bg-[#0b1324] px-4 py-3.5">
        <div>
          <h3 className="text-base font-bold text-white">
            {innings.battingTeam} — Innings {innings.inningsNumber}
          </h3>
          <p className="text-xs text-slate-400">
            vs {innings.bowlingTeam} • {innings.status.replace('_', ' ')}
            {innings.targetRuns !== null ? ` • Target ${innings.targetRuns}` : ''}
          </p>
        </div>
        <div className="text-right tabular-nums">
          <p className="text-xl font-extrabold text-white">
            {innings.totalRuns}/{innings.wickets}
          </p>
          <p className="text-xs text-slate-400">
            {innings.oversNotation} / {innings.maxOvers} ov • CRR{' '}
            {innings.currentRunRate.toFixed(2)}
          </p>
        </div>
      </div>

      {/* Batting scorecard */}
      <section
        aria-label={`${innings.battingTeam} batting scorecard`}
        className="rounded-2xl border border-slate-800/90 bg-[#0b1324] overflow-hidden"
      >
        <div className="border-b border-slate-800/80 px-4 py-2.5">
          <h4 className="text-xs font-bold uppercase tracking-wider text-slate-300">
            Batting
          </h4>
        </div>

        {batted.length === 0 ? (
          <p className="px-4 py-5 text-xs text-slate-400">
            No deliveries faced yet in this innings.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead>
                <tr className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  <th scope="col" className="px-4 py-2">
                    Batter
                  </th>
                  <th scope="col" className="px-2 py-2">
                    Status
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
                  <th scope="col" className="px-4 py-2 text-right">
                    SR
                  </th>
                </tr>
              </thead>
              <tbody>
                {batted.map((batter) => (
                  <tr key={batter.playerId} className="border-t border-slate-800/70">
                    <td className="px-4 py-2.5 text-sm font-medium text-white">
                      {batter.playerName}
                    </td>
                    <td
                      className={`px-2 py-2.5 text-xs capitalize ${
                        batter.isOut ? 'text-slate-400' : 'text-emerald-300 font-medium'
                      }`}
                    >
                      {formatDismissalText(batter.isOut, batter.dismissalType)}
                    </td>
                    <td className="px-2 py-2.5 text-right text-sm font-bold text-white tabular-nums">
                      {batter.runs}
                    </td>
                    <td className="px-2 py-2.5 text-right text-xs text-slate-300 tabular-nums sm:text-sm">
                      {batter.ballsFaced}
                    </td>
                    <td className="px-2 py-2.5 text-right text-xs text-slate-300 tabular-nums sm:text-sm">
                      {batter.fours}
                    </td>
                    <td className="px-2 py-2.5 text-right text-xs text-slate-300 tabular-nums sm:text-sm">
                      {batter.sixes}
                    </td>
                    <td className="px-4 py-2.5 text-right text-xs text-emerald-300 tabular-nums sm:text-sm">
                      {formatStrikeRate(batter.runs, batter.ballsFaced)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {yetToBat.length > 0 && (
          <div className="border-t border-slate-800/80 px-4 py-3 text-xs text-slate-400">
            <span className="font-semibold text-slate-300">Yet to bat: </span>
            {yetToBat.map((player) => player.playerName).join(', ')}
          </div>
        )}
      </section>

      {/* Bowling scorecard */}
      <section
        aria-label={`${innings.bowlingTeam} bowling scorecard`}
        className="rounded-2xl border border-slate-800/90 bg-[#0b1324] overflow-hidden"
      >
        <div className="border-b border-slate-800/80 px-4 py-2.5">
          <h4 className="text-xs font-bold uppercase tracking-wider text-slate-300">
            Bowling ({innings.bowlingTeam})
          </h4>
        </div>

        {innings.bowling.length === 0 ? (
          <p className="px-4 py-5 text-xs text-slate-400">
            No overs bowled yet in this innings.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead>
                <tr className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  <th scope="col" className="px-4 py-2">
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
                  <th scope="col" className="px-2 py-2 text-right">
                    Econ
                  </th>
                  <th scope="col" className="px-2 py-2 text-right">
                    WD
                  </th>
                  <th scope="col" className="px-4 py-2 text-right">
                    NB
                  </th>
                </tr>
              </thead>
              <tbody>
                {innings.bowling.map((bowler) => (
                  <tr key={bowler.playerId} className="border-t border-slate-800/70">
                    <td className="px-4 py-2.5 text-sm font-medium text-white">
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
                    <td className="px-2 py-2.5 text-right text-xs text-slate-300 tabular-nums sm:text-sm">
                      {formatEconomyRate(bowler.runsConceded, bowler.legalDeliveries)}
                    </td>
                    <td className="px-2 py-2.5 text-right text-xs text-slate-400 tabular-nums sm:text-sm">
                      {bowler.wides}
                    </td>
                    <td className="px-4 py-2.5 text-right text-xs text-slate-400 tabular-nums sm:text-sm">
                      {bowler.noBalls}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}

export function ScorecardTab({ match }: ScorecardTabProps) {
  const inningsList = match.scorecard.innings
  const currentCycleId = match.currentCycle?.id ?? null
  const defaultInningsNumber =
    match.currentInnings?.number ?? inningsList[inningsList.length - 1]?.inningsNumber ?? 1
  const [selection, setSelection] = useState<{
    cycleId: string | null
    inningsNumber: 1 | 2
  } | null>(null)

  const selectedInnings =
    selection && selection.cycleId === currentCycleId
      ? selection.inningsNumber
      : defaultInningsNumber

  if (inningsList.length === 0) {
    return (
      <div className="rounded-2xl border border-slate-800 bg-[#0b1324] p-8 text-center text-sm text-slate-400">
        Scorecard data is not yet available for this match cycle.
      </div>
    )
  }

  const visibleInnings =
    inningsList.find((item) => item.inningsNumber === selectedInnings) ?? inningsList[0]!

  return (
    <div className="space-y-4">
      {inningsList.length > 1 && (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Innings selector">
          {inningsList.map((innings) => (
            <button
              key={innings.id}
              type="button"
              onClick={() =>
                setSelection({
                  cycleId: currentCycleId,
                  inningsNumber: innings.inningsNumber,
                })
              }
              className={`rounded-xl border px-3.5 py-2 text-xs font-semibold transition focus:outline-none focus:ring-2 focus:ring-emerald-400 sm:text-sm ${
                visibleInnings.inningsNumber === innings.inningsNumber
                  ? 'border-emerald-400/60 bg-emerald-500/15 text-emerald-200'
                  : 'border-slate-800 bg-[#0b1324] text-slate-300 hover:border-slate-700 hover:text-white'
              }`}
            >
              Innings {innings.inningsNumber}: {innings.battingTeam} ({innings.totalRuns}/
              {innings.wickets})
            </button>
          ))}
        </div>
      )}

      <InningsCard innings={visibleInnings} />
    </div>
  )
}
