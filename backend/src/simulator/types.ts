export type ExtraType = 'wide' | 'no_ball' | 'bye' | 'leg_bye';

export type DismissalType =
  | 'bowled'
  | 'caught'
  | 'lbw'
  | 'run_out'
  | 'stumped'
  | 'hit_wicket';

export type PlayerRoleHint =
  | 'batsman'
  | 'bowler'
  | 'all_rounder'
  | 'wicket_keeper';

export type InningsStatus = 'pending' | 'in_progress' | 'completed';
export type OverStatus = 'pending' | 'in_progress' | 'completed';
export type MatchStatus = 'live' | 'completed';

export type RandomSource = () => number;

export interface PlayerProfile {
  id: string;
  teamName: string;
  playerName: string;
  battingOrder: number;
  roleHint: PlayerRoleHint;
}

export interface BatsmanStats {
  playerId: string;
  playerName: string;
  battingOrder: number;
  runs: number;
  ballsFaced: number;
  fours: number;
  sixes: number;
  isOut: boolean;
  dismissalType: DismissalType | null;
}

export interface BowlerStats {
  playerId: string;
  playerName: string;
  legalDeliveries: number;
  oversCompleted: number;
  runsConceded: number;
  wickets: number;
  wides: number;
  noBalls: number;
}

export interface OverState {
  overNumber: number;
  totalRuns: number;
  legalDeliveries: number;
  deliveryCount: number;
  status: OverStatus;
  bowlerId: string;
}

export interface ScoreSnapshot {
  totalRuns: number;
  wickets: number;
  legalBalls: number;
  oversNotation: string;
  currentRunRate: number;
}

export interface DeliveryOutcome {
  batRuns: number;
  extraRuns: number;
  extraType: ExtraType | null;
  totalRuns: number;
  isLegalDelivery: boolean;
  isWicket: boolean;
  dismissalType: DismissalType | null;
  isBowlerWicket: boolean;
  isFreeHitBall: boolean;
  nextBallIsFreeHit: boolean;
}

export interface InningsState {
  inningsNumber: 1 | 2;
  battingTeam: string;
  bowlingTeam: string;
  maxOvers: number;
  targetRuns: number | null;
  status: InningsStatus;
  totalRuns: number;
  wickets: number;
  legalBalls: number;
  strikerId: string;
  nonStrikerId: string;
  nextBatsmanOrder: number;
  dismissedPlayerIds: string[];
  currentOver: OverState;
  previousOverBowlerId: string | null;
  isFreeHit: boolean;
  batsmen: Record<string, BatsmanStats>;
  bowlers: Record<string, BowlerStats>;
}

export interface MatchResult {
  winnerTeam: string | null;
  isTie: boolean;
  marginText: string;
  summary: string;
}

export interface MatchState {
  matchId: string;
  teamA: string;
  teamB: string;
  maxOvers: number;
  status: MatchStatus;
  currentInningsNumber: 1 | 2;
  lastSequenceNumber: number;
  innings: [InningsState] | [InningsState, InningsState];
  result: MatchResult | null;
}

export interface BallEvent {
  sequenceNumber: number;
  overNumber: number;
  deliveryNumber: number;
  inningsNumber: 1 | 2;
  batsmanId: string;
  bowlerId: string;
  dismissedPlayerId: string | null;
  outcome: DeliveryOutcome;
  scoreAfter: ScoreSnapshot;
  overCompleted: boolean;
  inningsCompleted: boolean;
  matchCompleted: boolean;
}
