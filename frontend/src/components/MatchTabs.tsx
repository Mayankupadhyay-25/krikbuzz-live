import {
  Activity,
  Bot,
  ClipboardList,
  MessageSquare,
  Trophy,
  type LucideIcon,
} from 'lucide-react'

export type MatchTabId = 'live' | 'scorecard' | 'predictions' | 'chat' | 'ai'

interface TabDefinition {
  id: MatchTabId
  label: string
  icon: LucideIcon
}

const MATCH_TABS: readonly TabDefinition[] = [
  { id: 'live', label: 'Live', icon: Activity },
  { id: 'scorecard', label: 'Scorecard', icon: ClipboardList },
  { id: 'predictions', label: 'Predictions', icon: Trophy },
  { id: 'chat', label: 'Chat', icon: MessageSquare },
  { id: 'ai', label: 'AI', icon: Bot },
]

interface MatchTabsProps {
  activeTab: MatchTabId
  onSelectTab: (tab: MatchTabId) => void
}

export function MatchTabs({ activeTab, onSelectTab }: MatchTabsProps) {
  return (
    <nav aria-label="Match sections" className="overflow-x-auto">
      <div
        role="tablist"
        aria-label="Match view tabs"
        className="inline-flex min-w-full gap-1.5 rounded-2xl border border-slate-800/90 bg-[#0b1324] p-1.5 sm:grid sm:grid-cols-5"
      >
        {MATCH_TABS.map((tab) => {
          const Icon = tab.icon
          const selected = activeTab === tab.id
          return (
            <button
              key={tab.id}
              id={`tab-${tab.id}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={`tabpanel-${tab.id}`}
              onClick={() => onSelectTab(tab.id)}
              className={`inline-flex flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-xl px-3.5 py-2.5 text-xs font-semibold transition focus:outline-none focus:ring-2 focus:ring-emerald-400 sm:text-sm ${
                selected
                  ? 'bg-emerald-500 text-slate-950 shadow-sm'
                  : 'text-slate-300 hover:bg-slate-800/70 hover:text-white'
              }`}
            >
              <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{tab.label}</span>
            </button>
          )
        })}
      </div>
    </nav>
  )
}
