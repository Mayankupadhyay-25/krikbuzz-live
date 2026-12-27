import { createContext, useContext } from 'react'
import type { AuthUser, LoginPayload, SignupPayload } from '../types/api'

export type AuthModalMode = 'login' | 'signup'

export interface AuthContextValue {
  user: AuthUser | null
  token: string | null
  isRestoring: boolean
  isAuthenticated: boolean
  sessionError: string | null
  authModalOpen: boolean
  authModalMode: AuthModalMode
  openAuthModal: (mode?: AuthModalMode) => void
  closeAuthModal: () => void
  setAuthModalMode: (mode: AuthModalMode) => void
  login: (payload: LoginPayload) => Promise<AuthUser>
  signup: (payload: SignupPayload) => Promise<AuthUser>
  logout: () => void
}

export const AuthContext = createContext<AuthContextValue | undefined>(undefined)

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext)
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider')
  }
  return context
}
