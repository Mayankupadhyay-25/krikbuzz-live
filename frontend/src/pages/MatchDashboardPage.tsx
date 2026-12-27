import { AlertCircle, Loader2, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { AiTab } from '../components/AiTab'
import { ChatTab } from '../components/ChatTab'
import { LiveTab } from '../components/LiveTab'
import { MatchTabs, type MatchTabId } from '../components/MatchTabs'
import { Navbar } from '../components/Navbar'
import { PredictionsTab } from '../components/PredictionsTab'
import { ScoreboardHero } from '../components/ScoreboardHero'
import { ScorecardTab } from '../components/ScorecardTab'
import { useLiveMatch } from '../hooks/useLiveMatch'

export function MatchDashboardPage() {
  const { matchId } = useParams<{ matchId?: string }>()
  const navigate = useNavigate()
  const selectedMatchId = matchId?.trim() || 'demo'
  const [activeTab, setActiveTab] = useState<MatchTabId>('live')

  const {
    matches,
    matchDetail,
    balls,
    isLoading,
    isRefreshing,
    error,
    socketStatus,
    reconnectAttempt,
    reconnectEpoch,
    subscribeMatchEvents,
    refreshMatch,
    reconnectSocket,
  } = useLiveMatch(selectedMatchId)

  const handleSelectMatch = (nextId: string) => {
    navigate(nextId === 'demo' ? '/' : `/matches/${encodeURIComponent(nextId)}`)
  }

  return (
    <div className="min-h-screen bg-[#060b16] text-slate-100">
      <Navbar
        matches={matches}
        selectedMatchId={selectedMatchId}
        onSelectMatch={handleSelectMatch}
        socketStatus={socketStatus}
        reconnectAttempt={reconnectAttempt}
        onReconnect={reconnectSocket}
      />

      <main className="mx-auto max-w-6xl space-y-5 px-4 py-5 sm:px-6 sm:py-6">
        {isLoading ? (
          <div
            role="status"
            aria-live="polite"
            className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-slate-800 bg-[#0b1324] py-16 text-slate-300"
          >
            <Loader2 className="h-7 w-7 animate-spin text-emerald-400" aria-hidden="true" />
            <p className="text-sm font-medium">Loading live match centre...</p>
          </div>
        ) : error ? (
          <div
            role="alert"
            className="rounded-2xl border border-rose-500/40 bg-rose-500/10 p-6 text-center"
          >
            <AlertCircle
              className="mx-auto h-7 w-7 text-rose-400"
              aria-hidden="true"
            />
            <h1 className="mt-3 text-base font-bold text-white">
              Unable to load match data
            </h1>
            <p className="mt-1 text-sm text-rose-200">{error}</p>
            <button
              type="button"
              onClick={refreshMatch}
              className="mt-4 inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-900 px-4 py-2 text-xs font-semibold text-white transition hover:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-400"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Retry</span>
            </button>
          </div>
        ) : !matchDetail ? (
          <div className="rounded-2xl border border-slate-800 bg-[#0b1324] p-8 text-center text-sm text-slate-400">
            No match found for ID &ldquo;{selectedMatchId}&rdquo;.
          </div>
        ) : (
          <>
            <ScoreboardHero match={matchDetail} isRefreshing={isRefreshing} />

            <MatchTabs activeTab={activeTab} onSelectTab={setActiveTab} />

            <div
              role="tabpanel"
              id={`tabpanel-${activeTab}`}
              aria-labelledby={`tab-${activeTab}`}
            >
              {activeTab === 'live' && <LiveTab match={matchDetail} balls={balls} />}
              {activeTab === 'scorecard' && <ScorecardTab match={matchDetail} />}
              {activeTab === 'predictions' && (
                <PredictionsTab
                  match={matchDetail}
                  reconnectEpoch={reconnectEpoch}
                  subscribeMatchEvents={subscribeMatchEvents}
                />
              )}
              {activeTab === 'chat' && (
                <ChatTab
                  match={matchDetail}
                  reconnectEpoch={reconnectEpoch}
                  subscribeMatchEvents={subscribeMatchEvents}
                />
              )}
              {activeTab === 'ai' && <AiTab match={matchDetail} />}
            </div>
          </>
        )}
      </main>
    </div>
  )
}
