import type { CosmeticLoadout } from '../config/cosmetics.ts';
import type { QuestionPackId } from '../config/gameConfig.ts';
import type { EloChangeResult } from './elo.ts';

export interface QuestionAnswer {
  id: string;
  canonical: string;
  aliases: string[];
  rarity: number; // 1.0 (common) to 3.0 (rare)
}

export interface QuestionEntry {
  id: string;
  prompt: string;
  category: string;
  pack: QuestionPackId;
  hint: string;
  answers: QuestionAnswer[];
  answerCount?: number;
}

export interface AnswerChoicePrompt {
  id: string;
  options: string[];
}

export interface PlayerIdentity extends Partial<CosmeticLoadout> {
  id: string;
  name: string;
  color: string;
  isGuest?: boolean;
  isBot?: boolean;
  elo?: number;
  rankedGames?: number;
  avatarDataUrl?: string | null;
  avatarHash?: string | null;
  muted?: boolean;
  skinCensored?: boolean;
  connected?: boolean;
  awaitingReplay?: boolean;
  waitingForNextMatch?: boolean;
}

export interface LobbyChatMessage {
  id: string;
  senderId: string;
  senderName: string;
  senderColor: string;
  text: string;
  timestamp: number;
  system?: boolean;
}

export type PlayerSetup = PlayerIdentity;

export interface SpectatorSetup {
  id: string;
  name: string;
  isGuest?: boolean;
}

export interface PlayerState extends PlayerIdentity {
  slotIndex: number;
  connected: boolean;
  health: number;
  alive: boolean;
  power: number;
  streak: number;
  healedThisFloor: boolean;
  inkRemaining: number;
  inkStyleId?: string | null;
  // Lifetime match stats
  correctAnswers: number;
  rarestAnswer: { canonical: string; rarity: number } | null;
  bestStreak: number;
  inksLanded: number;
  grabsLanded: number;
}

export type GamePhase =
  | 'home'
  | 'lobby'
  | 'passing'     // Pot flying to next holder; the upcoming turn has not started
  | 'turn'        // Active player answering or using abilities
  | 'burn'        // Timeout burn / splash / knock animation playing
  | 'floorEnd'    // Tower rotating, lowest step crumbling, advancing to next floor/question
  | 'victory';    // Last survivor standing

export type FloorEndReason = 'Clear' | 'Rushed' | 'Timer' | 'LastSurvivor';

export interface SceneEffectEvent {
  id: number;
  type:
    | 'passPot'
    | 'burn'
    | 'ink'
    | 'grab'
    | 'grabKnock'
    | 'skipTurn'
    | 'heal'
    | 'eliminate'
    | 'floorAdvance';
  actorId?: string;
  targetId?: string;
  potHitTargetId?: string;
  stepIndex?: number;
  styleId?: string;
  timestamp: number;
}

export interface AnswerSpeechEvent {
  id: number;
  playerId: string;
  text: string;
  rarity: number;
}

export interface ClaimedAnswerRecord {
  answerId: string;
  canonical: string;
  inputText: string;
  autocorrected: boolean;
  confidence: number;
  rarity: number;
  playerId: string;
  playerName: string;
  powerGained: number;
}

export interface MatchState {
  phase: GamePhase;
  floor: number; // 1 floor = 1 question
  cutStep: number; // Absolute step index of the cut line; a player with N health stands on step cutStep + N
  players: PlayerState[];
  activePlayerIndex: number;
  previousHolderIndex: number | null;
  currentQuestion: QuestionEntry | null;
  usedQuestionIds: string[];
  claimedAnswers: ClaimedAnswerRecord[];

  // Timers & Penalties
  floorDuration: number;
  floorTimeRemaining: number;
  requiredAnswers: number;
  floorBaseTurnTimer: number;
  accumulatedTurnReduction: number;
  turnDuration: number;
  turnTimeRemaining: number;
  earlyTypePenalized: boolean;
  phaseDelayRemainingMs: number;

  // Rushed rule tracking
  playersLostHealthThisFloor: string[];
  rushedArmed: boolean;
  rushedOverload: boolean;

  // Floor / Match End metadata
  isRanked?: boolean;
  eloChanges?: Record<string, EloChangeResult>;
  lastFloorEndReason: FloorEndReason | null;
  lastResolutionBanner: string | null;
  winnerId: string | null;
  lastEffect: SceneEffectEvent | null;
  lastAnswerSpeech: AnswerSpeechEvent | null;
}
