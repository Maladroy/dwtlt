import {
  DEFAULT_GRAB_ITEM_ID,
  DEFAULT_INK_ITEM_ID,
  sanitizeCosmeticForSlot,
} from '../src/config/cosmetics.ts';
import type { ResolvedConfig } from '../src/config/gameConfig.ts';
import type {
  ClaimedAnswerRecord,
  FloorEndReason,
  MatchState,
  PlayerSetup,
  PlayerState,
  QuestionEntry,
  SceneEffectEvent,
} from '../src/engine/gameTypes.ts';
import { matchAnswer } from './matcher.ts';
import {
  sanitizeQuestionForClient,
  serverQuestionSource,
  type QuestionSourceProvider,
} from './questionBank.ts';
import { evaluateEffectiveRarity, recordAnswerPick } from './rarityEvaluator.ts';

let effectSeq = 1;
let speechSeq = 1;

function nextEffect(
  type: SceneEffectEvent['type'],
  extra: Omit<SceneEffectEvent, 'id' | 'type' | 'timestamp'> = {},
): SceneEffectEvent {
  return {
    id: effectSeq++,
    type,
    timestamp: Date.now(),
    ...extra,
  };
}

export function computeRequiredAnswers(
  floor: number,
  config: ResolvedConfig,
  availableAnswerCount: number,
): number {
  const raw = Math.round(
    config.clearBaseAnswers +
      (config.roomMaxPlayers - 2) * config.clearPerExtraPlayer +
      (floor - 1) * config.clearPerFloor,
  );
  return Math.min(availableAnswerCount, Math.max(config.minRequiredAnswers, raw));
}

export function computeFloorDuration(floor: number, config: ResolvedConfig): number {
  const raw = Math.round(
    config.floorTimerBaseSeconds +
      (config.roomMaxPlayers - 2) * config.floorTimerPerExtraPlayerSeconds -
      (floor - 1) * config.floorTimerReductionSeconds,
  );
  return Math.max(config.minFloorTimerSeconds, raw);
}

export function computeFloorBaseTurnTimer(floor: number, config: ResolvedConfig): number {
  return Math.max(
    config.minFloorBaseTurnTimerSeconds,
    config.baseTurnTimerSeconds - (floor - 1) * config.turnTimerFloorReductionSeconds,
  );
}

export function computeTurnDuration(
  floorBaseTurnTimer: number,
  accumulatedTurnReduction: number,
  earlyTypePenalized: boolean,
  config: ResolvedConfig,
): number {
  const base =
    earlyTypePenalized && config.earlyTypePenaltyEnabled
      ? Math.min(floorBaseTurnTimer, config.earlyTypeBaseTimerSeconds)
      : floorBaseTurnTimer;
  return Math.max(config.minTurnTimerSeconds, Number((base - accumulatedTurnReduction).toFixed(2)));
}

export function computePowerGain(rarity: number, streak: number, config: ResolvedConfig): number {
  const streakSteps = Math.min(config.powerMaxStreakBonusSteps, Math.max(0, streak - 1));
  const rarityMultiplier = 1 + Math.max(0, rarity - 1) * config.rarityFillScale;
  return Math.round((config.powerBaseFill + streakSteps * config.powerStreakBonus) * rarityMultiplier);
}

export function pickNextQuestion(
  usedIds: string[],
  config: ResolvedConfig,
  provider: QuestionSourceProvider = serverQuestionSource,
): { question: QuestionEntry; resetUsed: boolean } {
  const pool = provider.getQuestions(config.questionPacks);
  const unused = pool.filter((q) => !usedIds.includes(q.id));
  const source = unused.length > 0 ? unused : pool;
  const idx = Math.floor(Math.random() * source.length);
  return {
    question: source[idx],
    resetUsed: unused.length === 0,
  };
}

export function getNextAlivePlayerIndex(players: PlayerState[], currentIndex: number): number {
  if (players.length === 0) return 0;
  for (let offset = 1; offset <= players.length; offset++) {
    const idx = (currentIndex + offset) % players.length;
    if (players[idx].alive) return idx;
  }
  return currentIndex;
}

export function getAlivePlayers(players: PlayerState[]): PlayerState[] {
  return players.filter((p) => p.alive);
}

export function createInitialMatch(
  setups: PlayerSetup[],
  config: ResolvedConfig,
  provider: QuestionSourceProvider = serverQuestionSource,
  opts?: { isRanked?: boolean },
): MatchState {
  const players: PlayerState[] = setups.map((s, idx) => ({
    id: s.id,
    name: s.name.trim() || `Người chơi ${idx + 1}`,
    color: s.color,
    slotIndex: idx,
    isGuest: s.isGuest,
    elo: s.elo,
    rankedGames: s.rankedGames,
    connected: true,
    avatarDataUrl: s.skinCensored ? null : (s.avatarDataUrl ?? null),
    muted: Boolean(s.muted),
    skinCensored: Boolean(s.skinCensored),
    equippedInkId: s.isGuest ? DEFAULT_INK_ITEM_ID : sanitizeCosmeticForSlot(s.equippedInkId, 'ink'),
    equippedGrabId: s.isGuest ? DEFAULT_GRAB_ITEM_ID : sanitizeCosmeticForSlot(s.equippedGrabId, 'grab'),
    health: config.startingHealth,
    alive: true,
    power: 0,
    streak: 0,
    healedThisFloor: false,
    inkRemaining: 0,
    inkStyleId: null,
    correctAnswers: 0,
    rarestAnswer: null,
    bestStreak: 0,
    inksLanded: 0,
    grabsLanded: 0,
  }));

  const floor = 1;
  const { question } = pickNextQuestion([], config, provider);
  const floorDuration = computeFloorDuration(floor, config);
  const requiredAnswers = computeRequiredAnswers(floor, config, question.answers.length);
  const floorBaseTurnTimer = computeFloorBaseTurnTimer(floor, config);
  const turnDuration = computeTurnDuration(floorBaseTurnTimer, 0, false, config);

  return {
    phase: 'turn',
    floor,
    cutStep: 0,
    players,
    activePlayerIndex: 0,
    previousHolderIndex: null,
    currentQuestion: question,
    usedQuestionIds: [question.id],
    claimedAnswers: [],
    floorDuration,
    floorTimeRemaining: floorDuration,
    requiredAnswers,
    floorBaseTurnTimer,
    accumulatedTurnReduction: 0,
    turnDuration,
    turnTimeRemaining: turnDuration,
    earlyTypePenalized: false,
    phaseDelayRemainingMs: 0,
    playersLostHealthThisFloor: [],
    rushedArmed: false,
    rushedOverload: false,
    isRanked: Boolean(opts?.isRanked),
    lastFloorEndReason: null,
    lastResolutionBanner: null,
    winnerId: null,
    lastEffect: null,
    lastAnswerSpeech: null,
  };
}

export function addLateJoinerAtFloorOne(
  state: MatchState,
  setup: PlayerSetup,
  config: ResolvedConfig,
): MatchState {
  if (state.floor !== 1 || state.phase === 'lobby' || state.phase === 'home' || state.phase === 'victory') {
    return state;
  }
  if (state.players.some((p) => p.id === setup.id)) {
    return state;
  }
  const slotIndex = state.players.length;
  const newcomer: PlayerState = {
    id: setup.id,
    name: setup.name.trim() || `Người chơi ${slotIndex + 1}`,
    color: setup.color,
    slotIndex,
    isGuest: setup.isGuest,
    elo: setup.elo,
    rankedGames: setup.rankedGames,
    connected: true,
    avatarDataUrl: setup.skinCensored ? null : (setup.avatarDataUrl ?? null),
    muted: Boolean(setup.muted),
    skinCensored: Boolean(setup.skinCensored),
    equippedInkId: setup.isGuest
      ? DEFAULT_INK_ITEM_ID
      : sanitizeCosmeticForSlot(setup.equippedInkId, 'ink'),
    equippedGrabId: setup.isGuest
      ? DEFAULT_GRAB_ITEM_ID
      : sanitizeCosmeticForSlot(setup.equippedGrabId, 'grab'),
    health: config.startingHealth,
    alive: true,
    power: 0,
    streak: 0,
    healedThisFloor: false,
    inkRemaining: 0,
    inkStyleId: null,
    correctAnswers: 0,
    rarestAnswer: null,
    bestStreak: 0,
    inksLanded: 0,
    grabsLanded: 0,
  };
  return {
    ...state,
    players: [...state.players, newcomer],
  };
}

function applyKnock(
  state: MatchState,
  targetId: string,
  damage: number,
  config: ResolvedConfig,
  events: string[],
  effectList: SceneEffectEvent[],
): MatchState {
  const players = state.players.map((p) => ({ ...p }));
  const lostSet = new Set(state.playersLostHealthThisFloor);

  const idx = players.findIndex((p) => p.id === targetId);
  if (idx === -1 || !players[idx].alive) return state;

  players[idx].health = Math.max(0, players[idx].health - damage);
  players[idx].streak = 0;
  lostSet.add(players[idx].id);

  if (players[idx].health <= 0) {
    players[idx].alive = false;
    events.push(`${players[idx].name} đã rơi khỏi tháp!`);
    effectList.push(nextEffect('eliminate', { targetId: players[idx].id }));
  }

  const rushedArmed = lostSet.size >= config.rushedHealthLossPlayersThreshold;
  return {
    ...state,
    players,
    playersLostHealthThisFloor: Array.from(lostSet),
    rushedArmed,
  };
}

function checkVictory(state: MatchState): MatchState | null {
  const alive = getAlivePlayers(state.players);
  if (alive.length <= 1) {
    return {
      ...state,
      phase: 'victory',
      winnerId: alive[0]?.id ?? null,
      lastFloorEndReason: 'LastSurvivor',
      lastAnswerSpeech: null,
    };
  }
  return null;
}

export interface ActionOutcome {
  state: MatchState;
  messages: string[];
  accepted?: boolean;
  resolvedCanonical?: string;
  autocorrected?: boolean;
  alreadyClaimed?: boolean;
  floorEnded?: FloorEndReason;
  rarity?: number;
}

export function submitAnswerAction(
  state: MatchState,
  playerId: string,
  rawInput: string,
  config: ResolvedConfig,
  grabTargetId?: string | null,
): ActionOutcome {
  if (state.phase !== 'turn' || !state.currentQuestion) {
    return { state, messages: [] };
  }

  const actor = state.players[state.activePlayerIndex];
  if (!actor || !actor.alive || actor.id !== playerId) return { state, messages: [] };

  const claimedSet = new Set(state.claimedAnswers.map((c) => c.answerId));
  const result = matchAnswer(rawInput, state.currentQuestion, claimedSet, config);

  if (!result.matched || !result.answer) {
    const newTurnRemaining = Math.max(0, state.turnTimeRemaining - config.wrongSubmissionPenaltySeconds);
    const msg =
      result.alreadyClaimed && result.answer
        ? `Đã có người trả lời "${result.answer.canonical}" (-${config.wrongSubmissionPenaltySeconds}s)`
        : `Không khớp "${rawInput.trim()}" (-${config.wrongSubmissionPenaltySeconds}s)`;

    const nextState: MatchState = {
      ...state,
      turnTimeRemaining: newTurnRemaining,
      lastResolutionBanner: msg,
    };

    if (newTurnRemaining <= 0) {
      const burnOutcome = triggerTimeoutBurn(nextState, config);
      return {
        state: burnOutcome.state,
        messages: [msg, ...burnOutcome.messages],
        accepted: false,
        alreadyClaimed: result.alreadyClaimed,
        floorEnded: burnOutcome.floorEnded,
      };
    }

    return {
      state: nextState,
      messages: [msg],
      accepted: false,
      alreadyClaimed: result.alreadyClaimed,
    };
  }

  const effectiveRarity = evaluateEffectiveRarity(
    state.currentQuestion,
    result.answer,
    state.claimedAnswers.length,
    state.requiredAnswers,
    config,
  );
  recordAnswerPick(state.currentQuestion.id, result.answer.id);

  const wasRushedArmedBeforeAnswer = state.rushedArmed;
  const players = state.players.map((p) => ({ ...p }));
  const p = players[state.activePlayerIndex];

  p.streak += 1;
  p.bestStreak = Math.max(p.bestStreak, p.streak);
  p.correctAnswers += 1;
  if (!p.rarestAnswer || effectiveRarity > p.rarestAnswer.rarity) {
    p.rarestAnswer = { canonical: result.answer.canonical, rarity: effectiveRarity };
  }

  const powerGained = computePowerGain(effectiveRarity, p.streak, config);
  p.power = Math.min(config.powerBarMax, p.power + powerGained);

  const messages: string[] = [];
  const grabTarget = grabTargetId
    ? players.find((pl) => pl.id === grabTargetId && pl.alive && pl.id !== p.id) ?? null
    : null;

  const grabStyleId = p.isGuest
    ? DEFAULT_GRAB_ITEM_ID
    : sanitizeCosmeticForSlot(p.equippedGrabId, 'grab');

  let effect: SceneEffectEvent = nextEffect('passPot', {
    actorId: p.id,
    ...(grabTarget ? { potHitTargetId: grabTarget.id, styleId: grabStyleId } : {}),
  });

  if (p.power >= config.powerBarMax && !p.healedThisFloor && p.health < config.maxHealth) {
    p.health = Math.min(config.maxHealth, p.health + config.healAmount);
    p.healedThisFloor = true;
    p.power = config.powerUpsEnabled && config.healLeavesBarFull ? config.powerBarMax : 0;
    messages.push(`${p.name} đầy thanh năng lượng và hồi +${config.healAmount} HP!`);
    effect = nextEffect('heal', {
      actorId: p.id,
      stepIndex: state.cutStep + p.health,
      ...(grabTarget ? { potHitTargetId: grabTarget.id, styleId: grabStyleId } : {}),
    });
  }

  const claimRecord: ClaimedAnswerRecord = {
    answerId: result.answer.id,
    canonical: result.answer.canonical,
    inputText: rawInput.trim(),
    autocorrected: result.autocorrected,
    confidence: result.confidence,
    rarity: effectiveRarity,
    playerId: p.id,
    playerName: p.name,
    powerGained,
  };

  const claimedAnswers = [...state.claimedAnswers, claimRecord];
  const accumulatedTurnReduction = Number(
    (state.accumulatedTurnReduction + config.correctAnswerTurnReductionSeconds).toFixed(2),
  );

  let nextState: MatchState = {
    ...state,
    players,
    claimedAnswers,
    accumulatedTurnReduction,
    lastResolutionBanner: result.autocorrected
      ? `Chỉnh khớp "${rawInput.trim()}" → ${result.answer.canonical}`
      : `Hợp lệ: ${result.answer.canonical}`,
    lastEffect: effect,
    lastAnswerSpeech: {
      id: speechSeq++,
      playerId: p.id,
      text: result.answer.canonical,
      rarity: effectiveRarity,
    },
  };

  const vic = checkVictory(nextState);
  if (vic) {
    return {
      state: vic,
      messages,
      accepted: true,
      resolvedCanonical: result.answer.canonical,
      autocorrected: result.autocorrected,
      floorEnded: 'LastSurvivor',
      rarity: effectiveRarity,
    };
  }

  if (claimedAnswers.length >= state.requiredAnswers) {
    return {
      state: enterFloorEnd(nextState, 'Clear', config),
      messages: [...messages, `Qua Tầng ${state.floor}! (${claimedAnswers.length}/${state.requiredAnswers})`],
      accepted: true,
      resolvedCanonical: result.answer.canonical,
      autocorrected: result.autocorrected,
      floorEnded: 'Clear',
      rarity: effectiveRarity,
    };
  }

  if (wasRushedArmedBeforeAnswer) {
    return {
      state: enterFloorEnd(nextState, 'Rushed', config),
      messages: [...messages, `Tầng ${state.floor} (Rushed) kết thúc sau đáp án cuối!`],
      accepted: true,
      resolvedCanonical: result.answer.canonical,
      autocorrected: result.autocorrected,
      floorEnded: 'Rushed',
      rarity: effectiveRarity,
    };
  }

  if (nextState.floorTimeRemaining <= 0) {
    return {
      state: enterFloorEnd(nextState, 'Timer', config),
      messages: [...messages, `Hết giờ Tầng ${state.floor}!`],
      accepted: true,
      resolvedCanonical: result.answer.canonical,
      autocorrected: result.autocorrected,
      floorEnded: 'Timer',
      rarity: effectiveRarity,
    };
  }

  const nextIdx = getNextAlivePlayerIndex(nextState.players, nextState.activePlayerIndex);
  const nextHolder = nextState.players[nextIdx];
  if (grabTarget) {
    messages.push(`${p.name} dùng nồi đập ${grabTarget.name} rồi chuyền cho ${nextHolder.name}!`);
  }
  nextState = {
    ...nextState,
    phase: 'passing',
    previousHolderIndex: nextState.activePlayerIndex,
    activePlayerIndex: nextIdx,
    earlyTypePenalized: false,
    phaseDelayRemainingMs: grabTarget ? Math.max(config.potPassDelayMs, 1550) : config.potPassDelayMs,
    lastEffect: nextEffect('passPot', {
      actorId: p.id,
      targetId: nextHolder.id,
      ...(grabTarget ? { potHitTargetId: grabTarget.id, styleId: grabStyleId } : {}),
    }),
  };

  return {
    state: nextState,
    messages,
    accepted: true,
    resolvedCanonical: result.answer.canonical,
    autocorrected: result.autocorrected,
    rarity: effectiveRarity,
  };
}

export function triggerTimeoutBurn(state: MatchState, config: ResolvedConfig): ActionOutcome {
  if (state.phase !== 'turn') return { state, messages: [] };
  const holder = state.players[state.activePlayerIndex];
  if (!holder || !holder.alive) return { state, messages: [] };

  const wasRushedArmed = state.rushedArmed;
  const messages: string[] = [`${holder.name} hết giờ trả lời! (-1 HP)`];
  const effectList: SceneEffectEvent[] = [
    nextEffect('burn', { targetId: holder.id, stepIndex: state.cutStep + holder.health }),
  ];

  let nextState = applyKnock(state, holder.id, 1, config, messages, effectList);
  nextState = {
    ...nextState,
    lastResolutionBanner: `${holder.name} mất 1 HP!`,
    lastEffect: effectList[effectList.length - 1],
  };

  const vic = checkVictory(nextState);
  if (vic) {
    return { state: vic, messages, floorEnded: 'LastSurvivor' };
  }

  if (
    wasRushedArmed &&
    nextState.playersLostHealthThisFloor.length >= config.rushedHealthLossPlayersThreshold + 1
  ) {
    const nextFloor = state.floor + 1;
    return {
      state: {
        ...enterFloorEnd(nextState, 'Rushed', config, true),
        phaseDelayRemainingMs: Math.min(config.floorTransitionMs, 1150),
      },
      messages: [
        ...messages,
        `Người thứ 3 mất máu khi Rushed! Lên thẳng Tầng ${nextFloor}!`,
      ],
      floorEnded: 'Rushed',
    };
  }

  if (nextState.floorTimeRemaining <= 0) {
    return {
      state: enterFloorEnd(nextState, 'Timer', config),
      messages: [...messages, `Hết giờ Tầng ${state.floor}!`],
      floorEnded: 'Timer',
    };
  }

  return {
    state: {
      ...nextState,
      phase: 'burn',
      phaseDelayRemainingMs: config.burnAnimationMs,
    },
    messages,
  };
}

export function finishBurnAndPassPot(state: MatchState, config: ResolvedConfig): MatchState {
  if (state.phase !== 'burn') return state;
  const vic = checkVictory(state);
  if (vic) return vic;

  const holder = state.players[state.activePlayerIndex];
  const nextIdx = getNextAlivePlayerIndex(state.players, state.activePlayerIndex);
  return {
    ...state,
    phase: 'passing',
    previousHolderIndex: state.activePlayerIndex,
    activePlayerIndex: nextIdx,
    earlyTypePenalized: false,
    phaseDelayRemainingMs: config.potPassDelayMs,
    lastEffect: nextEffect('passPot', {
      actorId: holder?.id,
      targetId: state.players[nextIdx]?.id,
    }),
  };
}

export function finishPotPass(state: MatchState, config: ResolvedConfig): MatchState {
  if (state.phase !== 'passing') return state;
  const turnDuration = computeTurnDuration(
    state.floorBaseTurnTimer,
    state.accumulatedTurnReduction,
    state.earlyTypePenalized,
    config,
  );
  return {
    ...state,
    phase: 'turn',
    turnDuration,
    turnTimeRemaining: turnDuration,
    phaseDelayRemainingMs: 0,
  };
}

export function enterFloorEnd(
  state: MatchState,
  reason: FloorEndReason,
  config: ResolvedConfig,
  rushedOverload = false,
): MatchState {
  return {
    ...state,
    phase: 'floorEnd',
    lastFloorEndReason: reason,
    rushedOverload,
    phaseDelayRemainingMs: config.floorTransitionMs,
    lastResolutionBanner: rushedOverload
      ? `Quá tải Rushed — leo lên Tầng ${state.floor + 1}!`
      : `Kết thúc Tầng ${state.floor}`,
  };
}

export function advanceToNextFloor(
  state: MatchState,
  config: ResolvedConfig,
  provider: QuestionSourceProvider = serverQuestionSource,
): { state: MatchState; messages: string[] } {
  const nextFloor = state.floor + 1;
  const messages: string[] = [];

  const cutStep = state.cutStep + 1;
  const resetInterval = Math.max(1, config.healResetIntervalFloors);
  const shouldResetHeal = nextFloor % resetInterval === 0;
  const players = state.players.map((p) =>
    p.alive
      ? {
          ...p,
          healedThisFloor: shouldResetHeal ? false : p.healedThisFloor,
        }
      : { ...p },
  );

  const vic = checkVictory({ ...state, players });
  if (vic) {
    return { state: vic, messages };
  }

  const { question, resetUsed } = pickNextQuestion(state.usedQuestionIds, config, provider);
  const usedQuestionIds = resetUsed ? [question.id] : [...state.usedQuestionIds, question.id];
  const floorDuration = computeFloorDuration(nextFloor, config);
  const requiredAnswers = computeRequiredAnswers(nextFloor, config, question.answers.length);
  const floorBaseTurnTimer = computeFloorBaseTurnTimer(nextFloor, config);
  const nextActiveIdx = getNextAlivePlayerIndex(players, state.activePlayerIndex);
  const turnDuration = computeTurnDuration(floorBaseTurnTimer, 0, false, config);

  if (shouldResetHeal) {
    messages.push(`Đã lên tới Tầng ${nextFloor} — lượt hồi HP đã được làm mới!`);
  }

  return {
    state: {
      ...state,
      phase: 'turn',
      floor: nextFloor,
      cutStep,
      players,
      activePlayerIndex: nextActiveIdx,
      previousHolderIndex: state.activePlayerIndex,
      currentQuestion: question,
      usedQuestionIds,
      claimedAnswers: [],
      floorDuration,
      floorTimeRemaining: floorDuration,
      requiredAnswers,
      floorBaseTurnTimer,
      accumulatedTurnReduction: 0,
      turnDuration,
      turnTimeRemaining: turnDuration,
      earlyTypePenalized: false,
      phaseDelayRemainingMs: 0,
      playersLostHealthThisFloor: [],
      rushedArmed: false,
      rushedOverload: false,
      lastFloorEndReason: null,
      lastResolutionBanner: `Tầng ${nextFloor}`,
      lastEffect: nextEffect('floorAdvance', {
        actorId: state.players[state.activePlayerIndex]?.id,
        targetId: players[nextActiveIdx]?.id,
      }),
      lastAnswerSpeech: null,
    },
    messages,
  };
}

export function completeGrabBeatdown(
  state: MatchState,
  actorId: string,
  targetId: string,
  config: ResolvedConfig,
): ActionOutcome {
  if (state.phase === 'home' || state.phase === 'lobby' || state.phase === 'victory') {
    return { state, messages: [] };
  }
  const actor = state.players.find((p) => p.id === actorId);
  const targetIdx = state.players.findIndex((p) => p.id === targetId);
  const target = targetIdx >= 0 ? state.players[targetIdx] : null;
  if (!actor || !actor.alive || !target || !target.alive || actor.id === target.id) {
    return { state, messages: [] };
  }

  const players = state.players.map((p) =>
    p.id === actor.id ? { ...p, grabsLanded: p.grabsLanded + 1 } : { ...p },
  );

  const grabStyleId = actor.isGuest
    ? DEFAULT_GRAB_ITEM_ID
    : sanitizeCosmeticForSlot(actor.equippedGrabId, 'grab');

  const messages: string[] = [
    `${actor.name} dứt điểm Túm — ${target.name} rớt 1 bậc! (-1 HP)`,
  ];
  const effectList: SceneEffectEvent[] = [
    nextEffect('grabKnock', { actorId: actor.id, targetId: target.id, styleId: grabStyleId }),
  ];

  let nextState = applyKnock(
    { ...state, players },
    target.id,
    1,
    config,
    messages,
    effectList,
  );
  nextState = {
    ...nextState,
    lastResolutionBanner: `${target.name} rớt 1 bậc sau đòn Túm! (-1 HP)`,
    lastEffect: effectList[effectList.length - 1],
  };

  const vic = checkVictory(nextState);
  if (vic) {
    return { state: vic, messages, floorEnded: 'LastSurvivor' };
  }

  const updatedTarget = nextState.players[targetIdx];
  if (
    updatedTarget &&
    !updatedTarget.alive &&
    nextState.activePlayerIndex === targetIdx &&
    (nextState.phase === 'turn' || nextState.phase === 'burn')
  ) {
    const nextIdx = getNextAlivePlayerIndex(nextState.players, targetIdx);
    const nextHolder = nextState.players[nextIdx];
    nextState = {
      ...nextState,
      phase: 'passing',
      previousHolderIndex: targetIdx,
      activePlayerIndex: nextIdx,
      earlyTypePenalized: false,
      phaseDelayRemainingMs: config.potPassDelayMs,
      lastEffect: nextEffect('passPot', {
        actorId: target.id,
        targetId: nextHolder?.id,
      }),
    };
  }

  return { state: nextState, messages };
}

export function useInkAbility(
  state: MatchState,
  actorId: string,
  targetId: string,
  config: ResolvedConfig,
): ActionOutcome {
  if (!config.powerUpsEnabled) {
    return { state, messages: ['Kỹ năng đặc biệt đang tắt trong phòng này.'] };
  }
  if (state.phase !== 'turn' && state.phase !== 'passing') {
    return { state, messages: [] };
  }
  const actor = state.players.find((p) => p.id === actorId);
  if (!actor || !actor.alive) return { state, messages: [] };
  if (actor.power < config.abilityCosts.ink) {
    return { state, messages: [`Cần ${config.abilityCosts.ink} điểm năng lượng để Ném Mực.`] };
  }

  const target = state.players.find((p) => p.id === targetId && p.alive && p.id !== actor.id);
  if (!target) {
    return { state, messages: ['Mục tiêu Ném Mực không hợp lệ!'] };
  }

  const inkStyleId = actor.isGuest
    ? DEFAULT_INK_ITEM_ID
    : sanitizeCosmeticForSlot(actor.equippedInkId, 'ink');

  const players = state.players.map((p) => {
    if (p.id === actor.id) {
      return {
        ...p,
        power: p.power - config.abilityCosts.ink,
        inksLanded: p.inksLanded + 1,
      };
    }
    if (p.id === target.id) {
      return {
        ...p,
        inkRemaining: config.inkDurationSeconds,
        inkStyleId,
      };
    }
    return { ...p };
  });

  const msg = `${actor.name} ném bóng mực trúng ${target.name}! (${config.inkDurationSeconds}s)`;
  return {
    state: {
      ...state,
      players,
      lastResolutionBanner: msg,
      lastEffect: nextEffect('ink', {
        actorId: actor.id,
        targetId: target.id,
        styleId: inkStyleId,
      }),
    },
    messages: [msg],
  };
}

export function activateGrabAbility(
  state: MatchState,
  actorId: string,
  config: ResolvedConfig,
): { outcome: ActionOutcome; activated: boolean } {
  if (!config.powerUpsEnabled) {
    return {
      outcome: { state, messages: ['Kỹ năng đặc biệt đang tắt trong phòng này.'] },
      activated: false,
    };
  }
  if (state.phase !== 'turn' && state.phase !== 'passing') {
    return {
      outcome: { state, messages: ['Kỹ năng Túm chỉ dùng được trong trận đấu.'] },
      activated: false,
    };
  }
  const active = state.players[state.activePlayerIndex];
  const actor = state.players.find((p) => p.id === actorId);
  if (!actor || !actor.alive || actor.power < config.abilityCosts.grab) {
    return {
      outcome: { state, messages: [`Cần ${config.abilityCosts.grab} năng lượng để Túm.`] },
      activated: false,
    };
  }
  if (state.phase === 'turn' && active && actor.id === active.id) {
    return {
      outcome: { state, messages: ['Kỹ năng Túm chỉ dùng được khi chưa tới lượt bạn.'] },
      activated: false,
    };
  }

  const grabStyleId = actor.isGuest
    ? DEFAULT_GRAB_ITEM_ID
    : sanitizeCosmeticForSlot(actor.equippedGrabId, 'grab');

  const players = state.players.map((p) =>
    p.id === actor.id ? { ...p, power: p.power - config.abilityCosts.grab } : { ...p },
  );

  const msg = `${actor.name} đã kích hoạt Túm trong ${config.grabDurationSeconds} giây!`;
  return {
    outcome: {
      state: {
        ...state,
        players,
        lastResolutionBanner: msg,
        lastEffect: nextEffect('grab', { actorId: actor.id, styleId: grabStyleId }),
      },
      messages: [msg],
    },
    activated: true,
  };
}

export function useSkipTurnAbility(
  state: MatchState,
  actorId: string,
  config: ResolvedConfig,
): ActionOutcome {
  if (!config.powerUpsEnabled) {
    return { state, messages: ['Kỹ năng đặc biệt đang tắt trong phòng này.'] };
  }
  if (state.phase !== 'turn') return { state, messages: [] };
  const actor = state.players[state.activePlayerIndex];
  if (!actor || !actor.alive || actor.id !== actorId) return { state, messages: [] };
  if (actor.power < config.abilityCosts.skip) {
    return { state, messages: [`Cần ${config.abilityCosts.skip} năng lượng để Bỏ lượt.`] };
  }

  const nextIdx = getNextAlivePlayerIndex(state.players, state.activePlayerIndex);
  const nextPlayer = state.players[nextIdx];
  if (!nextPlayer || nextPlayer.id === actor.id) {
    return { state, messages: ['Không còn người chơi khác để chuyền nồi!'] };
  }

  const players = state.players.map((p) =>
    p.id === actor.id ? { ...p, power: p.power - config.abilityCosts.skip } : { ...p },
  );

  const msg = `${actor.name} ném thẳng nồi sang ${nextPlayer.name}!`;
  return {
    state: {
      ...state,
      players,
      phase: 'passing',
      previousHolderIndex: state.activePlayerIndex,
      activePlayerIndex: nextIdx,
      earlyTypePenalized: false,
      phaseDelayRemainingMs: config.potPassDelayMs,
      lastResolutionBanner: msg,
      lastEffect: nextEffect('skipTurn', { actorId: actor.id, targetId: nextPlayer.id }),
    },
    messages: [msg],
  };
}

export function eliminateDisconnectedPlayer(
  state: MatchState,
  playerId: string,
  config: ResolvedConfig,
): ActionOutcome {
  if (state.phase === 'home' || state.phase === 'lobby' || state.phase === 'victory') {
    return { state, messages: [] };
  }
  const idx = state.players.findIndex((p) => p.id === playerId);
  if (idx < 0 || !state.players[idx].alive) return { state, messages: [] };

  const target = state.players[idx];
  const players = state.players.map((p, i) =>
    i === idx
      ? { ...p, alive: false, health: 0, connected: false, inkRemaining: 0, inkStyleId: null }
      : { ...p },
  );
  const messages = [`${target.name} đã rời trận và rơi khỏi tháp!`];
  let nextState: MatchState = {
    ...state,
    players,
    lastEffect: nextEffect('eliminate', { targetId: target.id }),
  };

  const vic = checkVictory(nextState);
  if (vic) {
    return { state: vic, messages, floorEnded: 'LastSurvivor' };
  }

  if (nextState.activePlayerIndex === idx && (nextState.phase === 'turn' || nextState.phase === 'burn')) {
    const nextIdx = getNextAlivePlayerIndex(nextState.players, idx);
    const nextHolder = nextState.players[nextIdx];
    nextState = {
      ...nextState,
      phase: 'passing',
      previousHolderIndex: idx,
      activePlayerIndex: nextIdx,
      earlyTypePenalized: false,
      phaseDelayRemainingMs: config.potPassDelayMs,
      lastEffect: nextEffect('passPot', { actorId: target.id, targetId: nextHolder?.id }),
    };
  }

  return { state: nextState, messages };
}

export function sanitizeMatchStateForClient(state: MatchState): MatchState {
  return {
    ...state,
    currentQuestion: sanitizeQuestionForClient(state.currentQuestion),
  };
}
