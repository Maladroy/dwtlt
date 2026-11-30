import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { SERVER_QUESTIONS } from '../../server/questionBank.ts';
import {
  TestWsClient,
  createGuest,
  startIsolatedTestServer,
  type SyncMessage,
  type TestServerHandle,
} from './serverTestHarness.ts';

describe('Full-Stack Multiplayer E2E (HTTP + WebSocket against live server.ts)', () => {
  let srv: TestServerHandle;

  before(async () => {
    srv = await startIsolatedTestServer();
  });

  after(async () => {
    await srv.stop();
  });

  it('runs complete room lifecycle: create -> list -> join -> chat -> mute/censor -> config -> match -> answer -> pass -> early-type -> ink -> back_to_lobby', async () => {
    const hostCreds = await createGuest(srv.baseUrl);
    const guestCreds = await createGuest(srv.baseUrl);

    // 1. Host creates public room
    const createRes = await fetch(`${srv.baseUrl}/api/rooms`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${hostCreds.token}`,
      },
      body: JSON.stringify({ name: 'HostLeo', isPublic: true }),
    });
    assert.equal(createRes.status, 200);
    const { room } = (await createRes.json()) as { room: { code: string } };

    const wsHost = await TestWsClient.connectAndAuth(srv.wsUrl, {
      token: hostCreds.token,
      roomCode: room.code,
      profile: { name: 'HostLeo' },
    });
    try {
      await wsHost.waitForSync((s) => s.room.players.length === 1);

      // 2. Public listing shows room with 1 player
      const listData = (await (await fetch(`${srv.baseUrl}/api/rooms`)).json()) as {
        rooms: Array<{ code: string; canJoin: boolean; climbers: unknown[] }>;
      };
      const listed = listData.rooms.find((r) => r.code === room.code);
      assert.ok(listed);
      assert.equal(listed.canJoin, true);

      // 3. Guest joins via code
      const joinRes = await fetch(`${srv.baseUrl}/api/rooms/${room.code}/join`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${guestCreds.token}` },
      });
      assert.equal(joinRes.status, 200);

      const wsGuest = await TestWsClient.connectAndAuth(srv.wsUrl, {
        token: guestCreds.token,
        roomCode: room.code,
        profile: {
          name: 'GuestTwo',
          avatarDataUrl: 'data:image/png;base64,QUJDREVGRw==',
        },
      });

      try {
        await wsHost.waitForSync((s) => s.room.players.length === 2);
        await wsGuest.waitForSync((s) => s.room.players.length === 2);

        // 4. Lobby chat broadcast & Host moderation (censor skin + mute)
        wsGuest.send({ type: 'lobby:chat', text: 'Sẵn sàng!' });
        const chatEvt = await wsHost.waitForMessage<{ type: string; message: { text: string } }>(
          (m) => m.type === 'lobby:chat' && (m.message as { text?: string })?.text === 'Sẵn sàng!',
        );
        assert.equal(chatEvt.message.text, 'Sẵn sàng!');

        wsHost.send({ type: 'room:toggle_censor_skin', targetId: guestCreds.playerId, censored: true });
        const censoredSync = await wsGuest.waitForSync((s) =>
          s.room.players.some((p) => p.id === guestCreds.playerId && p.skinCensored === true),
        );
        const censoredGuest = censoredSync.room.players.find((p) => p.id === guestCreds.playerId);
        assert.equal(censoredGuest?.avatarDataUrl, null);

        wsHost.send({ type: 'room:toggle_mute', targetId: guestCreds.playerId, muted: true });
        await wsGuest.waitForSync((s) =>
          s.room.players.some((p) => p.id === guestCreds.playerId && p.muted === true),
        );

        // Muted guest chat gets rejected with toast
        wsGuest.send({ type: 'lobby:chat', text: 'ShouldBeBlocked' });
        const muteToast = await wsGuest.waitForMessage<{ type: string; messages: string[] }>(
          (m) => m.type === 'toast' && Array.isArray(m.messages) && m.messages.some((t) => t.includes('tắt tiếng')),
        );
        assert.ok(muteToast);

        // Unmute guest for gameplay typing test
        wsHost.send({ type: 'room:toggle_mute', targetId: guestCreds.playerId, muted: false });
        await wsGuest.waitForSync((s) =>
          s.room.players.some((p) => p.id === guestCreds.playerId && p.muted === false),
        );

        // 5. Update config (powerUpsEnabled: true, maxPlayers: 3)
        wsHost.send({
          type: 'room:update_config',
          maxPlayers: 3,
          powerUpsEnabled: true,
          questionPacks: ['tech'],
        });
        await wsGuest.waitForSync(
          (s) => s.room.config.maxPlayers === 3 && s.room.config.questionPacks[0] === 'tech',
        );

        // 6. Start match
        wsHost.send({ type: 'match:start' });
        const startSync = await wsHost.waitForSync((s) => s.matchState.phase === 'turn');
        assert.equal(startSync.matchState.currentQuestion?.answers.length, 0); // Secret answers never leaked!
        assert.equal(startSync.matchState.currentQuestion?.pack, 'tech');

        // Look up valid answer from server bank using question id
        const realQ = SERVER_QUESTIONS.find((q) => q.id === startSync.matchState.currentQuestion?.id)!;
        assert.ok(realQ);

        // Host types and submits valid answer -> enters passing phase
        wsHost.send({ type: 'match:typing', text: realQ.answers[0].canonical.slice(0, 3) });
        await wsGuest.waitForMessage((m) => m.type === 'typing' && m.playerId === hostCreds.playerId);

        wsHost.send({ type: 'match:submit_answer', answer: realQ.answers[0].canonical });
        const passingSync = await wsGuest.waitForSync((s) => s.matchState.phase === 'passing');
        assert.equal(passingSync.matchState.players[passingSync.matchState.activePlayerIndex].id, guestCreds.playerId);

        // Guest triggers early-type penalty during passing phase -> turn timer becomes 10s (minus 0.5s reduction = 9.5s)
        wsGuest.send({ type: 'match:early_type_penalty' });
        const guestTurnSync = await wsGuest.waitForSync(
          (s) =>
            s.matchState.phase === 'turn' &&
            s.matchState.players[s.matchState.activePlayerIndex]?.id === guestCreds.playerId,
          3500,
        );
        assert.equal(guestTurnSync.matchState.earlyTypePenalized, true);
        assert.ok(guestTurnSync.matchState.turnDuration <= 10);

        // 7. Host sends back_to_lobby -> both return to lobby cleanly
        wsHost.send({ type: 'match:back_to_lobby' });
        await wsGuest.waitForSync((s) => s.matchState.phase === 'lobby');
      } finally {
        wsGuest.send({ type: 'room:leave' });
        wsGuest.close();
      }
    } finally {
      wsHost.send({ type: 'room:leave' });
      wsHost.close();
    }
  });

  it('allows late joiners at Floor 1 via random matchmaking and blocks once Floor 2 starts', async () => {
    const p1 = await createGuest(srv.baseUrl);
    const p2 = await createGuest(srv.baseUrl);
    const p3 = await createGuest(srv.baseUrl);

    const createRes = await fetch(`${srv.baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${p1.token}` },
      body: JSON.stringify({ name: 'P1', isPublic: true }),
    });
    const { room } = (await createRes.json()) as { room: { code: string } };

    const ws1 = await TestWsClient.connectAndAuth(srv.wsUrl, {
      token: p1.token,
      roomCode: room.code,
      profile: { name: 'P1' },
    });
    const ws2 = await TestWsClient.connectAndAuth(srv.wsUrl, {
      token: p2.token,
      roomCode: room.code,
      profile: { name: 'P2' },
    });
    let ws3: TestWsClient | null = null;
    try {
      await ws1.waitForSync((s) => s.room.players.length === 2);

      ws1.send({ type: 'match:start' });
      const liveSync = await ws1.waitForSync((s) => s.matchState.phase === 'turn');
      assert.equal(liveSync.matchState.floor, 1);

      // P3 uses random matchmaking -> matches into the live Floor 1 room!
      const randRes = await fetch(`${srv.baseUrl}/api/matchmaking/random`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${p3.token}` },
        body: JSON.stringify({ name: 'LateP3' }),
      });
      const randBody = (await randRes.json()) as { room: { code: string }; joinedExisting: boolean };
      assert.equal(randBody.joinedExisting, true);
      assert.equal(randBody.room.code, room.code);

      ws3 = await TestWsClient.connectAndAuth(srv.wsUrl, {
        token: p3.token,
        roomCode: room.code,
        profile: { name: 'LateP3' },
      });
      const s3 = await ws3.waitForSync((s) => s.matchState.players.length === 3);
      assert.equal(s3.matchState.floor, 1);
    } finally {
      ws1.send({ type: 'room:leave' });
      ws2.send({ type: 'room:leave' });
      ws3?.send({ type: 'room:leave' });
      ws1.close();
      ws2.close();
      ws3?.close();
    }
  });

  it('handles host disconnect by migrating host role and unmuting the new host', async () => {
    const p1 = await createGuest(srv.baseUrl);
    const p2 = await createGuest(srv.baseUrl);

    const { room } = (await (
      await fetch(`${srv.baseUrl}/api/rooms`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${p1.token}` },
        body: JSON.stringify({ name: 'OldHost', isPublic: false }),
      })
    ).json()) as { room: { code: string } };

    const ws1 = await TestWsClient.connectAndAuth(srv.wsUrl, {
      token: p1.token,
      roomCode: room.code,
      profile: { name: 'OldHost' },
    });
    const ws2 = await TestWsClient.connectAndAuth(srv.wsUrl, {
      token: p2.token,
      roomCode: room.code,
      profile: { name: 'NewHost' },
    });
    await ws1.waitForSync((s) => s.room.players.length === 2);

    ws1.send({ type: 'room:toggle_mute', targetId: p2.playerId, muted: true });
    await ws2.waitForSync((s) => s.room.players.some((p) => p.id === p2.playerId && p.muted));

    // OldHost leaves explicitly
    ws1.send({ type: 'room:leave' });
    ws1.close();

    const migrated = await ws2.waitForSync(
      (s) => s.room.hostId === p2.playerId && s.room.players[0].muted === false,
    );
    assert.equal(migrated.room.hostId, p2.playerId);

    ws2.send({ type: 'room:leave' });
    ws2.close();
  });

  it('[BUG PROBE] concurrent 2-player join race on a 1-slot-left room causes WS 4004 rejection after HTTP 200', async () => {
    const host = await createGuest(srv.baseUrl);
    const c1 = await createGuest(srv.baseUrl);
    const c2 = await createGuest(srv.baseUrl);

    const { room } = (await (
      await fetch(`${srv.baseUrl}/api/rooms`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
        body: JSON.stringify({ name: 'Host', isPublic: true }),
      })
    ).json()) as { room: { code: string } };

    const wsHost = await TestWsClient.connectAndAuth(srv.wsUrl, {
      token: host.token,
      roomCode: room.code,
      profile: { name: 'Host' },
    });
    await wsHost.waitForSync((s) => s.room.players.length === 1);
    wsHost.send({ type: 'room:update_config', maxPlayers: 2 });
    await wsHost.waitForSync((s) => s.room.config.maxPlayers === 2);

    // Both HTTP joiners race before WS connects
    const [j1, j2] = await Promise.all([
      fetch(`${srv.baseUrl}/api/rooms/${room.code}/join`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${c1.token}` },
      }),
      fetch(`${srv.baseUrl}/api/rooms/${room.code}/join`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${c2.token}` },
      }),
    ]);

    try {
      assert.equal(
        j1.status === 200 && j2.status === 200,
        false,
        `BUG DETECTED (E2E join race): Both HTTP join requests returned 200 OK for 1 remaining slot in #${room.code}; second player will unexpectedly fail WS auth with 4004.`,
      );
    } finally {
      wsHost.send({ type: 'room:leave' });
      wsHost.close();
    }
  });

  it('[BUG PROBE] E2E host can kick opponent during live match via WS to force instant Victory', async () => {
    const host = await createGuest(srv.baseUrl);
    const guest = await createGuest(srv.baseUrl);

    const { room } = (await (
      await fetch(`${srv.baseUrl}/api/rooms`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
        body: JSON.stringify({ name: 'Host', isPublic: false }),
      })
    ).json()) as { room: { code: string } };

    const wsHost = await TestWsClient.connectAndAuth(srv.wsUrl, {
      token: host.token,
      roomCode: room.code,
      profile: { name: 'Host' },
    });
    const wsGuest = await TestWsClient.connectAndAuth(srv.wsUrl, {
      token: guest.token,
      roomCode: room.code,
      profile: { name: 'Guest' },
    });
    await wsHost.waitForSync((s) => s.room.players.length === 2);

    wsHost.send({ type: 'match:start' });
    await wsHost.waitForSync((s) => s.matchState.phase === 'turn');

    // Host sends room:kick_player mid-match
    wsHost.send({ type: 'room:kick_player', targetId: guest.playerId });
    const closeInfo = await wsGuest.waitForClose(2000).catch(() => null);
    const hostSync: SyncMessage = await wsHost.waitForSync((s) => s.room.players.length === 1, 2000).catch(() => wsHost.lastSync()!);

    wsHost.send({ type: 'room:leave' });
    wsHost.close();
    wsGuest.close();

    assert.equal(
      closeInfo?.code === 4003 || hostSync.matchState.phase === 'victory',
      false,
      `BUG DETECTED (E2E live-match kick): Host kicked opponent mid-match (ws close=${closeInfo?.code}, host phase=${hostSync.matchState.phase}, winnerId=${hostSync.matchState.winnerId}).`,
    );
  });

  it('lets a 3rd user spectate a full live match over WebSocket while ignoring gameplay mutations', async () => {
    const host = await createGuest(srv.baseUrl);
    const p2 = await createGuest(srv.baseUrl);
    const watcher = await createGuest(srv.baseUrl);

    const { room } = (await (
      await fetch(`${srv.baseUrl}/api/rooms`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${host.token}` },
        body: JSON.stringify({ name: 'Host', isPublic: true }),
      })
    ).json()) as { room: { code: string } };

    const wsHost = await TestWsClient.connectAndAuth(srv.wsUrl, {
      token: host.token,
      roomCode: room.code,
      profile: { name: 'Host' },
    });
    await wsHost.waitForSync((s) => s.room.players.length === 1);
    wsHost.send({ type: 'room:update_config', maxPlayers: 2 });
    await wsHost.waitForSync((s) => s.room.config.maxPlayers === 2);

    const joinP2 = await fetch(`${srv.baseUrl}/api/rooms/${room.code}/join`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${p2.token}` },
    });
    assert.equal(joinP2.status, 200);
    const wsP2 = await TestWsClient.connectAndAuth(srv.wsUrl, {
      token: p2.token,
      roomCode: room.code,
      profile: { name: 'Player2' },
    });
    await wsHost.waitForSync((s) => s.room.players.length === 2);

    wsHost.send({ type: 'match:start' });
    await wsHost.waitForSync((s) => s.matchState.phase === 'turn');

    // 3rd user joins full ongoing match as spectator
    const joinWatcher = await fetch(`${srv.baseUrl}/api/rooms/${room.code}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${watcher.token}` },
      body: JSON.stringify({ spectate: true }),
    });
    assert.equal(joinWatcher.status, 200);
    const joinWatcherBody = (await joinWatcher.json()) as { joinedAs: string };
    assert.equal(joinWatcherBody.joinedAs, 'spectator');

    const wsWatcher = await TestWsClient.connectAndAuth(srv.wsUrl, {
      token: watcher.token,
      roomCode: room.code,
      profile: { name: 'Watcher' },
    });
    const specSync = await wsWatcher.waitForSync(
      (s) => s.matchState.phase === 'turn' && s.room.players.length === 2,
    );
    assert.equal(specSync.matchState.players.length, 2);

    // Spectator tries to submit an answer -> ignored
    const q = SERVER_QUESTIONS.find(
      (entry) => entry.id === specSync.matchState.currentQuestion?.id,
    )!;
    wsWatcher.send({ type: 'match:submit_answer', answer: q.answers[0].canonical });
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(wsHost.lastSync()!.matchState.claimedAnswers.length, 0);

    // Spectator leaves -> match keeps running
    wsWatcher.send({ type: 'room:leave' });
    wsWatcher.close();
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(wsHost.lastSync()!.matchState.phase, 'turn');

    wsHost.send({ type: 'room:leave' });
    wsP2.send({ type: 'room:leave' });
    wsHost.close();
    wsP2.close();
  });
});
