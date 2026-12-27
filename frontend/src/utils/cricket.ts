import type { DeliveryOutcome, DismissalType, SerializedBallEvent } from '../types/api'

export type BallTone = 'wicket' | 'boundary' | 'extra' | 'dot' | 'run'

export interface BallBadge {
  label: string
  tone: BallTone
  ariaLabel: string
}

export function formatOversNotation(legalBalls: number): string {
  const safe = Math.max(0, Math.floor(legalBalls))
  return `${Math.floor(safe / 6)}.${safe % 6}`
}

export function formatStrikeRate(runs: number, ballsFaced: number): string {
  if (ballsFaced <= 0) {
    return '0.0'
  }
  return ((runs * 100) / ballsFaced).toFixed(1)
}

export function formatEconomyRate(runsConceded: number, legalDeliveries: number): string {
  if (legalDeliveries <= 0) {
    return '0.00'
  }
  return ((runsConceded * 6) / legalDeliveries).toFixed(2)
}

export function formatRequiredRate(
  targetRuns: number | null,
  currentRuns: number,
  legalBalls: number,
  maxOvers: number,
): { runsNeeded: number; ballsRemaining: number; requiredRunRate: string | null } | null {
  if (targetRuns === null) {
    return null
  }
  const runsNeeded = Math.max(0, targetRuns - currentRuns)
  const ballsRemaining = Math.max(0, maxOvers * 6 - legalBalls)
  const requiredRunRate =
    runsNeeded === 0
      ? '0.00'
      : ballsRemaining > 0
        ? ((runsNeeded * 6) / ballsRemaining).toFixed(2)
        : null

  return { runsNeeded, ballsRemaining, requiredRunRate }
}

export function formatDismissalText(
  isOut: boolean,
  dismissalType: DismissalType | null,
): string {
  if (!isOut) {
    return 'not out'
  }
  if (!dismissalType) {
    return 'out'
  }
  return dismissalType.replace('_', ' ')
}

export function formatBallBadge(outcome: DeliveryOutcome): BallBadge {
  if (outcome.isWicket) {
    return {
      label: outcome.totalRuns > 0 ? `W+${outcome.totalRuns}` : 'W',
      tone: 'wicket',
      ariaLabel: `Wicket, ${outcome.totalRuns} runs`,
    }
  }

  if (outcome.extraType === 'wide') {
    return {
      label: outcome.extraRuns > 1 ? `${outcome.extraRuns}WD` : 'WD',
      tone: 'extra',
      ariaLabel: `Wide, ${outcome.totalRuns} total runs`,
    }
  }

  if (outcome.extraType === 'no_ball') {
    return {
      label: outcome.totalRuns > 1 ? `${outcome.totalRuns}NB` : 'NB',
      tone: 'extra',
      ariaLabel: `No ball, ${outcome.totalRuns} total runs`,
    }
  }

  if (outcome.extraType === 'bye') {
    return {
      label: `${outcome.totalRuns}B`,
      tone: 'extra',
      ariaLabel: `${outcome.totalRuns} bye runs`,
    }
  }

  if (outcome.extraType === 'leg_bye') {
    return {
      label: `${outcome.totalRuns}LB`,
      tone: 'extra',
      ariaLabel: `${outcome.totalRuns} leg bye runs`,
    }
  }

  if (outcome.batRuns === 6) {
    return { label: '6', tone: 'boundary', ariaLabel: 'Six runs' }
  }

  if (outcome.batRuns === 4) {
    return { label: '4', tone: 'boundary', ariaLabel: 'Four runs' }
  }

  if (outcome.totalRuns === 0) {
    return { label: '0', tone: 'dot', ariaLabel: 'Dot ball' }
  }

  return {
    label: String(outcome.totalRuns),
    tone: 'run',
    ariaLabel: `${outcome.totalRuns} run${outcome.totalRuns === 1 ? '' : 's'}`,
  }
}

export function formatBallHeadline(ball: SerializedBallEvent): string {
  const overLabel = `${ball.delivery.overNumber - 1}.${ball.delivery.deliveryNumber}`
  const { outcome } = ball.delivery

  let resultText = ''
  if (outcome.isWicket) {
    const dismissal = outcome.dismissalType ? outcome.dismissalType.replace('_', ' ') : 'out'
    const victim = ball.delivery.dismissedPlayerName ?? ball.delivery.batsmanName
    resultText = `WICKET! ${victim} (${dismissal})`
  } else if (outcome.extraType === 'wide') {
    resultText = `Wide (+${outcome.totalRuns})`
  } else if (outcome.extraType === 'no_ball') {
    resultText = `No-ball (${outcome.totalRuns} run${outcome.totalRuns === 1 ? '' : 's'})`
  } else if (outcome.batRuns === 6) {
    resultText = 'SIX!'
  } else if (outcome.batRuns === 4) {
    resultText = 'FOUR!'
  } else if (outcome.totalRuns === 0) {
    resultText = 'Dot ball'
  } else {
    resultText = `${outcome.totalRuns} run${outcome.totalRuns === 1 ? '' : 's'}`
  }

  return `${overLabel} ${ball.delivery.bowlerName} to ${ball.delivery.batsmanName} — ${resultText}`
}
