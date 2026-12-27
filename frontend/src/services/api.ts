import { env } from '../config/env'
import type {
  AskQuestionResponse,
  AuthResponse,
  BallsHistoryResponse,
  ChatHistoryResponse,
  LeaderboardResponse,
  LoginPayload,
  MatchDetailResponse,
  MatchesListResponse,
  MeResponse,
  PostChatResponse,
  SignupPayload,
  SubmitPredictionPayload,
  SubmitPredictionResponse,
  UserPredictionsResponse,
} from '../types/api'

const DEFAULT_TIMEOUT_MS = 8000

export class ApiError extends Error {
  readonly status: number
  readonly details?: unknown

  constructor(message: string, status: number, details?: unknown) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.details = details
  }
}

export interface ApiRequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  body?: unknown
  token?: string | null
  headers?: Record<string, string>
  signal?: AbortSignal
  timeoutMs?: number
}

export interface HealthResponse {
  status: string
}

function buildUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`
  return `${env.apiUrl}${normalizedPath}`
}

async function parseResponseBody(response: Response): Promise<unknown> {
  if (response.status === 204) {
    return undefined
  }

  const contentType = response.headers.get('content-type') ?? ''
  if (contentType.includes('application/json')) {
    return response.json()
  }

  const text = await response.text()
  return text.length > 0 ? text : undefined
}

function extractErrorMessage(payload: unknown, status: number): string {
  if (typeof payload === 'object' && payload !== null) {
    if ('error' in payload && typeof (payload as { error: unknown }).error === 'string') {
      return (payload as { error: string }).error
    }
    if ('message' in payload && typeof (payload as { message: unknown }).message === 'string') {
      return (payload as { message: string }).message
    }
  }
  return `Request failed with status ${status}`
}

/**
 * Execute a typed JSON HTTP request against the configured backend API.
 */
export async function apiRequest<TResponse>(
  path: string,
  options: ApiRequestOptions = {},
): Promise<TResponse> {
  const {
    method = 'GET',
    body,
    token,
    headers = {},
    signal,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  } = options

  const controller = new AbortController()
  let timedOut = false

  const onExternalAbort = () => {
    controller.abort(signal?.reason)
  }

  if (signal) {
    if (signal.aborted) {
      controller.abort(signal.reason)
    } else {
      signal.addEventListener('abort', onExternalAbort, { once: true })
    }
  }

  const timeoutId = globalThis.setTimeout(() => {
    timedOut = true
    controller.abort(new Error(`Request timed out after ${timeoutMs}ms`))
  }, timeoutMs)

  const requestHeaders: Record<string, string> = {
    Accept: 'application/json',
    ...headers,
  }

  if (body !== undefined) {
    requestHeaders['Content-Type'] = 'application/json'
  }

  if (token) {
    requestHeaders.Authorization = `Bearer ${token}`
  }

  try {
    const response = await fetch(buildUrl(path), {
      method,
      headers: requestHeaders,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    })

    const payload = await parseResponseBody(response)

    if (!response.ok) {
      throw new ApiError(extractErrorMessage(payload, response.status), response.status, payload)
    }

    return payload as TResponse
  } catch (error) {
    if (error instanceof ApiError) {
      throw error
    }

    if (timedOut) {
      throw new ApiError('Request timed out', 408)
    }

    if (error instanceof DOMException && error.name === 'AbortError') {
      throw error
    }

    const message = error instanceof Error ? error.message : 'Network request failed'
    throw new ApiError(message, 0)
  } finally {
    globalThis.clearTimeout(timeoutId)
    signal?.removeEventListener('abort', onExternalAbort)
  }
}

export const apiClient = {
  get<TResponse>(path: string, options?: Omit<ApiRequestOptions, 'method' | 'body'>) {
    return apiRequest<TResponse>(path, { ...options, method: 'GET' })
  },
  post<TResponse>(path: string, body?: unknown, options?: Omit<ApiRequestOptions, 'method' | 'body'>) {
    return apiRequest<TResponse>(path, { ...options, method: 'POST', body })
  },
  put<TResponse>(path: string, body?: unknown, options?: Omit<ApiRequestOptions, 'method' | 'body'>) {
    return apiRequest<TResponse>(path, { ...options, method: 'PUT', body })
  },
  patch<TResponse>(path: string, body?: unknown, options?: Omit<ApiRequestOptions, 'method' | 'body'>) {
    return apiRequest<TResponse>(path, { ...options, method: 'PATCH', body })
  },
  delete<TResponse>(path: string, options?: Omit<ApiRequestOptions, 'method' | 'body'>) {
    return apiRequest<TResponse>(path, { ...options, method: 'DELETE' })
  },
}

/**
 * Verify backend availability via GET /api/health.
 */
export async function checkBackendHealth(signal?: AbortSignal): Promise<HealthResponse> {
  return apiClient.get<HealthResponse>('/api/health', { signal })
}

export async function signupRequest(
  payload: SignupPayload,
  signal?: AbortSignal,
): Promise<AuthResponse> {
  return apiClient.post<AuthResponse>('/api/auth/signup', payload, { signal })
}

export async function loginRequest(
  payload: LoginPayload,
  signal?: AbortSignal,
): Promise<AuthResponse> {
  return apiClient.post<AuthResponse>('/api/auth/login', payload, { signal })
}

export async function getMeRequest(token: string, signal?: AbortSignal): Promise<MeResponse> {
  return apiClient.get<MeResponse>('/api/auth/me', { token, signal })
}

export async function listMatchesRequest(signal?: AbortSignal): Promise<MatchesListResponse> {
  return apiClient.get<MatchesListResponse>('/api/matches', { signal })
}

export async function getMatchDetailRequest(
  matchId: string,
  signal?: AbortSignal,
): Promise<MatchDetailResponse> {
  return apiClient.get<MatchDetailResponse>(`/api/matches/${encodeURIComponent(matchId)}`, {
    signal,
  })
}

export async function getMatchBallsSinceRequest(
  matchId: string,
  sinceSeq = 0,
  signal?: AbortSignal,
): Promise<BallsHistoryResponse> {
  return apiClient.get<BallsHistoryResponse>(
    `/api/matches/${encodeURIComponent(matchId)}/balls?since=${sinceSeq}`,
    { signal },
  )
}

export async function getMyPredictionsRequest(
  matchId: string,
  token: string,
  signal?: AbortSignal,
): Promise<UserPredictionsResponse> {
  return apiClient.get<UserPredictionsResponse>(
    `/api/matches/${encodeURIComponent(matchId)}/predictions/me`,
    { token, signal },
  )
}

export async function submitPredictionRequest(
  matchId: string,
  payload: SubmitPredictionPayload,
  token: string,
  signal?: AbortSignal,
): Promise<SubmitPredictionResponse> {
  return apiClient.post<SubmitPredictionResponse>(
    `/api/matches/${encodeURIComponent(matchId)}/predictions`,
    payload,
    { token, signal },
  )
}

export async function getLeaderboardRequest(
  matchId: string,
  signal?: AbortSignal,
): Promise<LeaderboardResponse> {
  return apiClient.get<LeaderboardResponse>(
    `/api/matches/${encodeURIComponent(matchId)}/leaderboard`,
    { signal },
  )
}

export async function getChatHistoryRequest(
  matchId: string,
  limit = 50,
  signal?: AbortSignal,
): Promise<ChatHistoryResponse> {
  return apiClient.get<ChatHistoryResponse>(
    `/api/matches/${encodeURIComponent(matchId)}/chat?limit=${limit}`,
    { signal },
  )
}

export async function postChatMessageRequest(
  matchId: string,
  text: string,
  token: string,
  signal?: AbortSignal,
): Promise<PostChatResponse> {
  return apiClient.post<PostChatResponse>(
    `/api/matches/${encodeURIComponent(matchId)}/chat`,
    { text },
    { token, signal },
  )
}

export async function askMatchQuestionRequest(
  matchId: string,
  question: string,
  signal?: AbortSignal,
): Promise<AskQuestionResponse> {
  return apiClient.post<AskQuestionResponse>(
    `/api/matches/${encodeURIComponent(matchId)}/ask`,
    { question },
    { signal, timeoutMs: 20_000 },
  )
}
