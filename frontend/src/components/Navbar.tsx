import { LogOut, Radio, RefreshCw, Shield, User as UserIcon, Wifi, WifiOff } from 'lucide-react'
import { useAuth } from '../context/authState'
import type { SocketConnectionStatus } from '../hooks/useMatchSocket'
import type { MatchSummary } from '../types/api'

interface NavbarProps {
  matches: MatchSummary[]
  selectedMatchId: string
  onSelectMatch: (matchId: string) => void
  socketStatus: SocketConnectionStatus
  reconnectAttempt: number
  onReconnect: () => void
}

function ConnectionBadge({
  status,
  reconnectAttempt,
  onReconnect,
}: {
  status: SocketConnectionStatus
  reconnectAttempt: number
  onReconnect: () => void
}) {
  if (status === 'connected') {
    return (
      <span
        role="status"
        aria-live="polite"
        className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-xs font-semibold text-emerald-300"
      >
        <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" aria-hidden="true" />
        <Wifi className="h-3.5 w-3.5" aria-hidden="true" />
        <span>Live Stream</span>
      </span>
    )
  }

  if (status === 'reconnecting' || status === 'connecting') {
    return (
      <button
        type="button"
        onClick={onReconnect}
        title="Click to retry live stream immediately"
        className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-xs font-medium text-amber-200 transition hover:bg-amber-500/20 focus:outline-none focus:ring-2 focus:ring-amber-400"
      >
        <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
        <span>
          {status === 'reconnecting'
            ? `Reconnecting${reconnectAttempt > 1 ? ` (${reconnectAttempt})` : ''}...`
            : 'Connecting...'}
        </span>
      </button>
    )
  }

  return (
    <button
      type="button"
      onClick={onReconnect}
      className="inline-flex items-center gap-1.5 rounded-full border border-slate-700 bg-slate-800/90 px-2.5 py-1 text-xs font-medium text-slate-300 transition hover:border-emerald-500/40 hover:text-white focus:outline-none focus:ring-2 focus:ring-emerald-400"
    >
      <WifiOff className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
      <span>Offline • Retry</span>
    </button>
  )
}

export function Navbar({
  matches,
  selectedMatchId,
  onSelectMatch,
  socketStatus,
  reconnectAttempt,
  onReconnect,
}: NavbarProps) {
  const { user, isRestoring, logout, openAuthModal } = useAuth()

  return (
    <header className="sticky top-0 z-30 border-b border-slate-800/90 bg-[#070d1b]/95 backdrop-blur-md">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/15 text-emerald-400 shadow-sm">
            <Radio className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-base font-bold tracking-tight text-white sm:text-lg">
                Krikbuzz Live
              </span>
              <span className="hidden rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-emerald-300 sm:inline-block">
                Match Centre
              </span>
            </div>
            <p className="text-xs text-slate-400 hidden sm:block">
              Real-time ball-by-ball scoreboard &amp; live scorecard
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 sm:gap-3">
          {matches.length > 0 && (
            <div className="flex items-center gap-1.5">
              <label htmlFor="match-selector" className="sr-only">
                Select match
              </label>
              <select
                id="match-selector"
                value={selectedMatchId}
                onChange={(event) => onSelectMatch(event.target.value)}
                className="rounded-lg border border-slate-700/80 bg-[#0d1629] px-2.5 py-1.5 text-xs font-medium text-slate-100 focus:border-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-400/40 sm:text-sm"
              >
                {matches.map((match) => (
                  <option key={match.id} value={match.id}>
                    {match.title} ({match.format})
                  </option>
                ))}
              </select>
            </div>
          )}

          <ConnectionBadge
            status={socketStatus}
            reconnectAttempt={reconnectAttempt}
            onReconnect={onReconnect}
          />

          {isRestoring ? (
            <span className="text-xs text-slate-400 px-2 py-1">Restoring session...</span>
          ) : user ? (
            <div className="flex items-center gap-2 rounded-xl border border-slate-800 bg-[#0c1528] px-2.5 py-1">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-100 sm:text-sm">
                {user.role === 'admin' ? (
                  <Shield className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
                ) : (
                  <UserIcon className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                )}
                <span className="max-w-[120px] truncate">{user.name}</span>
                <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-300">
                  {user.role}
                </span>
              </span>
              <button
                type="button"
                onClick={logout}
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-slate-300 transition hover:bg-slate-800 hover:text-white focus:outline-none focus:ring-2 focus:ring-emerald-400"
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Log out</span>
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => openAuthModal('login')}
                className="rounded-lg border border-slate-700 bg-[#0d1629] px-3 py-1.5 text-xs font-semibold text-slate-200 transition hover:border-slate-500 hover:text-white focus:outline-none focus:ring-2 focus:ring-emerald-400 sm:text-sm"
              >
                Log in
              </button>
              <button
                type="button"
                onClick={() => openAuthModal('signup')}
                className="rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-300 sm:text-sm"
              >
                Sign up
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  )
}
