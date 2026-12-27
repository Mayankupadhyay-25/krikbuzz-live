import {
  AlertCircle,
  Loader2,
  LogIn,
  MessageSquare,
  RefreshCw,
  Send,
  ShieldAlert,
} from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { useAuth } from '../context/authState'
import {
  ApiError,
  getChatHistoryRequest,
  postChatMessageRequest,
} from '../services/api'
import type { ChatMessagePayload, MatchDetail, MatchLiveEvent } from '../types/api'

const CHAT_MAX_LENGTH = 500
const MAX_RETAINED_MESSAGES = 100

interface ChatTabProps {
  match: MatchDetail
  reconnectEpoch: number
  subscribeMatchEvents: (listener: (event: MatchLiveEvent) => void) => () => void
}

function mergeChatMessages(
  existing: readonly ChatMessagePayload[],
  incoming: readonly ChatMessagePayload[],
): ChatMessagePayload[] {
  const byId = new Map<string, ChatMessagePayload>()
  for (const item of existing) {
    byId.set(item.id, item)
  }
  for (const item of incoming) {
    byId.set(item.id, item)
  }

  return Array.from(byId.values())
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp) || a.id.localeCompare(b.id))
    .slice(-MAX_RETAINED_MESSAGES)
}

function formatMessageTime(isoTimestamp: string): string {
  const date = new Date(isoTimestamp)
  if (Number.isNaN(date.getTime())) {
    return ''
  }
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

export function ChatTab({
  match,
  reconnectEpoch,
  subscribeMatchEvents,
}: ChatTabProps) {
  const { user, token, isAuthenticated, openAuthModal, logout } = useAuth()
  const inputId = useId()

  const [messagesState, setMessagesState] = useState<{
    matchId: string
    items: ChatMessagePayload[]
    loaded: boolean
    error: string | null
  }>({
    matchId: match.id,
    items: [],
    loaded: false,
    error: null,
  })

  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState<{
    kind: 'moderation' | 'rate_limit' | 'unavailable' | 'general'
    message: string
  } | null>(null)

  const listEndRef = useRef<HTMLDivElement | null>(null)

  const isCurrentMatch = messagesState.matchId === match.id
  const messages = isCurrentMatch ? messagesState.items : []
  const loadingHistory = !isCurrentMatch || !messagesState.loaded
  const historyError = isCurrentMatch ? messagesState.error : null

  const loadHistory = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const res = await getChatHistoryRequest(match.id, 50, signal)
        if (signal?.aborted) {
          return
        }
        setMessagesState((prev) => ({
          matchId: match.id,
          items:
            prev.matchId === match.id
              ? mergeChatMessages(prev.items, res.messages)
              : mergeChatMessages([], res.messages),
          loaded: true,
          error: null,
        }))
      } catch (error: unknown) {
        if (signal?.aborted || (error instanceof DOMException && error.name === 'AbortError')) {
          return
        }
        setMessagesState((prev) => ({
          matchId: match.id,
          items: prev.matchId === match.id ? prev.items : [],
          loaded: true,
          error: error instanceof Error ? error.message : 'Unable to load chat history',
        }))
      }
    },
    [match.id],
  )

  useEffect(() => {
    const controller = new AbortController()
    getChatHistoryRequest(match.id, 50, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) {
          return
        }
        setMessagesState((prev) => ({
          matchId: match.id,
          items:
            prev.matchId === match.id
              ? mergeChatMessages(prev.items, res.messages)
              : mergeChatMessages([], res.messages),
          loaded: true,
          error: null,
        }))
      })
      .catch((error: unknown) => {
        if (
          controller.signal.aborted ||
          (error instanceof DOMException && error.name === 'AbortError')
        ) {
          return
        }
        setMessagesState((prev) => ({
          matchId: match.id,
          items: prev.matchId === match.id ? prev.items : [],
          loaded: true,
          error: error instanceof Error ? error.message : 'Unable to load chat history',
        }))
      })
    return () => {
      controller.abort()
    }
  }, [match.id, reconnectEpoch])

  useEffect(() => {
    return subscribeMatchEvents((event) => {
      if (event.type === 'chat' && event.matchId === match.id) {
        setMessagesState((prev) => ({
          matchId: match.id,
          items:
            prev.matchId === match.id
              ? mergeChatMessages(prev.items, [event.message])
              : [event.message],
          loaded: true,
          error: prev.matchId === match.id ? prev.error : null,
        }))
      }
    })
  }, [subscribeMatchEvents, match.id])

  useEffect(() => {
    listEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }, [messages.length])

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (sending || !token) {
      return
    }

    const trimmed = draft.trim()
    if (trimmed.length === 0) {
      setSendError({
        kind: 'general',
        message: 'Please enter a message before sending.',
      })
      return
    }
    if (trimmed.length > CHAT_MAX_LENGTH) {
      setSendError({
        kind: 'general',
        message: `Message must be at most ${CHAT_MAX_LENGTH} characters.`,
      })
      return
    }

    setSending(true)
    setSendError(null)

    try {
      const response = await postChatMessageRequest(match.id, trimmed, token)
      setMessagesState((prev) => ({
        matchId: match.id,
        items:
          prev.matchId === match.id
            ? mergeChatMessages(prev.items, [response.message])
            : [response.message],
        loaded: true,
        error: null,
      }))
      setDraft('')
    } catch (error: unknown) {
      if (error instanceof ApiError) {
        if (error.status === 401) {
          logout()
          openAuthModal('login')
          return
        }
        if (error.status === 422) {
          setSendError({
            kind: 'moderation',
            message: `Message blocked by moderation: ${error.message}`,
          })
          return
        }
        if (error.status === 429) {
          setSendError({
            kind: 'rate_limit',
            message: `${error.message} (max 5 messages per 10 seconds).`,
          })
          return
        }
        if (error.status === 503) {
          setSendError({
            kind: 'unavailable',
            message: `${error.message}. Messages are not sent when moderation is offline.`,
          })
          return
        }
        setSendError({ kind: 'general', message: error.message })
        return
      }

      setSendError({
        kind: 'general',
        message: 'Unable to send message. Please try again.',
      })
    } finally {
      setSending(false)
    }
  }

  return (
    <section
      aria-label="Live fan chat"
      className="flex flex-col rounded-2xl border border-slate-800/90 bg-[#0b1324] overflow-hidden"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 px-4 py-3">
        <div className="flex items-center gap-2">
          <MessageSquare className="h-4 w-4 text-emerald-400" aria-hidden="true" />
          <h2 className="text-xs font-bold uppercase tracking-wider text-slate-200">
            Fan Chat Room
          </h2>
        </div>
        <span className="text-[11px] text-slate-400">
          AI-moderated • Max 5 msgs / 10s
        </span>
      </div>

      {/* Chat history stream */}
      <div
        role="log"
        aria-live="polite"
        aria-label="Chat messages"
        className="h-80 overflow-y-auto px-4 py-3 space-y-3 sm:h-96"
      >
        {loadingHistory ? (
          <div className="flex h-full items-center justify-center gap-2 text-xs text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin text-emerald-400" aria-hidden="true" />
            <span>Loading recent fan messages...</span>
          </div>
        ) : historyError ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-xs text-rose-300">
            <p>{historyError}</p>
            <button
              type="button"
              onClick={() => void loadHistory()}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-white hover:bg-slate-800"
            >
              <RefreshCw className="h-3 w-3" aria-hidden="true" />
              Retry
            </button>
          </div>
        ) : messages.length === 0 ? (
          <div className="flex h-full items-center justify-center text-center text-xs text-slate-400">
            No fan messages yet for {match.title}. Be the first to cheer on your team!
          </div>
        ) : (
          messages.map((msg) => {
            const isSelf = user?.id === msg.userId
            return (
              <div
                key={msg.id}
                className={`rounded-xl border px-3.5 py-2.5 ${
                  isSelf
                    ? 'border-emerald-500/35 bg-emerald-500/10'
                    : 'border-slate-800 bg-[#070d1b]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-emerald-300">
                    {msg.senderName}
                    {isSelf ? ' (You)' : ''}
                  </span>
                  <span className="text-[11px] text-slate-500 tabular-nums">
                    {formatMessageTime(msg.timestamp)}
                  </span>
                </div>
                <p className="mt-1 whitespace-pre-wrap break-words text-sm text-slate-100">
                  {msg.text}
                </p>
              </div>
            )
          })
        )}
        <div ref={listEndRef} />
      </div>

      {/* Composer */}
      <div className="border-t border-slate-800/80 bg-[#070d1b]/90 p-4">
        {!isAuthenticated ? (
          <div className="flex flex-col items-center justify-between gap-3 rounded-xl border border-slate-800 bg-[#0b1324] px-4 py-3 text-center sm:flex-row sm:text-left">
            <p className="text-xs text-slate-300">
              Sign in as a fan to post messages in live match chat.
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => openAuthModal('login')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:border-slate-500 focus:outline-none focus:ring-2 focus:ring-emerald-400"
              >
                <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
                Log in
              </button>
              <button
                type="button"
                onClick={() => openAuthModal('signup')}
                className="rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-300"
              >
                Sign up
              </button>
            </div>
          </div>
        ) : user?.role !== 'fan' ? (
          <p className="text-xs text-amber-200">
            Signed in as <strong>{user?.role}</strong>. Only fan accounts can post chat messages.
          </p>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-2.5">
            {sendError && (
              <div
                role="alert"
                className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-xs ${
                  sendError.kind === 'moderation'
                    ? 'border-amber-500/40 bg-amber-500/10 text-amber-200'
                    : 'border-rose-500/40 bg-rose-500/10 text-rose-200'
                }`}
              >
                {sendError.kind === 'moderation' ? (
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
                ) : (
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" aria-hidden="true" />
                )}
                <span>{sendError.message}</span>
              </div>
            )}

            <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
              <div className="flex-1">
                <label htmlFor={inputId} className="sr-only">
                  Chat message
                </label>
                <input
                  id={inputId}
                  type="text"
                  value={draft}
                  maxLength={CHAT_MAX_LENGTH}
                  onChange={(event) => setDraft(event.target.value)}
                  placeholder="Share your thoughts on the match..."
                  className="w-full rounded-xl border border-slate-700 bg-[#0b1324] px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-400/30"
                />
              </div>

              <button
                type="submit"
                disabled={sending || draft.trim().length === 0}
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-bold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-emerald-300"
              >
                {sending ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Send className="h-4 w-4" aria-hidden="true" />
                )}
                <span>{sending ? 'Sending...' : 'Send'}</span>
              </button>
            </div>

            <div className="flex justify-between text-[11px] text-slate-500 tabular-nums">
              <span>Respectful cricket discussion only</span>
              <span>
                {draft.trim().length}/{CHAT_MAX_LENGTH}
              </span>
            </div>
          </form>
        )}
      </div>
    </section>
  )
}
