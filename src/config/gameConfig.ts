export type QuestionPackId = string;

export interface QuestionPackOption {
  id: QuestionPackId;
  label: string;
  description: string;
}

export type RarityTier = 1 | 2 | 3 | 4 | 5 | 6;

export interface RarityTierConfig {
  tier: RarityTier;
  minRarity: number;
  label: string;
  bubbleBg: string;
  bubbleShadow: string;
  bubbleText: string;
  tabBg: string;
  tabText: string;
}

// Ordered from highest tier to lowest so tier lookup returns the first matching minRarity.
export const RARITY_TIERS: readonly RarityTierConfig[] = [
  {
    tier: 6,
    minRarity: 2.7,
    label: '0 Chung mâm',
    bubbleBg: '#fef08a',
    bubbleShadow: '#f59e0b',
    bubbleText: '#451a03',
    tabBg: '#d97706',
    tabText: '#ffffff',
  },
  {
    tier: 5,
    minRarity: 2.25,
    label: 'Khác bọt',
    bubbleBg: '#fbcfe8',
    bubbleShadow: '#f472b6',
    bubbleText: '#500724',
    tabBg: '#db2777',
    tabText: '#ffffff',
  },
  {
    tier: 4,
    minRarity: 1.85,
    label: 'Out Trình',
    bubbleBg: '#ddd6fe',
    bubbleShadow: '#a78bfa',
    bubbleText: '#2e1065',
    tabBg: '#7c3aed',
    tabText: '#ffffff',
  },
  {
    tier: 3,
    minRarity: 1.5,
    label: 'Có nét',
    bubbleBg: '#a7f3d0',
    bubbleShadow: '#34d399',
    bubbleText: '#064e3b',
    tabBg: '#059669',
    tabText: '#ffffff',
  },
  {
    tier: 2,
    minRarity: 1.2,
    label: 'Công nghiệp',
    bubbleBg: '#bae6fd',
    bubbleShadow: '#38bdf8',
    bubbleText: '#082f49',
    tabBg: '#0284c7',
    tabText: '#ffffff',
  },
  {
    tier: 1,
    minRarity: 0,
    label: 'Nhạt',
    bubbleBg: '#e2e8f0',
    bubbleShadow: '#94a3b8',
    bubbleText: '#1e293b',
    tabBg: '#64748b',
    tabText: '#ffffff',
  },
];

export interface GameConfig {
  // Player limits
  minPlayers: number;
  maxPlayersLimit: number;
  defaultRoomMaxPlayers: number;

  // Health & Tower Floors (1 Floor = 1 Question)
  startingHealth: number;
  defaultMaxHealth: number;
  minMaxHealth: number;
  maxMaxHealthLimit: number;

  // Turn Loop & Penalties
  baseTurnTimerSeconds: number;
  turnTimerFloorReductionSeconds: number;
  minFloorBaseTurnTimerSeconds: number;
  correctAnswerTurnReductionSeconds: number;
  minTurnTimerSeconds: number;
  wrongSubmissionPenaltySeconds: number;
  earlyTypePenaltyEnabled: boolean;
  earlyTypeBaseTimerSeconds: number;
  potPassDelayMs: number;
  burnAnimationMs: number;
  floorTransitionMs: number;

  // Floor-End Criteria (checked top-to-bottom: 1. Clear -> 2. Rushed -> 3. Timer)
  minRequiredAnswers: number;
  clearBaseAnswers: number;
  clearPerExtraPlayer: number;
  clearPerFloor: number;

  rushedHealthLossPlayersThreshold: number;

  minFloorTimerSeconds: number;
  floorTimerBaseSeconds: number;
  floorTimerPerExtraPlayerSeconds: number;
  floorTimerReductionSeconds: number;

  // Power Bar, Rarity & Abilities
  powerBarMax: number;
  powerBaseFill: number;
  powerStreakBonus: number;
  powerMaxStreakBonusSteps: number;
  rarityFillScale: number;
  rarityDynamicEnabled: boolean;
  rarityDynamicFrequencyWeight: number;
  rarityDynamicScarcityBonusMax: number;
  powerUpsEnabled: boolean;
  healAmount: number;
  healResetIntervalFloors: number;
  healLeavesBarFull: boolean;
  abilityCosts: {
    grab: number;
    ink: number;
    skip: number;
  };
  grabDurationSeconds: number;
  inkDurationSeconds: number;

  // Answer Matching & Question Packs
  autocorrectEnabled: boolean;
  matchConfidenceThreshold: number;
  shortTokenConfidenceThreshold: number;
  shortTokenMaxLength: number;
  questionPacks: QuestionPackId[];
}

export const DEFAULT_GAME_CONFIG: GameConfig = {
  // Player limits
  minPlayers: 2,
  maxPlayersLimit: 10,
  defaultRoomMaxPlayers: 4,

  // Health & Tower Floors
  startingHealth: 3,
  defaultMaxHealth: 3,
  minMaxHealth: 2,
  maxMaxHealthLimit: 5,

  // Turn Loop & Penalties
  baseTurnTimerSeconds: 15,
  turnTimerFloorReductionSeconds: 0.75,
  minFloorBaseTurnTimerSeconds: 7,
  correctAnswerTurnReductionSeconds: 0.5,
  minTurnTimerSeconds: 3,
  wrongSubmissionPenaltySeconds: 1.0,
  earlyTypePenaltyEnabled: true,
  earlyTypeBaseTimerSeconds: 10,
  potPassDelayMs: 1200,
  burnAnimationMs: 1650,
  floorTransitionMs: 1700,

  // Floor-End Criteria
  minRequiredAnswers: 5,
  clearBaseAnswers: 5,
  clearPerExtraPlayer: 2,
  clearPerFloor: 0.75,

  rushedHealthLossPlayersThreshold: 2,

  minFloorTimerSeconds: 30,
  floorTimerBaseSeconds: 45,
  floorTimerPerExtraPlayerSeconds: 8,
  floorTimerReductionSeconds: 2.0,

  // Power Bar, Rarity & Abilities
  powerBarMax: 500,
  powerBaseFill: 18,
  powerStreakBonus: 6,
  powerMaxStreakBonusSteps: 5,
  rarityFillScale: 0.75,
  rarityDynamicEnabled: true,
  rarityDynamicFrequencyWeight: 0.35,
  rarityDynamicScarcityBonusMax: 0.2,
  powerUpsEnabled: true,
  healAmount: 1,
  healResetIntervalFloors: 5,
  healLeavesBarFull: true,
  abilityCosts: {
    grab: 350,
    ink: 150,
    skip: 250,
  },
  grabDurationSeconds: 6,
  inkDurationSeconds: 15,

  // Answer Matching & Question Packs
  autocorrectEnabled: true,
  matchConfidenceThreshold: 0.78,
  shortTokenConfidenceThreshold: 0.92,
  shortTokenMaxLength: 3,
  // An empty filter means all packs; the server seeds new rooms with the available IDs.
  questionPacks: [],
};

export const MAX_ROOM_NAME_LENGTH = 40;

export interface RoomConfigOverrides {
  maxPlayers: number;
  maxHealth: number;
  baseTurnTimerSeconds: number;
  floorTimerBaseSeconds: number;
  earlyTypePenaltyEnabled: boolean;
  autocorrectEnabled: boolean;
  matchConfidenceThreshold: number;
  powerUpsEnabled: boolean;
  powerBarMax: number;
  abilityCosts: {
    grab: number;
    ink: number;
    skip: number;
  };
  questionPacks: QuestionPackId[];
}

export const DEFAULT_ROOM_OVERRIDES: RoomConfigOverrides = {
  maxPlayers: DEFAULT_GAME_CONFIG.defaultRoomMaxPlayers,
  maxHealth: DEFAULT_GAME_CONFIG.defaultMaxHealth,
  baseTurnTimerSeconds: DEFAULT_GAME_CONFIG.baseTurnTimerSeconds,
  floorTimerBaseSeconds: DEFAULT_GAME_CONFIG.floorTimerBaseSeconds,
  earlyTypePenaltyEnabled: DEFAULT_GAME_CONFIG.earlyTypePenaltyEnabled,
  autocorrectEnabled: DEFAULT_GAME_CONFIG.autocorrectEnabled,
  matchConfidenceThreshold: DEFAULT_GAME_CONFIG.matchConfidenceThreshold,
  powerUpsEnabled: DEFAULT_GAME_CONFIG.powerUpsEnabled,
  powerBarMax: DEFAULT_GAME_CONFIG.powerBarMax,
  abilityCosts: { ...DEFAULT_GAME_CONFIG.abilityCosts },
  questionPacks: [...DEFAULT_GAME_CONFIG.questionPacks],
};

export interface ResolvedConfig extends GameConfig {
  roomMaxPlayers: number;
  maxHealth: number;
}

export function resolveGameConfig(
  overrides: Partial<RoomConfigOverrides> = {},
  base: GameConfig = DEFAULT_GAME_CONFIG,
): ResolvedConfig {
  const roomMaxPlayers = Math.max(
    base.minPlayers,
    Math.min(base.maxPlayersLimit, overrides.maxPlayers ?? base.defaultRoomMaxPlayers),
  );
  const maxHealth = Math.max(
    base.minMaxHealth,
    Math.min(base.maxMaxHealthLimit, overrides.maxHealth ?? base.defaultMaxHealth),
  );
  const packs =
    overrides.questionPacks && overrides.questionPacks.length > 0
      ? overrides.questionPacks
      : base.questionPacks;

  return {
    ...base,
    roomMaxPlayers,
    maxHealth,
    baseTurnTimerSeconds: overrides.baseTurnTimerSeconds ?? base.baseTurnTimerSeconds,
    floorTimerBaseSeconds: overrides.floorTimerBaseSeconds ?? base.floorTimerBaseSeconds,
    earlyTypePenaltyEnabled: overrides.earlyTypePenaltyEnabled ?? base.earlyTypePenaltyEnabled,
    autocorrectEnabled: overrides.autocorrectEnabled ?? base.autocorrectEnabled,
    matchConfidenceThreshold: overrides.matchConfidenceThreshold ?? base.matchConfidenceThreshold,
    powerUpsEnabled: overrides.powerUpsEnabled ?? base.powerUpsEnabled,
    powerBarMax: overrides.powerBarMax ?? base.powerBarMax,
    abilityCosts: {
      grab: overrides.abilityCosts?.grab ?? base.abilityCosts.grab,
      ink: overrides.abilityCosts?.ink ?? base.abilityCosts.ink,
      skip: overrides.abilityCosts?.skip ?? base.abilityCosts.skip,
    },
    questionPacks: [...packs],
  };
}
