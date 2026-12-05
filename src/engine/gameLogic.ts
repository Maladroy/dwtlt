import { RARITY_TIERS, type GameConfig, type RarityTierConfig, type ResolvedConfig } from '../config/gameConfig.ts';
import type { MatchState, PlayerState } from './gameTypes.ts';

export type RarityStyle = RarityTierConfig;

// A live floor always starts with at least one alive player.
export function computeFloorRules(
  alivePlayers: number,
  answerCount: number,
  config: Pick<GameConfig, 'extraAnswers' | 'secondsPerAnswer' | 'maxAnswerShare'>,
): Pick<MatchState, 'requiredAnswers' | 'floorDuration' | 'hpLossPenalty'> {
  const requiredAnswers = Math.max(1, Math.min(
    alivePlayers + config.extraAnswers,
    Math.ceil(answerCount * config.maxAnswerShare),
  ));
  const floorDuration = requiredAnswers * config.secondsPerAnswer;
  return { requiredAnswers, floorDuration, hpLossPenalty: floorDuration / alivePlayers };
}

export function getRarityStyle(rarity: number): RarityStyle {
  for (let i = 0; i < RARITY_TIERS.length; i++) {
    if (rarity >= RARITY_TIERS[i].minRarity) {
      return RARITY_TIERS[i];
    }
  }
  return RARITY_TIERS[RARITY_TIERS.length - 1];
}

export function fifoDowngrade(rarity: number): number {
  if (getRarityStyle(rarity).tier < 6) return rarity;
  const tier6 = RARITY_TIERS.find((t) => t.tier === 6);
  const tier5 = RARITY_TIERS.find((t) => t.tier === 5);
  if (!tier6) return rarity;
  const capped = Number((tier6.minRarity - 0.01).toFixed(2));
  return tier5 ? Math.max(tier5.minRarity, capped) : capped;
}

export function getValidInkTargets(state: MatchState, actorId: string): PlayerState[] {
  const actor = state.players.find((p) => p.id === actorId);
  if (!actor || !actor.alive) return [];
  return state.players.filter((p) => p.id !== actor.id && p.alive);
}

export function isValidGrabTarget(actorId: string, target: PlayerState | null | undefined): target is PlayerState {
  return Boolean(target && target.id !== actorId && target.alive && target.health > 1);
}

export function getInkActor(
  state: MatchState,
  config: ResolvedConfig,
  localPlayerId?: string,
): PlayerState | null {
  if (!config.powerUpsEnabled) return null;
  if (state.phase !== 'turn' && state.phase !== 'passing') return null;
  if (!localPlayerId) return null;
  const localPlayer = state.players.find((p) => p.id === localPlayerId);
  if (!localPlayer || !localPlayer.alive || localPlayer.power < config.abilityCosts.ink) {
    return null;
  }
  return localPlayer;
}

export function getOffTurnGrabActor(
  state: MatchState,
  config: ResolvedConfig,
  localPlayerId?: string,
): PlayerState | null {
  if (!config.powerUpsEnabled) return null;
  if (state.phase !== 'turn' && state.phase !== 'passing') return null;
  if (!localPlayerId) return null;
  const active = state.players[state.activePlayerIndex];
  const localPlayer = state.players.find((p) => p.id === localPlayerId);
  if (!localPlayer || !localPlayer.alive || localPlayer.power < config.abilityCosts.grab) {
    return null;
  }
  if (state.phase === 'turn' && active && localPlayer.id === active.id) {
    return null;
  }
  if (!state.players.some((p) => isValidGrabTarget(localPlayer.id, p))) return null;
  return localPlayer;
}
