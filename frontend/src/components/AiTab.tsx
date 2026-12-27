import { AlertCircle, Bot, Loader2, Send, Sparkles } from 'lucide-react'
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { ApiError, askMatchQuestionRequest } from '../services/api'
import type { MatchDetail } from '../types/api'

const ASK_MAX_LENGTH = 300

const SUGGESTED_QUESTIONS: readonly string[] = [
  'What is the current score?',
  'Who is the top scorer?',
  'How many wickets have fallen?',
  'What is the current run rate and target?',
]

interface QaEntry {
  id: string
  question: string
  answer: string
  askedAt: string
}

interface AiTabProps {
  match: MatchDetail
}

export function AiTab({ match }: AiTabProps) {
  const inputId = useId()
  const [question, setQuestion] = useState('')
  const [asking, setAsking] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [historyState, setHistoryState] = useState<{
    matchId: string
    entries: QaEntry[]
  }>({
    matchId: match.id,
    entries: [],
  })

  const abortRef = useRef<AbortController | null>(null)
  const activeMatchRef = useRef(match.id)

  useEffect(() => {
    activeMatchRef.current = match.id
    return () => {
      if (abortRef.current) {
        abortRef.current.abort()
        abortRef.current = null
      }
    }
  }, [match.id])

  const entries = historyState.matchId === match.id ? historyState.entries : []

  const submitQuestion = async (rawQuestion: string) => {
    const trimmed = rawQuestion.trim()
    if (asking) {
      return
    }
    if (trimmed.length === 0) {
      setErrorMsg('Please enter a question about the match.')
      return
    }
    if (trimmed.length > ASK_MAX_LENGTH) {
      setErrorMsg(`Question must be at most ${ASK_MAX_LENGTH} characters.`)
      return
    }

    if (abortRef.current) {
      abortRef.current.abort()
    }
    const controller = new AbortController()
    abortRef.current = controller

    const targetMatchId = match.id
    setAsking(true)
    setErrorMsg(null)

    try {
      const response = await askMatchQuestionRequest(
        targetMatchId,
        trimmed,
        controller.signal,
      )
      if (controller.signal.aborted || activeMatchRef.current !== targetMatchId) {
        return
      }

      const entry: QaEntry = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        question: trimmed,
        answer: response.answer,
        askedAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      }

      setHistoryState((prev) => ({
        matchId: targetMatchId,
        entries:
          prev.matchId === targetMatchId ? [entry, ...prev.entries] : [entry],
      }))
      setQuestion('')
    } catch (error: unknown) {
      if (controller.signal.aborted || activeMatchRef.current !== targetMatchId) {
        return
      }
      if (error instanceof ApiError) {
        setErrorMsg(error.message)
      } else {
        setErrorMsg('Unable to get an answer right now. Please try again.')
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null
      }
      setAsking(false)
    }
  }

  const handleFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void submitQuestion(question)
  }

  return (
    <section
      aria-label="Grounded AI match Q&A"
      className="space-y-4 rounded-2xl border border-slate-800/90 bg-[#0b1324] p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-3">
        <div className="flex items-center gap-2">
          <Bot className="h-4 w-4 text-emerald-400" aria-hidden="true" />
          <div>
            <h2 className="text-xs font-bold uppercase tracking-wider text-white sm:text-sm">
              Grounded Cricket Q&amp;A
            </h2>
            <p className="text-xs text-slate-400">
              Answers strictly from live {match.title} match stats — unsupported questions are refused.
            </p>
          </div>
        </div>
        {match.currentCycle && (
          <span className="rounded-md border border-slate-800 bg-slate-900/70 px-2 py-0.5 text-xs text-slate-400">
            Cycle #{match.currentCycle.number}
          </span>
        )}
      </div>

      {/* Suggested prompts */}
      <div>
        <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          Suggested Questions
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          {SUGGESTED_QUESTIONS.map((suggestion) => (
            <button
              key={suggestion}
              type="button"
              disabled={asking}
              onClick={() => {
                setQuestion(suggestion)
                void submitQuestion(suggestion)
              }}
              className="rounded-xl border border-slate-700/90 bg-[#070d1b] px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-emerald-500/50 hover:text-emerald-200 disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-emerald-400"
            >
              {suggestion}
            </button>
          ))}
        </div>
      </div>

      {/* Question form */}
      <form onSubmit={handleFormSubmit} className="space-y-2.5">
        {errorMsg && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" aria-hidden="true" />
            <span>{errorMsg}</span>
          </div>
        )}

        <div className="flex flex-col gap-2 sm:flex-row">
          <div className="flex-1">
            <label htmlFor={inputId} className="sr-only">
              Ask a question about the match
            </label>
            <input
              id={inputId}
              type="text"
              value={question}
              maxLength={ASK_MAX_LENGTH}
              onChange={(event) => setQuestion(event.target.value)}
              placeholder="Ask about score, top scorer, wickets, run rate, or target..."
              className="w-full rounded-xl border border-slate-700 bg-[#070d1b] px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-400/30"
            />
          </div>

          <button
            type="submit"
            disabled={asking || question.trim().length === 0}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-bold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-emerald-300"
          >
            {asking ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <Send className="h-4 w-4" aria-hidden="true" />
            )}
            <span>{asking ? 'Asking...' : 'Ask AI'}</span>
          </button>
        </div>

        <div className="flex justify-between text-[11px] text-slate-500 tabular-nums">
          <span>Powered by Gemini with PostgreSQL match facts</span>
          <span>
            {question.trim().length}/{ASK_MAX_LENGTH}
          </span>
        </div>
      </form>

      {/* Answers list */}
      <div className="space-y-3 pt-1">
        {asking && (
          <div
            role="status"
            aria-live="polite"
            className="flex items-center gap-2 rounded-xl border border-slate-800 bg-[#070d1b] px-4 py-3 text-xs text-slate-300"
          >
            <Loader2 className="h-4 w-4 animate-spin text-emerald-400" aria-hidden="true" />
            <span>Checking authoritative match statistics...</span>
          </div>
        )}

        {entries.length === 0 && !asking ? (
          <div className="rounded-xl border border-slate-800/80 bg-[#070d1b]/60 px-4 py-8 text-center text-xs text-slate-400">
            Select a suggested question or ask about the live match state above.
          </div>
        ) : (
          entries.map((entry) => (
            <article
              key={entry.id}
              className="rounded-xl border border-slate-800 bg-[#070d1b] p-4 space-y-2"
            >
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold text-emerald-300">
                  Q: {entry.question}
                </p>
                <span className="text-[11px] text-slate-500 tabular-nums">
                  {entry.askedAt}
                </span>
              </div>
              <div className="flex items-start gap-2 text-sm text-slate-100">
                <Sparkles
                  className="mt-1 h-3.5 w-3.5 shrink-0 text-emerald-400"
                  aria-hidden="true"
                />
                <p className="whitespace-pre-wrap break-words">{entry.answer}</p>
              </div>
            </article>
          ))
        )}
      </div>
    </section>
  )
}
