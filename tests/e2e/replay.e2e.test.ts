import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import WebSocket from 'ws';
import { createGuest, startIsolatedTestServer, TestWsClient } from './serverTestHarness.ts';
import { resolveGameConfig } from '../../src/config/gameConfig.ts';

test('clicking Chơi Lại after victory opens the same lobby over the existing socket', async (t) => {
  const server = await startIsolatedTestServer({ env: { CLUSTER_WORKERS: '1', REDIS_URL: '' } });
  t.after(() => server.stop());
  const dom = new JSDOM('<div id="root"></div>', { url: server.baseUrl });
  const previous = { window: globalThis.window, document: globalThis.document, WebSocket: globalThis.WebSocket,
    IS_REACT_ACT_ENVIRONMENT: Reflect.get(globalThis, 'IS_REACT_ACT_ENVIRONMENT') };
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, WebSocket, IS_REACT_ACT_ENVIRONMENT: true });
  t.after(() => { Object.assign(globalThis, previous); dom.window.close(); });
  const React = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { RoomSocketClient, setAuthenticatedSession, clearAuthenticatedSession } = await import('../../src/data/multiplayerService.ts');
  const { VictoryScreen } = await import('../../src/components/VictoryScreen.tsx');
  const host = await createGuest(server.baseUrl);
  const peer = await createGuest(server.baseUrl);
  const created = await fetch(`${server.baseUrl}/api/rooms`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
    body: JSON.stringify({ name: 'Host', isPublic: true }),
  });
  assert.equal(created.status, 200);
  const { room } = await created.json() as { room: { code: string } };
  setAuthenticatedSession(host.playerId, host.token);

  type Sync = Parameters<ConstructorParameters<typeof RoomSocketClient>[2]['onSync']>[0];
  const syncs: Sync[] = [];
  const client = new RoomSocketClient(room.code, { name: 'Host', avatarDataUrl: null }, {
    onSync: (sync) => syncs.push(sync), onTyping: () => {}, onToasts: () => {}, onError: () => {},
  });
  t.after(() => { client.leave(); clearAuthenticatedSession(); });
  const waitForSync = async (predicate: (sync: Sync) => boolean): Promise<Sync> => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      for (let i = syncs.length - 1; i >= 0; i--) {
        if (predicate(syncs[i])) return syncs[i];
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`Expected room sync; last phase was ${syncs.at(-1)?.matchState.phase}`);
  };
  await waitForSync((sync) => sync.room.players.length === 1);
  const peerSocket = await TestWsClient.connectAndAuth(server.wsUrl, { token: peer.token, roomCode: room.code, profile: { name: 'Peer' } });
  t.after(() => peerSocket.close());
  await waitForSync((sync) => sync.room.players.some((p) => p.id === peer.playerId && p.connected));
  client.startMatch();
  await waitForSync((sync) => sync.matchState.phase === 'turn');
  const listedRoom = async () => {
    const res = await fetch(`${server.baseUrl}/api/rooms`);
    const { rooms } = await res.json() as { rooms: { code: string; status: string }[] };
    return rooms.find((entry) => entry.code === room.code);
  };
  assert.equal((await listedRoom())?.status, 'in_progress');
  peerSocket.send({ type: 'room:leave' });
  const results = await waitForSync((sync) => sync.matchState.phase === 'victory');
  assert.equal(await listedRoom(), undefined);

  const root = createRoot(document.querySelector('#root')!);
  try {
    const render = (isSpectator: boolean) => React.act(() => root.render(React.createElement(VictoryScreen, {
      matchState: results.matchState, config: resolveGameConfig(results.room.config),
      onPlayAgain: () => client.playAgain(), isSpectator,
    })));
    const replayButton = () => [...document.querySelectorAll('button')].find((button) => button.textContent === 'Chơi Lại');
    await render(true);
    assert.equal(replayButton(), undefined);
    await render(false);
    const replay = replayButton();
    assert.ok(replay);
    syncs.length = 0;
    await React.act(() => replay.click());
    const lobby = await waitForSync((sync) => sync.matchState.phase === 'lobby');
    assert.equal(lobby.room.code, room.code);
    assert.equal(lobby.room.hostId, host.playerId);
    assert.deepEqual(lobby.room.config, results.room.config);
    assert.equal((await listedRoom())?.status, 'waiting');
  } finally {
    await React.act(() => root.unmount());
    client.leave();
  }
});