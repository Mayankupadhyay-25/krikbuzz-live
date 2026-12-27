export type UserRole = 'fan' | 'admin'

export interface AuthUser {
  id: string
  email: string
  name: string
  role: UserRole
}

export interface AuthResponse {
  token: string
  user: AuthUser
}

export interface MeResponse {
  user: AuthUser
}

export interface SignupPayload {
  email: string
  password: string
  name: string
}

export interface LoginPayload {
  email: string
  password: string
}

export type ExtraType = 'wide' | 'no_ball' | 'bye' | 'leg_bye'

export type DismissalType =
  | 'bowled'
  | 'caught'
  | 'lbw'
  | 'run_out'
  | 'stumped'
  | 'hit_wicket'

export type InningsStatus = 'pending' | 'in_progress' | 'completed'
export type OverStatus = 'pending' | 'in_progress' | 'completed'
export type MatchStatus = 'scheduled' | 'live' | 'completed'
export type CommentaryStatus = 'pending' | 'processing' | 'completed' | 'failed'

export interface ScoreSnapshot {
  totalRuns: number
  wickets: number
  legalBalls: number
  oversNotation: string
  currentRunRate: number
}

export interface BatsmanStats {
  playerId: string
  playerName: string
  battingOrder: number
  runs: number
  ballsFaced: number
  fours: number
  sixes: number
  isOut: boolean
  dismissalType: DismissalType | null
}

export interface BowlerStats {
  playerId: string
  playerName: string;
  legalDeliveries: number
  oversCompleted: number
  runsConceded: number
  wickets: number
  wides: number
  noBalls: number
}

export interface DeliveryOutcome {
  batRuns: number
  extraRuns: number
  extraType: ExtraType | null
  totalRuns: number
  isLegalDelivery: boolean
  isWicket: boolean
  dismissalType: DismissalType | null
  isBowlerWicket: boolean
  isFreeHitBall: boolean
  nextBallIsFreeHit: boolean
}

export interface MatchResult {
  winnerTeam: string | null
  isTie: boolean
  marginText: string
  summary: string
}

export interface MatchSummary {
  id: string
  title: string
  teamA: string
  teamB: string
  format: string
  status: MatchStatus
  currentCycleId: string | null
  currentCycleNumber: number | null
  currentInnings: {
    id: string
    number: 1 | 2
    battingTeam: string
    bowlingTeam: string
    status: InningsStatus
    maxOvers: number
  } | null
  score: ScoreSnapshot | null
  targetRuns: number | null
  lastSequenceNumber: number
}

export interface InningsScorecard {
  id: string
  inningsNumber: 1 | 2
  battingTeam: string
  bowlingTeam: string
  status: InningsStatus
  totalRuns: number
  wickets: number
  legalBalls: number
  oversNotation: string
  currentRunRate: number
  maxOvers: number
  targetRuns: number | null
  batting: BatsmanStats[]
  bowling: BowlerStats[]
}

export interface MatchDetail {
  id: string
  title: string
  teamA: string
  teamB: string
  format: string
  status: MatchStatus
  lastSequenceNumber: number
  currentCycle: {
    id: string
    number: number
    status: 'live' | 'completed'
  } | null
  currentInnings: {
    id: string
    number: 1 | 2
    battingTeam: string
    bowlingTeam: string
    status: InningsStatus
    maxOvers: number
    targetRuns: number | null
    isFreeHit: boolean
  } | null
  currentOver: {
    id: string
    number: number
    totalRuns: number
    legalDeliveries: number
    status: OverStatus
    bowlerId: string | null
    bowlerName: string | null
  } | null
  score: ScoreSnapshot | null
  targetRuns: number | null
  activeBatsmen: {
    striker: BatsmanStats | null
    nonStriker: BatsmanStats | null
  }
  currentBowler: BowlerStats | null
  scorecard: {
    innings: InningsScorecard[]
  }
  recentResult: {
    cycleNumber: number
    winnerTeam: string | null
    resultSummary: string | null
    endedAt: string | null
  } | null
}

export interface SerializedBallEvent {
  type: 'ball'
  matchId: string
  seq: number
  cycle: {
    id: string
    number: number
    nextCycleId: string | null
    nextCycleNumber: number | null
  }
  innings: {
    id: string
    number: 1 | 2
    battingTeam: string
    bowlingTeam: string
    targetRuns: number | null
    completed: boolean
  }
  delivery: {
    ballId: string
    overId: string
    overNumber: number
    deliveryNumber: number
    batsmanId: string
    batsmanName: string
    bowlerId: string
    bowlerName: string
    dismissedPlayerId: string | null
    dismissedPlayerName: string | null
    outcome: DeliveryOutcome
    overCompleted: boolean
    commentary: string | null
    commentaryStatus: CommentaryStatus
  }
  score: ScoreSnapshot
  matchCompleted: boolean
  matchResult: MatchResult | null
  timestamp: string
}

export interface PredictionSettlementEvent {
  type: 'prediction_settlement'
  matchId: string
  cycleId: string
  cycleNumber: number
  inningsId: string
  inningsNumber: 1 | 2
  overId: string
  overNumber: number
  overTotalRuns: number
  actualBucket: '0-5' | '6-10' | '11+'
  settledCount: number
  cancelledCount: number
  settlements: Array<{
    predictionId: string
    userId: string
    predictedBucket: '0-5' | '6-10' | '11+'
    actualBucket: '0-5' | '6-10' | '11+'
    points: 0 | 3 | 10
  }>
  cancelledPredictionIds: string[]
  timestamp: string
}

export interface LeaderboardUpdateEvent {
  type: 'leaderboard_update'
  matchId: string
  cycleId: string
  cycleNumber: number
  reason: 'settlement' | 'cycle_reset'
  leaderboard: Array<{
    rank: number
    userId: string
    name: string
    totalPoints: number
    correctPredictions: number
    settledPredictions: number
  }>
  timestamp: string
}

export interface CycleResetEvent {
  type: 'cycle_reset'
  matchId: string
  previousCycleId: string
  previousCycleNumber: number
  newCycleId: string
  newCycleNumber: number
  result: MatchResult | null
  timestamp: string
}

export interface ChatBroadcastEvent {
  type: 'chat'
  matchId: string
  message: {
    id: string
    matchId: string
    userId: string
    senderName: string
    text: string
    timestamp: string
  }
  timestamp: string
}

export interface CommentaryUpdateEvent {
  type: 'commentary_update'
  matchId: string
  seq: number
  ballId: string
  commentary: string
  commentaryStatus: 'completed' | 'failed'
  isFallback: boolean
  timestamp: string
}

export type MatchLiveEvent =
  | SerializedBallEvent
  | PredictionSettlementEvent
  | LeaderboardUpdateEvent
  | CycleResetEvent
  | ChatBroadcastEvent
  | CommentaryUpdateEvent

export type MatchNonBallEvent = Exclude<MatchLiveEvent, SerializedBallEvent>

export interface MatchesListResponse {
  matches: MatchSummary[]
}

export interface MatchDetailResponse {
  match: MatchDetail
}

export interface BallsHistoryResponse {
  balls: SerializedBallEvent[]
}

export type PredictionBucket = '0-5' | '6-10' | '11+'
export type PredictionStatus = 'pending' | 'locked' | 'settled' | 'cancelled'
export type PredictionPoints = 0 | 3 | 10

export interface PredictionRecord {
  id: string
  matchId: string
  cycleId: string
  cycleNumber: number
  inningsId: string
  inningsNumber: 1 | 2
  overId: string
  overNumber: number
  bucket: PredictionBucket
  status: PredictionStatus
  overStatus: OverStatus
  actualBucket: PredictionBucket | null
  points: PredictionPoints | null
  createdAt: string
  settledAt: string | null
  cancelledAt: string | null
}

export interface UserPredictionsResponse {
  matchId: string
  cycleId: string | null
  cycleNumber: number | null
  activeInnings: {
    id: string
    number: 1 | 2
    maxOvers: number
    status: InningsStatus
  } | null
  openOvers: number[]
  lockedOvers: number[]
  nextPredictableOver: number | null
  predictions: PredictionRecord[]
}

export interface SubmitPredictionPayload {
  innings: 1 | 2
  over: number
  bucket: PredictionBucket
}

export interface SubmitPredictionResponse {
  prediction: PredictionRecord
}

export type LeaderboardEntry = LeaderboardUpdateEvent['leaderboard'][number]

export interface LeaderboardResponse {
  matchId: string
  cycleId: string | null
  cycleNumber: number | null
  leaderboard: LeaderboardEntry[]
}

export type ChatMessagePayload = ChatBroadcastEvent['message']

export interface ChatHistoryResponse {
  matchId: string
  messages: ChatMessagePayload[]
}

export interface PostChatResponse {
  message: ChatMessagePayload
}

export interface AskQuestionResponse {
  answer: string
}
