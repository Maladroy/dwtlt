import { RARITY_TIERS, type RarityTierConfig, type ResolvedConfig } from '../config/gameConfig.ts';
import type { MatchState, PlayerState } from './gameTypes.ts';

export type RarityStyle = RarityTierConfig;

export function getRarityStyle(rarity: number): RarityStyle {
  for (let i = 0; i < RARITY_TIERS.length; i++) {
    if (rarity >= RARITY_TIERS[i].minRarity) {
      return RARITY_TIERS[i];
    }
  }
  return RARITY_TIERS[RARITY_TIERS.length - 1];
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
