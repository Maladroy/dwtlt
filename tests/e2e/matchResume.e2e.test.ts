import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import WebSocket from 'ws';
import { SERVER_QUESTIONS } from '../../server/questionBank.ts';
import { createGuest, startIsolatedTestServer, TestWsClient } from './serverTestHarness.ts';

test('a guest reload keeps the same seat and progress only in the original live match', { timeout: 15_000 }, async (t) => {
  const server = await startIsolatedTestServer();
  t.after(() => server.stop());
  const dom = new JSDOM('', { url: server.baseUrl });
  const previous = { window: globalThis.window, WebSocket: globalThis.WebSocket };
  Object.assign(globalThis, { window: dom.window, WebSocket });
  t.after(() => { Object.assign(globalThis, previous); dom.window.close(); });

  const guestResponse = await fetch(`${server.baseUrl}/api/session/guest`, { method: 'POST' });
  const guestCookie = guestResponse.headers.get('set-cookie');
  assert.ok(guestCookie);
  assert.match(guestCookie, /HttpOnly/i);
  const host = await guestResponse.json() as { playerId: string; token: string };
  const peer = await createGuest(server.baseUrl);
  const outsider = await createGuest(server.baseUrl);
  const created = await fetch(`${server.baseUrl}/api/rooms`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
    body: JSON.stringify({ name: 'Host', isPublic: false }),
  });
  assert.equal(created.status, 200);
  const { room: { code } } = await created.json() as { room: { code: string } };
  const connect = (token: string, resumeMatchId?: string) =>
    TestWsClient.connectAndAuth(server.wsUrl, { token, roomCode: code, resumeMatchId, profile: { name: 'Climber' } });
  const hostSocket = await connect(host.token);
  const peerSocket = await connect(peer.token);
  t.after(() => { hostSocket.close(); peerSocket.close(); });
  await hostSocket.waitForSync((sync) => sync.room.players.filter((p) => p.connected).length === 2);
  hostSocket.send({ type: 'match:start' });
  const start = await hostSocket.waitForSync((sync) => sync.matchState.phase === 'turn');
  const { matchId } = start;
  assert.ok(matchId);
  const question = SERVER_QUESTIONS.find((q) => q.id === start.matchState.currentQuestion?.id)!;
  const active = start.matchState.players[start.matchState.activePlayerIndex];
  const answeringSocket = active.id === host.playerId ? hostSocket : peerSocket;
  answeringSocket.send({ type: 'match:submit_answer', answer: question.answers[0].canonical });
  await hostSocket.waitForSync((sync) => sync.matchState.claimedAnswers.length === 1);

  const unauthorized = await connect(outsider.token, matchId);
  assert.equal((await unauthorized.waitForClose()).code, 4004);
  assert.equal(unauthorized.lastSync(), undefined);

  const { ensureGuestSession, loadActiveMatchResume, RoomSocketClient, saveActiveMatchResume } =
    await import('../../src/data/multiplayerService.ts');
  saveActiveMatchResume({ code, matchId, playerId: host.playerId });
  const resume = loadActiveMatchResume();
  assert.deepEqual(resume, { code, matchId, playerId: host.playerId });
  assert.equal(JSON.stringify(resume).includes(host.token), false);
  hostSocket.close(); // Reload closes the connection, but does not send room:leave.
  await peerSocket.waitForSync((sync) => sync.room.players.some((p) => p.id === host.playerId && p.connected === false));

  const fetchUpstream = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url: RequestInfo | URL, init?: RequestInit) =>
    url === '/api/session/guest'
      ? fetchUpstream(`${server.baseUrl}${url}`, { ...init, headers: { Cookie: guestCookie.split(';')[0] } })
      : fetchUpstream(url, init));
  assert.equal((await ensureGuestSession()).playerId, host.playerId);
  let resumed: InstanceType<typeof RoomSocketClient>;
  t.after(() => resumed?.leave());
  const resumedSync = await new Promise<Parameters<ConstructorParameters<typeof RoomSocketClient>[2]['onSync']>[0]>((resolve, reject) => {
    resumed = new RoomSocketClient(resume.code, { name: 'Climber', avatarDataUrl: null }, {
      onSync: resolve, onError: (message) => reject(new Error(message)), onTyping: () => {}, onToasts: () => {},
    }, { resumeMatchId: resume.matchId });
  });
  assert.equal(resumedSync.matchId, matchId);
  assert.equal(resumedSync.matchState.currentQuestion?.id, question.id);
  assert.equal(resumedSync.matchState.claimedAnswers[0]?.canonical, question.answers[0].canonical);
  assert.equal(resumedSync.matchState.players.length, 2);
  assert.equal(resumedSync.matchState.players.find((p) => p.id === host.playerId)?.connected, true);

  const replacement = await connect(host.token, matchId);
  await replacement.waitForSync((sync) => sync.matchState.claimedAnswers.length === 1);
  t.after(() => replacement.close());
  peerSocket.send({ type: 'room:leave' });
  const victory = await replacement.waitForSync((sync) => sync.matchState.phase === 'victory');
  assert.equal(victory.matchId, undefined);
  const finished = await connect(host.token, matchId);
  assert.equal((await finished.waitForClose()).code, 4004);
  assert.equal(finished.lastSync(), undefined);

  replacement.send({ type: 'match:play_again' });
  const lobby = await replacement.waitForSync((sync) => sync.matchState.phase === 'lobby');
  assert.equal(lobby.matchId, undefined);
  const newPeer = await connect(peer.token);
  t.after(() => newPeer.close());
  await replacement.waitForSync((sync) => sync.matchState.phase === 'lobby' && sync.room.players.length === 2);
  replacement.send({ type: 'match:start' });
  const secondMatch = await replacement.waitForSync((sync) => sync.matchState.phase === 'turn' && sync.matchState.claimedAnswers.length === 0);
  assert.ok(secondMatch.matchId);
  assert.notEqual(secondMatch.matchId, matchId);
  const stale = await connect(host.token, matchId);
  assert.equal((await stale.waitForClose()).code, 4004);
  assert.equal(stale.lastSync(), undefined);
});