import { AlertCircle, Eye, EyeOff, Loader2, X } from 'lucide-react'
import { useEffect, useId, useState, type FormEvent } from 'react'
import { useAuth } from '../context/authState'
import { ApiError } from '../services/api'

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function validateAuthInputs(
  mode: 'login' | 'signup',
  name: string,
  email: string,
  password: string,
): string | null {
  const normalizedEmail = email.trim().toLowerCase()
  if (!normalizedEmail || !EMAIL_PATTERN.test(normalizedEmail)) {
    return 'Please enter a valid email address.'
  }

  if (mode === 'signup') {
    const trimmedName = name.trim()
    if (trimmedName.length === 0) {
      return 'Display name is required.'
    }
    if (trimmedName.length > 80) {
      return 'Display name must be at most 80 characters.'
    }
    if (password.length < 8) {
      return 'Password must be at least 8 characters.'
    }
  } else if (password.length === 0) {
    return 'Password is required.'
  }

  if (new TextEncoder().encode(password).length > 72) {
    return 'Password must be at most 72 bytes.'
  }

  return null
}

export function AuthModal() {
  const {
    authModalOpen,
    authModalMode,
    setAuthModalMode,
    closeAuthModal,
    login,
    signup,
  } = useAuth()

  const titleId = useId()
  const nameId = useId()
  const emailId = useId()
  const passwordId = useId()

  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  useEffect(() => {
    if (!authModalOpen) {
      return
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeAuthModal()
      }
    }
    globalThis.addEventListener('keydown', onKeyDown)
    return () => {
      globalThis.removeEventListener('keydown', onKeyDown)
    }
  }, [authModalOpen, closeAuthModal])

  const handleModeSwitch = (mode: 'login' | 'signup') => {
    setErrorMessage(null)
    setAuthModalMode(mode)
  }

  if (!authModalOpen) {
    return null
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (submitting) {
      return
    }

    const validationError = validateAuthInputs(authModalMode, name, email, password)
    if (validationError) {
      setErrorMessage(validationError)
      return
    }

    setSubmitting(true)
    setErrorMessage(null)

    try {
      const normalizedEmail = email.trim().toLowerCase()
      if (authModalMode === 'signup') {
        await signup({
          name: name.trim(),
          email: normalizedEmail,
          password,
        })
      } else {
        await login({
          email: normalizedEmail,
          password,
        })
      }
      setPassword('')
    } catch (error: unknown) {
      if (error instanceof ApiError) {
        setErrorMessage(error.message)
      } else {
        setErrorMessage('Authentication failed. Please try again.')
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          closeAuthModal()
        }
      }}
    >
      <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-[#0b1324] p-6 shadow-2xl">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id={titleId} className="text-xl font-bold text-white">
              {authModalMode === 'login' ? 'Log in to Krikbuzz Live' : 'Create fan account'}
            </h2>
            <p className="mt-1 text-xs text-slate-400">
              {authModalMode === 'login'
                ? 'Access live predictions, fan chat, and personalized stats.'
                : 'Sign up as a fan to join over predictions and live match chat.'}
            </p>
          </div>
          <button
            type="button"
            onClick={closeAuthModal}
            aria-label="Close authentication modal"
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-white focus:outline-none focus:ring-2 focus:ring-emerald-400"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <div className="mt-5 grid grid-cols-2 rounded-xl border border-slate-800 bg-[#070d1b] p-1">
          <button
            type="button"
            onClick={() => handleModeSwitch('login')}
            className={`rounded-lg py-2 text-xs font-semibold transition focus:outline-none focus:ring-2 focus:ring-emerald-400 sm:text-sm ${
              authModalMode === 'login'
                ? 'bg-emerald-500 text-slate-950 shadow'
                : 'text-slate-300 hover:text-white'
            }`}
          >
            Log in
          </button>
          <button
            type="button"
            onClick={() => handleModeSwitch('signup')}
            className={`rounded-lg py-2 text-xs font-semibold transition focus:outline-none focus:ring-2 focus:ring-emerald-400 sm:text-sm ${
              authModalMode === 'signup'
                ? 'bg-emerald-500 text-slate-950 shadow'
                : 'text-slate-300 hover:text-white'
            }`}
          >
            Sign up
          </button>
        </div>

        {errorMessage && (
          <div
            role="alert"
            aria-live="assertive"
            className="mt-4 flex items-start gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200 sm:text-sm"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" aria-hidden="true" />
            <span>{errorMessage}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-5 space-y-4" noValidate>
          {authModalMode === 'signup' && (
            <div>
              <label
                htmlFor={nameId}
                className="block text-xs font-semibold uppercase tracking-wide text-slate-300"
              >
                Display Name
              </label>
              <input
                id={nameId}
                name="name"
                type="text"
                autoComplete="name"
                required
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Cricket Fan"
                className="mt-1.5 w-full rounded-xl border border-slate-700 bg-[#070d1b] px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-400/30"
              />
            </div>
          )}

          <div>
            <label
              htmlFor={emailId}
              className="block text-xs font-semibold uppercase tracking-wide text-slate-300"
            >
              Email Address
            </label>
            <input
              id={emailId}
              name="email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="fan@example.com"
              className="mt-1.5 w-full rounded-xl border border-slate-700 bg-[#070d1b] px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-400/30"
            />
          </div>

          <div>
            <label
              htmlFor={passwordId}
              className="block text-xs font-semibold uppercase tracking-wide text-slate-300"
            >
              Password
            </label>
            <div className="relative mt-1.5">
              <input
                id={passwordId}
                name="password"
                type={showPassword ? 'text' : 'password'}
                autoComplete={authModalMode === 'signup' ? 'new-password' : 'current-password'}
                required
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder={authModalMode === 'signup' ? 'Minimum 8 characters' : 'Enter password'}
                className="w-full rounded-xl border border-slate-700 bg-[#070d1b] py-2.5 pl-3.5 pr-10 text-sm text-white placeholder-slate-500 focus:border-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-400/30"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-400"
              >
                {showPassword ? (
                  <EyeOff className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Eye className="h-4 w-4" aria-hidden="true" />
                )}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-bold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-60 focus:outline-none focus:ring-2 focus:ring-emerald-300"
          >
            {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            <span>
              {submitting
                ? authModalMode === 'login'
                  ? 'Logging in...'
                  : 'Creating account...'
                : authModalMode === 'login'
                  ? 'Log in'
                  : 'Create fan account'}
            </span>
          </button>
        </form>
      </div>
    </div>
  )
}
