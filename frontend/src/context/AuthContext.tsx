import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import {
  ApiError,
  getMeRequest,
  loginRequest,
  signupRequest,
} from '../services/api'
import type { AuthUser, LoginPayload, SignupPayload } from '../types/api'
import {
  AuthContext,
  type AuthContextValue,
  type AuthModalMode,
} from './authState'

const AUTH_TOKEN_STORAGE_KEY = 'krikbuzz_live_token'

function readStoredToken(): string | null {
  try {
    const raw = globalThis.localStorage?.getItem(AUTH_TOKEN_STORAGE_KEY)
    return raw && raw.trim().length > 0 ? raw : null
  } catch {
    return null
  }
}

function writeStoredToken(token: string | null): void {
  try {
    if (token) {
      globalThis.localStorage?.setItem(AUTH_TOKEN_STORAGE_KEY, token)
    } else {
      globalThis.localStorage?.removeItem(AUTH_TOKEN_STORAGE_KEY)
    }
  } catch {
    // Ignore storage quota or restricted-mode failures gracefully.
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [token, setToken] = useState<string | null>(() => readStoredToken())
  const [user, setUser] = useState<AuthUser | null>(null)
  const [isRestoring, setIsRestoring] = useState<boolean>(() => readStoredToken() !== null)
  const [sessionError, setSessionError] = useState<string | null>(null)
  const [authModalOpen, setAuthModalOpen] = useState(false)
  const [authModalMode, setAuthModalMode] = useState<AuthModalMode>('login')

  useEffect(() => {
    const storedToken = readStoredToken()
    if (!storedToken) {
      return
    }

    const controller = new AbortController()

    getMeRequest(storedToken, controller.signal)
      .then((response) => {
        if (controller.signal.aborted) {
          return
        }
        setUser(response.user)
        setToken(storedToken)
        setSessionError(null)
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) {
          return
        }
        if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
          writeStoredToken(null)
          setToken(null)
          setUser(null)
          return
        }
        setSessionError(
          error instanceof Error ? error.message : 'Unable to restore session',
        )
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setIsRestoring(false)
        }
      })

    return () => {
      controller.abort()
    }
  }, [])

  const openAuthModal = useCallback((mode: AuthModalMode = 'login') => {
    setAuthModalMode(mode)
    setAuthModalOpen(true)
  }, [])

  const closeAuthModal = useCallback(() => {
    setAuthModalOpen(false)
  }, [])

  const login = useCallback(async (payload: LoginPayload): Promise<AuthUser> => {
    const response = await loginRequest(payload)
    writeStoredToken(response.token)
    setToken(response.token)
    setUser(response.user)
    setSessionError(null)
    setAuthModalOpen(false)
    return response.user
  }, [])

  const signup = useCallback(async (payload: SignupPayload): Promise<AuthUser> => {
    const response = await signupRequest(payload)
    writeStoredToken(response.token)
    setToken(response.token)
    setUser(response.user)
    setSessionError(null)
    setAuthModalOpen(false)
    return response.user
  }, [])

  const logout = useCallback(() => {
    writeStoredToken(null)
    setToken(null)
    setUser(null)
    setSessionError(null)
  }, [])

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      token,
      isRestoring,
      isAuthenticated: Boolean(user && token),
      sessionError,
      authModalOpen,
      authModalMode,
      openAuthModal,
      closeAuthModal,
      setAuthModalMode,
      login,
      signup,
      logout,
    }),
    [
      user,
      token,
      isRestoring,
      sessionError,
      authModalOpen,
      authModalMode,
      openAuthModal,
      closeAuthModal,
      login,
      signup,
      logout,
    ],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
