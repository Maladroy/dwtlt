import assert from 'node:assert/strict';
import { test } from 'node:test';
import { InMemoryUserRepository } from '../../server/db/userRepository.ts';
import { activateGrabAbility, completeGrabBeatdown, createInitialMatch, useInkAbility } from '../../server/gameEngine.ts';
import {
  DEFAULT_LOADOUT, getCosmeticById, getEquippedGrabStyle, getEquippedInkStyle, resolveOwnedLoadout, sanitizeLoadout,
} from '../../src/config/cosmetics.ts';
import { resolveGameConfig } from '../../src/config/gameConfig.ts';

test('equipping changes only the object’s own slot and never grants an item', async () => {
  const repo = new InMemoryUserRepository();
  const user = await repo.upsertDiscordUser({ discordId: '1', username: 'Climber' });
  const other = await repo.upsertDiscordUser({ discordId: '2', username: 'Peer' });
  const initial = await repo.getInventory(user.id);
  assert.deepEqual(initial, { ...DEFAULT_LOADOUT, items: [] });
  assert.deepEqual(await repo.equipItem(user.id, 'soap_romano'), { ok: false, status: 403, error: 'Bạn chưa sở hữu vật phẩm này.' });

  await repo.recordAchievementProgress([
    { userId: user.id, achievementId: 'streak_4', value: 7 },
    { userId: user.id, achievementId: 'streak_7', value: 7 },
  ]);
  for (let day = 1; day <= 19; day += 2) await repo.recordDailyLogin(user.id, Date.UTC(2026, 0, day));

  for (const id of ['soap_romano', 'wind_fan', 'jade_coat']) {
    assert.ok((await repo.equipItem(user.id, id)).ok);
  }
  const equipped = await repo.getInventory(user.id);
  assert.deepEqual(equipped?.items, [{ id: 'soap_romano' }, { id: 'wind_fan' }, { id: 'amber_cap' }, { id: 'jade_coat' }]);
  assert.equal(equipped.equippedTorsoId, 'jade_coat');
  assert.equal(equipped.equippedHeadId, 'wind_fan');
  const denied = await repo.equipItem(user.id, 'black_marker');
  assert.ok(!denied.ok);
  assert.equal(denied.status, 403);
  const preset = await repo.equipItem(user.id, 'ink_steam');
  assert.ok(!preset.ok);
  assert.equal(preset.status, 400);
  await repo.upsertDiscordUser({ discordId: '1', username: 'Returning' });
  assert.deepEqual(await repo.getInventory(user.id), equipped);
  assert.deepEqual(await repo.getInventory(other.id), initial);
  assert.deepEqual(await repo.equipItem(user.id, null, 'torso'), { ok: true, inventory: { ...equipped, equippedTorsoId: null } });
  assert.equal((await repo.getProfile(user.id))?.equippedTorsoId, null);
  assert.equal((await repo.getProfile(user.id))?.equippedHeadId, 'wind_fan');
});

test('empty or mismatched loadouts cannot resolve to unowned or cross-slot visuals', () => {
  assert.deepEqual(resolveOwnedLoadout({ equippedTorsoId: 'soap_romano', equippedHeadId: 'wind_fan' }, []), DEFAULT_LOADOUT);
  assert.deepEqual(resolveOwnedLoadout({ equippedTorsoId: 'wind_fan', equippedHeadId: 'soap_romano' }, [
    { id: 'soap_romano' }, { id: 'wind_fan' },
  ]), DEFAULT_LOADOUT);
  assert.equal(getEquippedInkStyle({ equippedTorsoId: 'jade_coat' }), 'ink_classic');
  assert.equal(getEquippedGrabStyle({ equippedHeadId: 'amber_cap' }), 'grab_classic');
  const legacyDefaults = { equippedTorsoId: 'neon_ink_bottle', equippedHeadId: 'boxing_gloves' };
  assert.deepEqual(sanitizeLoadout(legacyDefaults), DEFAULT_LOADOUT);
  assert.equal(getCosmeticById('neon_ink_bottle'), undefined);
  assert.equal(getCosmeticById('boxing_gloves'), undefined);
  assert.equal(getEquippedInkStyle(legacyDefaults), 'ink_classic');
  assert.equal(getEquippedGrabStyle(legacyDefaults), 'grab_classic');
});

test('Ink is target-only and changing equipment does not change skill costs, duration, or damage', () => {
  const config = resolveGameConfig({ maxPlayers: 3, powerUpsEnabled: true });
  const initial = createInitialMatch([
    { id: 'caster', name: 'Caster', color: '#ff5fa8', equippedTorsoId: 'soap_romano', equippedHeadId: 'wind_fan' },
    { id: 'target', name: 'Target', color: '#38bdf8' },
    { id: 'guest', name: 'Guest', color: '#10b981', isGuest: true, equippedTorsoId: 'soap_romano', equippedHeadId: 'wind_fan' },
  ], config);
  assert.equal(initial.players[2].equippedTorsoId, null);
  assert.equal(initial.players[2].equippedHeadId, null);
  const charged = { ...initial, phase: 'turn' as const, players: initial.players.map((p) => ({ ...p, power: config.powerBarMax })) };
  const appearanceOnly = {
    ...charged, players: charged.players.map((p) => p.id === 'caster' ? {
      ...p, equippedTorsoId: 'jade_coat' as const, equippedHeadId: 'amber_cap' as const,
    } : p),
  };

  for (const [state, ink, grab] of [[charged, 'ink_steam', 'grab_cyclone'], [appearanceOnly, 'ink_classic', 'grab_classic']] as const) {
    const hit = useInkAbility(state, 'caster', 'target', config).state;
    assert.equal(hit.lastEffect?.styleId, ink);
    assert.equal(hit.players[1].inkStyleId, ink);
    assert.equal(hit.players[1].inkRemaining, config.inkDurationSeconds);
    assert.equal(hit.players[0].power, config.powerBarMax - config.abilityCosts.ink);
    assert.equal(hit.players[0].inkRemaining, 0);
    assert.equal(hit.players[2].inkRemaining, 0);

    const start = activateGrabAbility({ ...state, activePlayerIndex: 1 }, 'caster', config);
    assert.ok(start.activated);
    assert.equal(start.outcome.state.lastEffect?.styleId, grab);
    assert.equal(start.outcome.state.players[0].power, config.powerBarMax - config.abilityCosts.grab);
    const finish = completeGrabBeatdown(start.outcome.state, 'caster', 'target', config).state;
    assert.equal(finish.lastEffect?.styleId, grab);
    assert.equal(finish.players[1].health, state.players[1].health - 1);
  }
});