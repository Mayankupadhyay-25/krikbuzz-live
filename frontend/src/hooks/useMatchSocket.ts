import { useCallback, useEffect, useRef, useState } from 'react'
import { env } from '../config/env'
import { getMatchBallsSinceRequest } from '../services/api'
import type {
  MatchLiveEvent,
  MatchNonBallEvent,
  SerializedBallEvent,
} from '../types/api'

export type SocketConnectionStatus =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected'

const BASE_BACKOFF_MS = 1000
const MAX_BACKOFF_MS = 15000
const MAX_SEEN_BALL_CACHE = 1500

export interface UseMatchSocketOptions {
  matchId: string | null
  initialSinceSeq: number | null
  enabled?: boolean
  onBallEvent: (ball: SerializedBallEvent) => void
  onNonBallEvent?: (event: MatchNonBallEvent) => void
  onReconnected?: () => void
}

export interface UseMatchSocketResult {
  status: SocketConnectionStatus
  reconnectAttempt: number
  lastProcessedSeq: number
  reconnectNow: () => void
}

function buildWebSocketUrl(matchId: string, sinceSeq: number): string {
  const url = new URL(env.wsUrl)
  url.searchParams.set('matchId', matchId)
  url.searchParams.set('since', String(Math.max(0, Math.floor(sinceSeq))))
  return url.toString()
}

/**
 * Reusable native WebSocket hook for match live streaming with sequence deduplication,
 * HTTP gap/reconnect recovery, bounded exponential backoff, and non-ball event forwarding.
 */
export function useMatchSocket({
  matchId,
  initialSinceSeq,
  enabled = true,
  onBallEvent,
  onNonBallEvent,
  onReconnected,
}: UseMatchSocketOptions): UseMatchSocketResult {
  const [status, setStatus] = useState<SocketConnectionStatus>('idle')
  const [reconnectAttempt, setReconnectAttempt] = useState(0)
  const [lastProcessedSeq, setLastProcessedSeq] = useState(0)
  const [manualConnectGeneration, setManualConnectGeneration] = useState(0)

  const onBallEventRef = useRef(onBallEvent)
  const onNonBallEventRef = useRef(onNonBallEvent)
  const onReconnectedRef = useRef(onReconnected)

  useEffect(() => {
    onBallEventRef.current = onBallEvent
    onNonBallEventRef.current = onNonBallEvent
    onReconnectedRef.current = onReconnected
  }, [onBallEvent, onNonBallEvent, onReconnected])

  const lastSeqRef = useRef(0)
  const seenSeqsRef = useRef<Set<number>>(new Set())
  const reconnectAttemptRef = useRef(0)
  const hasConnectedBeforeRef = useRef(false)
  const activeSocketRef = useRef<WebSocket | null>(null)
  const reconnectTimerRef = useRef<number | null>(null)
  const recoveryAbortRef = useRef<AbortController | null>(null)
  const recoveryInFlightRef = useRef(false)

  const recordProcessedBall = useCallback((ball: SerializedBallEvent) => {
    if (ball.seq <= lastSeqRef.current || seenSeqsRef.current.has(ball.seq)) {
      return false
    }
    seenSeqsRef.current.add(ball.seq)
    if (seenSeqsRef.current.size > MAX_SEEN_BALL_CACHE) {
      const threshold = ball.seq - MAX_SEEN_BALL_CACHE
      for (const seq of seenSeqsRef.current) {
        if (seq <= threshold) {
          seenSeqsRef.current.delete(seq)
        }
      }
    }
    lastSeqRef.current = ball.seq
    setLastProcessedSeq(ball.seq)
    onBallEventRef.current(ball)
    return true
  }, [])

  const reconnectNow = useCallback(() => {
    setManualConnectGeneration((prev) => prev + 1)
  }, [])

  const isSocketActive = Boolean(matchId && initialSinceSeq !== null && enabled)

  useEffect(() => {
    if (!matchId || initialSinceSeq === null || !enabled) {
      return
    }

    let disposed = false
    lastSeqRef.current = initialSinceSeq
    seenSeqsRef.current.clear()
    reconnectAttemptRef.current = 0
    hasConnectedBeforeRef.current = false

    const clearReconnectTimer = () => {
      if (reconnectTimerRef.current !== null) {
        globalThis.clearTimeout(reconnectTimerRef.current)
        reconnectTimerRef.current = null
      }
    }

    const abortRecovery = () => {
      if (recoveryAbortRef.current) {
        recoveryAbortRef.current.abort()
        recoveryAbortRef.current = null
      }
      recoveryInFlightRef.current = false
    }

    const recoverMissedBalls = async (targetMatchId: string) => {
      if (disposed || recoveryInFlightRef.current) {
        return
      }
      recoveryInFlightRef.current = true
      const controller = new AbortController()
      recoveryAbortRef.current = controller

      try {
        const since = lastSeqRef.current
        const response = await getMatchBallsSinceRequest(
          targetMatchId,
          since,
          controller.signal,
        )
        if (disposed || controller.signal.aborted) {
          return
        }
        const sorted = [...response.balls].sort((a, b) => a.seq - b.seq)
        for (const ball of sorted) {
          if (ball.matchId === targetMatchId) {
            recordProcessedBall(ball)
          }
        }
      } catch {
        // Reconnect/replay recovery errors are non-fatal; next WS attempt or manual retry recovers.
      } finally {
        if (recoveryAbortRef.current === controller) {
          recoveryAbortRef.current = null
        }
        recoveryInFlightRef.current = false
      }
    }

    const scheduleReconnect = () => {
      if (disposed) {
        return
      }
      clearReconnectTimer()
      const attempt = reconnectAttemptRef.current
      reconnectAttemptRef.current = attempt + 1
      setReconnectAttempt(attempt + 1)
      setStatus('reconnecting')

      const exponentialDelay = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** attempt)
      const jitter = Math.floor(Math.random() * 250)
      reconnectTimerRef.current = globalThis.setTimeout(() => {
        if (!disposed) {
          connect()
        }
      }, exponentialDelay + jitter)
    }

    const connect = () => {
      if (disposed) {
        return
      }

      clearReconnectTimer()
      if (activeSocketRef.current) {
        activeSocketRef.current.onopen = null
        activeSocketRef.current.onmessage = null
        activeSocketRef.current.onerror = null
        activeSocketRef.current.onclose = null
        activeSocketRef.current.close()
        activeSocketRef.current = null
      }

      setStatus(hasConnectedBeforeRef.current ? 'reconnecting' : 'connecting')

      let socket: WebSocket
      try {
        socket = new WebSocket(buildWebSocketUrl(matchId, lastSeqRef.current))
      } catch {
        scheduleReconnect()
        return
      }

      activeSocketRef.current = socket

      socket.onopen = () => {
        if (disposed || activeSocketRef.current !== socket) {
          socket.close()
          return
        }
        const wasReconnect = hasConnectedBeforeRef.current
        hasConnectedBeforeRef.current = true
        reconnectAttemptRef.current = 0
        setReconnectAttempt(0)
        setStatus('connected')

        if (wasReconnect) {
          void recoverMissedBalls(matchId)
          onReconnectedRef.current?.()
        }
      }

      socket.onmessage = (messageEvent) => {
        if (disposed || activeSocketRef.current !== socket) {
          return
        }

        let parsed: MatchLiveEvent
        try {
          parsed = JSON.parse(String(messageEvent.data)) as MatchLiveEvent
        } catch {
          return
        }

        if (!parsed || parsed.matchId !== matchId) {
          return
        }

        if (parsed.type === 'ball') {
          if (parsed.seq <= lastSeqRef.current || seenSeqsRef.current.has(parsed.seq)) {
            return
          }
          if (parsed.seq > lastSeqRef.current + 1) {
            // Sequence gap detected: recover ordered history from REST replay before advancing.
            void recoverMissedBalls(matchId)
            return
          }
          recordProcessedBall(parsed)
          return
        }

        onNonBallEventRef.current?.(parsed)
      }

      socket.onerror = () => {
        // Let onclose handle bounded reconnect scheduling cleanly.
      }

      socket.onclose = () => {
        if (activeSocketRef.current === socket) {
          activeSocketRef.current = null
        }
        if (disposed) {
          setStatus('disconnected')
          return
        }
        scheduleReconnect()
      }
    }

    queueMicrotask(() => {
      if (!disposed) {
        setLastProcessedSeq(initialSinceSeq)
        setReconnectAttempt(0)
        connect()
      }
    })

    return () => {
      disposed = true
      clearReconnectTimer()
      abortRecovery()
      if (activeSocketRef.current) {
        activeSocketRef.current.onopen = null
        activeSocketRef.current.onmessage = null
        activeSocketRef.current.onerror = null
        activeSocketRef.current.onclose = null
        activeSocketRef.current.close(1000, 'Client cleanup')
        activeSocketRef.current = null
      }
      setStatus('disconnected')
    }
  }, [matchId, initialSinceSeq, enabled, manualConnectGeneration, recordProcessedBall])

  return {
    status: isSocketActive ? status : 'idle',
    reconnectAttempt,
    lastProcessedSeq,
    reconnectNow,
  }
}
