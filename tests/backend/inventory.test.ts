import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { InMemoryUserRepository } from '../../server/db/userRepository.ts';
import {
  activateGrabAbility,
  completeGrabBeatdown,
  createInitialMatch,
  useInkAbility,
} from '../../server/gameEngine.ts';
import type { QuestionSourceProvider } from '../../server/questionBank.ts';
import { RoomManager } from '../../server/roomManager.ts';
import {
  COSMETIC_CATALOG,
  DEFAULT_GRAB_ITEM_ID,
  DEFAULT_INK_ITEM_ID,
} from '../../src/config/cosmetics.ts';
import { resolveGameConfig } from '../../src/config/gameConfig.ts';
import type { PlayerSetup, QuestionEntry } from '../../src/engine/gameTypes.ts';
import { startIsolatedTestServer, type TestServerHandle } from '../e2e/serverTestHarness.ts';

const TEST_QUESTION: QuestionEntry = {
  id: 'q_inv_1',
  prompt: 'Inventory Test',
  category: 'Science',
  pack: 'science-nature',
  hint: 'Test',
  answers: Array.from({ length: 6 }, (_, i) => ({
    id: `inv_ans_${i}`,
    canonical: `Ans${i}`,
    aliases: [],
    rarity: 1.5,
  })),
};

const TEST_PROVIDER: QuestionSourceProvider = {
  getQuestions: () => [TEST_QUESTION],
};

describe('Inventory System & Modular Cosmetic VFX (Backend)', () => {
  let srv: TestServerHandle;

  before(async () => {
    srv = await startIsolatedTestServer();
  });

  after(async () => {
    await srv.stop();
  });

  it('seeds starter inventory for Discord accounts and validates equip slot/item ownership', async () => {
    const repo = new InMemoryUserRepository();
    const user = await repo.upsertDiscordUser({
      discordId: '111222333444555666',
      username: 'CosmeticTester',
    });

    assert.equal(user.equippedInkId, DEFAULT_INK_ITEM_ID);
    assert.equal(user.equippedGrabId, DEFAULT_GRAB_ITEM_ID);

    const inv = await repo.getInventory(user.id);
    assert.ok(inv);
    assert.equal(inv.items.length, COSMETIC_CATALOG.length);

    // Invalid slot rejected
    const badSlot = await repo.equipItem(user.id, 'hat', 'ink_steam');
    assert.equal(badSlot.ok, false);
    if (!badSlot.ok) assert.equal(badSlot.status, 400);

    // Slot mismatch rejected (grab item into ink slot)
    const mismatch = await repo.equipItem(user.id, 'ink', 'grab_cyclone');
    assert.equal(mismatch.ok, false);
    if (!mismatch.ok) assert.equal(mismatch.status, 400);

    // Nonexistent item rejected
    const missing = await repo.equipItem(user.id, 'ink', 'ink_nonexistent');
    assert.equal(missing.ok, false);
    if (!missing.ok) assert.equal(missing.status, 400);

    // Valid ink + grab equip succeeds and persists
    const equipInk = await repo.equipItem(user.id, 'ink', 'ink_steam');
    assert.equal(equipInk.ok, true);
    if (equipInk.ok) {
      assert.equal(equipInk.inventory.equippedInkId, 'ink_steam');
      assert.equal(equipInk.profile.equippedInkId, 'ink_steam');
    }

    const equipGrab = await repo.equipItem(user.id, 'grab', 'grab_phantom');
    assert.equal(equipGrab.ok, true);
    if (equipGrab.ok) {
      assert.equal(equipGrab.inventory.equippedGrabId, 'grab_phantom');
      assert.equal(equipGrab.profile.equippedGrabId, 'grab_phantom');
    }

    const stats = await repo.getAuthoritativeStats(user.id);
    assert.equal(stats.equippedInkId, 'ink_steam');
    assert.equal(stats.equippedGrabId, 'grab_phantom');
  });

  it('HTTP /api/inventory routes reject unauthenticated (401) and guest (403) callers', async () => {
    const unauthGet = await fetch(`${srv.baseUrl}/api/inventory`);
    assert.equal(unauthGet.status, 401);

    const unauthEquip = await fetch(`${srv.baseUrl}/api/inventory/equip`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slot: 'ink', itemId: 'ink_steam' }),
    });
    assert.equal(unauthEquip.status, 401);

    const guestRes = await fetch(`${srv.baseUrl}/api/session/guest`, { method: 'POST' });
    const guest = (await guestRes.json()) as { token: string };

    const guestGet = await fetch(`${srv.baseUrl}/api/inventory`, {
      headers: { Authorization: `Bearer ${guest.token}` },
    });
    assert.equal(guestGet.status, 403);

    const guestEquip = await fetch(`${srv.baseUrl}/api/inventory/equip`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${guest.token}`,
      },
      body: JSON.stringify({ slot: 'ink', itemId: 'ink_steam' }),
    });
    assert.equal(guestEquip.status, 403);
  });

  it('applies equipped Ink ONLY to target player and locks guest accounts to defaults in gameEngine', () => {
    const cfg = resolveGameConfig({ maxPlayers: 4, powerUpsEnabled: true });
    const setups: PlayerSetup[] = [
      {
        id: 'discord:caster',
        name: 'Caster',
        color: '#ff5fa8',
        isGuest: false,
        equippedInkId: 'ink_mosaic',
        equippedGrabId: 'grab_cyclone',
      },
      {
        id: 'discord:target',
        name: 'Target',
        color: '#38bdf8',
        isGuest: false,
        equippedInkId: 'ink_bar',
        equippedGrabId: 'grab_slam',
      },
      {
        id: 'guest_spoof',
        name: 'GuestSpoofer',
        color: '#10b981',
        isGuest: true,
        // Attempting to spoof custom items onto a guest must be ignored
        equippedInkId: 'ink_tone',
        equippedGrabId: 'grab_phantom',
      },
    ];

    const initial = createInitialMatch(setups, cfg, TEST_PROVIDER);
    assert.equal(initial.players[0].equippedInkId, 'ink_mosaic');
    assert.equal(initial.players[0].equippedGrabId, 'grab_cyclone');
    assert.equal(initial.players[2].equippedInkId, DEFAULT_INK_ITEM_ID);
    assert.equal(initial.players[2].equippedGrabId, DEFAULT_GRAB_ITEM_ID);

    const charged = {
      ...initial,
      players: initial.players.map((p) => ({ ...p, power: 100 })),
    };

    // Caster uses Ink on Target: only Target gets inkRemaining & Caster's equipped inkStyleId
    const inkOut = useInkAbility(charged, 'discord:caster', 'discord:target', cfg);
    const casterAfter = inkOut.state.players.find((p) => p.id === 'discord:caster')!;
    const targetAfter = inkOut.state.players.find((p) => p.id === 'discord:target')!;
    const bystanderAfter = inkOut.state.players.find((p) => p.id === 'guest_spoof')!;

    assert.equal(targetAfter.inkRemaining, cfg.inkDurationSeconds);
    assert.equal(targetAfter.inkStyleId, 'ink_mosaic');
    assert.equal(casterAfter.inkRemaining, 0);
    assert.equal(casterAfter.inkStyleId, null);
    assert.equal(bystanderAfter.inkRemaining, 0);
    assert.equal(bystanderAfter.inkStyleId, null);
    assert.equal(inkOut.state.lastEffect?.type, 'ink');
    assert.equal(inkOut.state.lastEffect?.styleId, 'ink_mosaic');

    // Off-turn Grab from Bystander (guest) uses default grab_classic;
    // Let's also test off-turn Grab from Caster after advancing activePlayerIndex to Target
    const offTurnReady = { ...inkOut.state, activePlayerIndex: 1 };
    const grabActivate = activateGrabAbility(offTurnReady, 'discord:caster', cfg);
    assert.equal(grabActivate.activated, true);
    assert.equal(grabActivate.outcome.state.lastEffect?.type, 'grab');
    assert.equal(grabActivate.outcome.state.lastEffect?.styleId, 'grab_cyclone');

    const grabDone = completeGrabBeatdown(
      grabActivate.outcome.state,
      'discord:caster',
      'discord:target',
      cfg,
    );
    assert.equal(grabDone.state.lastEffect?.type, 'grabKnock');
    assert.equal(grabDone.state.lastEffect?.styleId, 'grab_cyclone');
  });

  it('RoomManager preloads Discord cosmetics and live-syncs updates via updatePlayerCosmetics while isolating guests', async () => {
    const repo = new InMemoryUserRepository();
    const u1 = await repo.upsertDiscordUser({ discordId: '555666777888999000', username: 'VipHost' });
    await repo.equipItem(u1.id, 'ink', 'ink_tone');
    await repo.equipItem(u1.id, 'grab', 'grab_slam');

    const rm = new RoomManager({ userRepository: repo });
    try {
      await rm.preloadPlayerStats(u1.id, false);
      const session = rm.createRoom(u1.id, { name: u1.username }, { isPublic: true, isGuest: false });
      assert.equal(session.players[0].equippedInkId, 'ink_tone');
      assert.equal(session.players[0].equippedGrabId, 'grab_slam');

      // Guest joins -> locked to defaults
      const joinRes = rm.validateJoinRoom(session.code, 'guest_room_1', true);
      assert.equal(joinRes.ok, true);
      if (joinRes.ok) {
        const guestPlayer = joinRes.room.players.find((p) => p.id === 'guest_room_1')!;
        assert.equal(guestPlayer.equippedInkId, DEFAULT_INK_ITEM_ID);
        assert.equal(guestPlayer.equippedGrabId, DEFAULT_GRAB_ITEM_ID);
      }

      // Live equip update propagates to active room session
      await repo.equipItem(u1.id, 'ink', 'ink_bar');
      await repo.equipItem(u1.id, 'grab', 'grab_phantom');
      rm.updatePlayerCosmetics(u1.id, 'ink_bar', 'grab_phantom');

      const listingAfterLive = rm.listPublicRooms().find((r) => r.code === session.code)!;
      const updatedHost = listingAfterLive.climbers.find((p) => p.id === u1.id)!;
      assert.equal(updatedHost.equippedInkId, 'ink_bar');
      assert.equal(updatedHost.equippedGrabId, 'grab_phantom');

      // Guest cannot be overridden by updatePlayerCosmetics even if called directly
      rm.updatePlayerCosmetics('guest_room_1', 'ink_steam', 'grab_cyclone');
      const listingAfterGuestAttempt = rm.listPublicRooms().find((r) => r.code === session.code)!;
      const stillGuest = listingAfterGuestAttempt.climbers.find((p) => p.id === 'guest_room_1')!;
      assert.equal(stillGuest.equippedInkId, DEFAULT_INK_ITEM_ID);
      assert.equal(stillGuest.equippedGrabId, DEFAULT_GRAB_ITEM_ID);
    } finally {
      const internal = rm as unknown as {
        rooms: Map<string, unknown>;
        rankedMatchTimer?: NodeJS.Timeout;
        destroyRoom: (room: unknown) => void;
      };
      if (internal.rankedMatchTimer) clearInterval(internal.rankedMatchTimer);
      for (const room of Array.from(internal.rooms.values())) {
        internal.destroyRoom(room);
      }
    }
  });
});
