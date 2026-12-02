import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { createGuest, startIsolatedTestServer, TestWsClient } from './serverTestHarness.ts';
import { DEFAULT_LOADOUT, type CosmeticLoadout, type InventorySnapshot } from '../../src/config/cosmetics.ts';
import { SERVER_QUESTIONS } from '../../server/questionBank.ts';

test('equip requires the account’s bearer token and broadcasts only server-approved equipment', async (t) => {
  const server = await startIsolatedTestServer({
    preload: new URL('./discordInventoryFixture.ts', import.meta.url).href,
    env: {
      DISCORD_CLIENT_ID: 'inventory-test', DISCORD_CLIENT_SECRET: 'inventory-test',
      DATABASE_URL: '', POSTGRES_HOST: '', PGHOST: '', REDIS_URL: '', CLUSTER_WORKERS: '1',
    },
  });
  const clients: TestWsClient[] = [];
  t.after(async () => { clients.forEach((client) => client.close()); await server.stop(); });
  if (existsSync(new URL('../../dist/index.html', import.meta.url))) {
    const response = await fetch(server.baseUrl);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-security-policy') ?? '', /(?:^|;)script-src 'self'(?:;|$)/);
  }
  const login = async (id: string) => {
    const response = await fetch(`${server.baseUrl}/api/auth/discord/url`);
    assert.equal(response.status, 200);
    const { url } = await response.json() as { url: string };
    const state = new URL(url).searchParams.get('state');
    assert.ok(state);
    const callback = await fetch(`${server.baseUrl}/auth/callback?${new URLSearchParams({ code: id, state })}`);
    assert.equal(callback.status, 200);
    const cookie = callback.headers.get('set-cookie')?.split(';')[0];
    assert.ok(cookie);
    const session = await fetch(`${server.baseUrl}/api/auth/session`, { method: 'POST', headers: { Cookie: cookie } });
    assert.equal(session.status, 200);
    return { cookie, ...await session.json() as { token: string; profile: { id: string } } };
  };
  const ownerId = '100000000000001';
  const owner = await login(ownerId);
  const other = await login('100000000000002');
  const guest = await createGuest(server.baseUrl);
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const post = (body: unknown, headers: Record<string, string> = {}) => fetch(`${server.baseUrl}/api/inventory/equip`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  const inventory = async (token: string) => {
    const response = await fetch(`${server.baseUrl}/api/inventory`, { headers: auth(token) });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return await response.json() as InventorySnapshot;
  };
  const before = await inventory(owner.token);
  assert.deepEqual(before, { ...DEFAULT_LOADOUT, items: [] });
  await fetch(`${server.baseUrl}/api/auth/session`, { method: 'POST', headers: { Cookie: owner.cookie } });
  assert.deepEqual(await inventory(owner.token), before);
  await login(ownerId);
  await login(ownerId);
  const earned = await inventory(owner.token);
  assert.deepEqual(earned, { ...DEFAULT_LOADOUT, items: [{ id: 'amber_cap' }] });
  assert.equal((await post({ itemId: 'amber_cap' }, { Cookie: owner.cookie })).status, 401);
  assert.equal((await post({ itemId: 'amber_cap' }, auth(guest.token))).status, 403);
  assert.equal((await post({ itemId: 'amber_cap' }, { ...auth(owner.token), Origin: 'https://other.invalid' })).status, 403);
  for (const body of [
    { itemId: 'wind_fan', playerId: other.profile.id },
    { itemId: 'steam_kettle', styleId: 'ink_bar' },
    { itemId: 'wind_fan', slot: 'torso' },
    { itemId: { id: 'steam_kettle' } },
    { itemId: '<invalid>' },
    { itemId: 'neon_ink_bottle' },
    { itemId: null },
    { itemId: null, slot: 'constructor' },
  ]) assert.equal((await post(body, auth(owner.token))).status, 400);
  assert.equal((await post({ itemId: 'black_marker' }, auth(owner.token))).status, 403);
  assert.deepEqual(await inventory(owner.token), earned);

  const hosted = await fetch(`${server.baseUrl}/api/rooms`, {
    method: 'POST', headers: { ...auth(owner.token), 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Owner', equippedHeadId: 'wind_fan' }),
  });
  assert.equal(hosted.status, 200);
  const { room } = await hosted.json() as { room: { code: string } };
  const ownerSocket = await TestWsClient.connectAndAuth(server.wsUrl, {
    token: owner.token, roomCode: room.code, profile: { name: 'Owner' },
  });
  clients.push(ownerSocket);
  const roomOwner = (sync: ReturnType<TestWsClient['lastSync']>) => sync?.room.players.find((p) => p.id === owner.profile.id);
  const initial = await ownerSocket.waitForSync((sync) => Boolean(roomOwner(sync)));
  assert.equal(roomOwner(initial)?.equippedHeadId, null);
  ownerSocket.send({ type: 'room:update_profile', name: 'Renamed', equippedHeadId: 'wind_fan' });
  const renamed = await ownerSocket.waitForSync((sync) => roomOwner(sync)?.name === 'Renamed');
  assert.equal(roomOwner(renamed)?.equippedHeadId, null);
  const guestSocket = await TestWsClient.connectAndAuth(server.wsUrl, {
    token: guest.token, roomCode: room.code, profile: { name: 'Guest peer' },
  });
  clients.push(guestSocket);
  await ownerSocket.waitForSync((sync) => sync.room.players.length === 2);

  const response = await post({ itemId: 'amber_cap' }, { ...auth(owner.token), Origin: server.baseUrl });
  assert.equal(response.status, 200);
  const applied = await ownerSocket.waitForSync((sync) => roomOwner(sync)?.equippedHeadId === 'amber_cap');
  assert.equal(roomOwner(applied)?.equippedTorsoId, null);
  await guestSocket.waitForSync((sync) => roomOwner(sync)?.equippedHeadId === 'amber_cap');
  assert.deepEqual(await inventory(owner.token), { ...earned, equippedHeadId: 'amber_cap' });
  const otherInventory = await inventory(other.token);
  assert.deepEqual(otherInventory.items, []);
  assert.equal((await post({ itemId: 'amber_cap' }, auth(other.token))).status, 403);
  const restored = await fetch(`${server.baseUrl}/api/auth/session`, { method: 'POST', headers: { Cookie: owner.cookie } });
  assert.equal(restored.status, 200);
  const { profile } = await restored.json() as { profile: CosmeticLoadout };
  assert.deepEqual({ equippedTorsoId: profile.equippedTorsoId, equippedHeadId: profile.equippedHeadId },
    { ...DEFAULT_LOADOUT, equippedHeadId: 'amber_cap' });
  assert.equal((await post({ itemId: null, slot: 'head' }, auth(guest.token))).status, 403);
  const cleared = await post({ itemId: null, slot: 'head' }, auth(owner.token));
  assert.equal(cleared.status, 200);
  assert.deepEqual(await cleared.json(), earned);
  // Ignore the earlier unequipped snapshots: both clients must see the new state.
  await ownerSocket.waitForSync((sync) => ownerSocket.lastSync() === sync && roomOwner(sync)?.equippedHeadId === null);
  await guestSocket.waitForSync((sync) => guestSocket.lastSync() === sync && roomOwner(sync)?.equippedHeadId === null);
  assert.deepEqual(await inventory(owner.token), earned);

  ownerSocket.send({ type: 'room:update_config', questionPacks: ['tech'] });
  await ownerSocket.waitForSync((sync) => sync.room.config.questionPacks.join() === 'tech');
  ownerSocket.send({ type: 'match:start' });
  const live = await ownerSocket.waitForSync((sync) => sync.matchState.phase === 'turn');
  const question = SERVER_QUESTIONS.find((q) => q.id === live.matchState.currentQuestion?.id);
  assert.ok(question);
  assert.equal(question.id, 'operating_systems');
  const reward = 'manga_sheet';
  ownerSocket.send({ type: 'match:submit_answer', answer: question.answers[0].canonical });
  await ownerSocket.waitForSync((sync) => sync.matchState.claimedAnswers.some((claim) => claim.playerId === owner.profile.id));
  // The room worker flushes accepted answers in a short batch, not on inventory reads.
  const deadline = Date.now() + 6000;
  let inventoryWithMatchReward: InventorySnapshot;
  do {
    await new Promise((resolve) => setTimeout(resolve, 250));
    inventoryWithMatchReward = await inventory(owner.token);
  } while (!inventoryWithMatchReward.items.some(({ id }) => id === reward) && Date.now() < deadline);
  assert.ok(inventoryWithMatchReward.items.some(({ id }) => id === reward));
  assert.equal((await post({ itemId: reward }, auth(owner.token))).status, 200);
  await guestSocket.waitForSync((sync) => sync.matchState.players.some((p) => p.id === owner.profile.id && p.equippedTorsoId === reward));
});