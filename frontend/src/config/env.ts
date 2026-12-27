const DEFAULT_API_URL = 'http://localhost:4000'
const DEFAULT_WS_URL = 'ws://localhost:4000/ws'

function validateUrl(value: string, key: string, protocols: readonly string[]): string {
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new Error(`Invalid frontend environment variable ${key}: must be a valid URL`)
  }

  if (!protocols.includes(parsed.protocol)) {
    throw new Error(
      `Invalid frontend environment variable ${key}: expected protocol ${protocols.join(' or ')}`,
    )
  }

  return parsed.toString().replace(/\/$/, '')
}

const rawApiUrl = import.meta.env.VITE_API_URL?.trim() || DEFAULT_API_URL
const rawWsUrl = import.meta.env.VITE_WS_URL?.trim() || DEFAULT_WS_URL

export const env = {
  apiUrl: validateUrl(rawApiUrl, 'VITE_API_URL', ['http:', 'https:']),
  wsUrl: validateUrl(rawWsUrl, 'VITE_WS_URL', ['ws:', 'wss:']),
} as const
