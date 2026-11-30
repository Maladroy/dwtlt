import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { after, before, describe, it } from 'node:test';
import {
  startIsolatedTestServer,
  TestWsClient,
  type TestServerHandle,
} from '../e2e/serverTestHarness.ts';
import { readMemoryMB, summarizeLatencies } from './perfMetrics.ts';

const TEST_SESSION_SECRET = 'test-session-secret-do-not-use-in-prod';

function mintCompatGuestSession(index: number): { playerId: string; token: string } {
  const playerId = `guest_stress_${index}_${crypto.randomBytes(3).toString('hex')}`;
  const payload = Buffer.from(
    JSON.stringify({ pid: playerId, exp: Date.now() + 1000 * 60 * 60 }),
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', TEST_SESSION_SECRET).update(payload).digest('base64url');
  return { playerId, token: `guest.${payload}.${sig}` };
}

describe('Live Server HTTP & WebSocket Stress Suite (server.ts)', () => {
  let srv: TestServerHandle;

  before(async () => {
    srv = await startIsolatedTestServer();
  });

  after(async () => {
    await srv.stop();
  });

  it('handles 80 concurrent real WebSocket players across 10 active matches (connect, auth, chat, typing, answer, RTT)', async () => {
    const ROOM_COUNT = 10;
    const PLAYERS_PER_ROOM = 8;
    const memBefore = readMemoryMB();

    // 1. Create 10 rooms via real HTTP POST /api/rooms (within single-IP limit of 10/min)
    const hostSessions = Array.from({ length: ROOM_COUNT }, (_, i) => mintCompatGuestSession(i));
    const roomCodes: string[] = [];
    const createLatencies: number[] = [];

    for (let r = 0; r < ROOM_COUNT; r++) {
      const t0 = performance.now();
      const res = await fetch(`${srv.baseUrl}/api/rooms`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${hostSessions[r].token}`,
        },
        body: JSON.stringify({
          name: hostSessions[r].playerId,
          roomName: `StressRoom_${r}`,
          isPublic: true,
        }),
      });
      createLatencies.push(performance.now() - t0);
      assert.equal(res.status, 200, `Expected room create 200, got ${res.status}`);
      const json = (await res.json()) as { room: { code: string } };
      roomCodes.push(json.room.code);
    }

    // 2. Connect 10 hosts and raise maxPlayers -> 8, then connect remaining 70 WS clients concurrently
    const wsConnectSamples: number[] = [];
    const clientsByRoom: TestWsClient[][] = Array.from({ length: ROOM_COUNT }, () => []);
    const clientMapsByRoom: Array<Map<string, TestWsClient>> = Array.from(
      { length: ROOM_COUNT },
      () => new Map(),
    );

    await Promise.all(
      hostSessions.map(async (sess, r) => {
        const t0 = performance.now();
        const hostClient = await TestWsClient.connectAndAuth(srv.wsUrl, {
          token: sess.token,
          roomCode: roomCodes[r],
          profile: { name: `StressP_${r}_0` },
        });
        await hostClient.waitForSync((s) => s.room.players.some((pl) => pl.id === sess.playerId), 8000);
        wsConnectSamples.push(performance.now() - t0);
        hostClient.send({ type: 'room:update_config', maxPlayers: PLAYERS_PER_ROOM });
        await hostClient.waitForSync((s) => s.room.config.maxPlayers === PLAYERS_PER_ROOM, 5000);
        clientsByRoom[r][0] = hostClient;
        clientMapsByRoom[r].set(sess.playerId, hostClient);
      }),
    );

    const joinPromises: Array<Promise<void>> = [];
    for (let r = 0; r < ROOM_COUNT; r++) {
      for (let p = 1; p < PLAYERS_PER_ROOM; p++) {
        const sess = mintCompatGuestSession(ROOM_COUNT + r * PLAYERS_PER_ROOM + p);
        joinPromises.push(
          (async () => {
            const t0 = performance.now();
            const client = await TestWsClient.connectAndAuth(srv.wsUrl, {
              token: sess.token,
              roomCode: roomCodes[r],
              profile: { name: `StressP_${r}_${p}` },
            });
            await client.waitForSync((s) => s.room.players.some((pl) => pl.id === sess.playerId), 8000);
            wsConnectSamples.push(performance.now() - t0);
            clientsByRoom[r][p] = client;
            clientMapsByRoom[r].set(sess.playerId, client);
          })(),
        );
      }
    }
    await Promise.all(joinPromises);

    // 3. Start all 10 matches simultaneously and wait for phase === 'turn'
    await Promise.all(
      clientsByRoom.map(async (clients) => {
        clients[0].send({ type: 'match:start' });
        await clients[0].waitForSync((s) => s.matchState.phase === 'turn', 6000);
      }),
    );

    // 4. Measure live WebSocket ping -> pong RTT and HTTP /api/health latency while 10 rooms run 20Hz simulation + typing + answers
    const rttSamples: number[] = [];
    const healthSamples: number[] = [];

    for (let round = 0; round < 5; round++) {
      // Typing + answer wave across all 10 active rooms from the active player
      for (let r = 0; r < ROOM_COUNT; r++) {
        const clients = clientsByRoom[r];
        const sync = clients[0].lastSync();
        const activeId = sync?.matchState.players[sync.matchState.activePlayerIndex]?.id;
        const activeClient =
          (activeId ? clientMapsByRoom[r].get(activeId) : undefined) ??
          clients[round % PLAYERS_PER_ROOM];
        activeClient.send({ type: 'match:typing', text: `stress_${round}` });
        activeClient.send({ type: 'match:submit_answer', answer: 'ha noi' });
      }

      // Measure WebSocket ping->pong RTT on 20 sockets in parallel
      await Promise.all(
        clientsByRoom.flatMap((clients) =>
          [clients[0], clients[4]].map(async (c) => {
            const beforeCount = c.messages.filter((m) => m.type === 'pong').length;
            const t0 = performance.now();
            c.send({ type: 'ping' });
            await c.waitForMessage(
              () => c.messages.filter((m) => m.type === 'pong').length > beforeCount,
              4000,
            );
            rttSamples.push(performance.now() - t0);
          }),
        ),
      );

      // Measure /api/health HTTP latency during active load
      const ht0 = performance.now();
      const hRes = await fetch(`${srv.baseUrl}/api/health`);
      assert.equal(hRes.status, 200);
      healthSamples.push(performance.now() - ht0);
    }

    let totalMessages = 0;
    let unexpectedCloses = 0;
    for (const clients of clientsByRoom) {
      for (const c of clients) {
        totalMessages += c.messages.length;
        if (c.closeEvent) unexpectedCloses += 1;
        c.send({ type: 'room:leave' });
        c.close();
      }
    }

    const memAfter = readMemoryMB();

    const connectStats = summarizeLatencies(wsConnectSamples);
    const rttStats = summarizeLatencies(rttSamples);
    const healthStats = summarizeLatencies(healthSamples);

    console.log(
      '[PERF][live-80-ws-10-rooms]',
      JSON.stringify({
        rooms: ROOM_COUNT,
        concurrentSockets: ROOM_COUNT * PLAYERS_PER_ROOM,
        roomCreateMs: summarizeLatencies(createLatencies),
        wsConnectAuthMs: connectStats,
        wsPingPongRttMs: rttStats,
        healthUnderLoadMs: healthStats,
        totalWsMessagesReceived: totalMessages,
        unexpectedCloses,
        harnessHeapDeltaMB: Number((memAfter.heapUsedMB - memBefore.heapUsedMB).toFixed(2)),
      }),
    );

    assert.equal(unexpectedCloses, 0, 'No WebSocket should unexpectedly close during 80-player stress');
    assert.ok(connectStats.p95Ms < 2000, `WS connect+auth p95 too high: ${connectStats.p95Ms}ms`);
    assert.ok(rttStats.p95Ms < 250, `WS ping/pong RTT p95 too high under load: ${rttStats.p95Ms}ms`);
    assert.ok(healthStats.maxMs < 250, `/api/health max latency degraded under load: ${healthStats.maxMs}ms`);
  });

  it('enforces single-IP HTTP rate limits and WebSocket flood protection without degrading /api/health', async () => {
    const isolated = await startIsolatedTestServer();
    try {
      // 1. Burst 28 POST /api/session/guest calls -> Fastify limit(20) should return 429 after 20
      let okCount = 0;
      let throttledCount = 0;
      const burstResults = await Promise.all(
        Array.from({ length: 28 }, async () => {
          const res = await fetch(`${isolated.baseUrl}/api/session/guest`, { method: 'POST' });
          return res.status;
        }),
      );
      for (const status of burstResults) {
        if (status === 200) okCount += 1;
        else if (status === 429) throttledCount += 1;
      }

      // 2. Flood a WebSocket with 160 messages at once -> WS_BURST (120) should close abusive socket with 4008
      const guest = mintCompatGuestSession(999);
      const roomRes = await fetch(`${isolated.baseUrl}/api/rooms`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${guest.token}`,
        },
        body: JSON.stringify({ name: 'FloodRoom', isPublic: false }),
      });
      assert.equal(roomRes.status, 200, `Expected flood room create 200, got ${roomRes.status}`);
      const { room } = (await roomRes.json()) as { room: { code: string } };
      const flooder = await TestWsClient.connectAndAuth(isolated.wsUrl, {
        token: guest.token,
        roomCode: room.code,
        profile: { name: 'Flooder' },
      });
      await flooder.waitForSync((s) => s.room.code === room.code);
      for (let i = 0; i < 160; i++) {
        if (flooder.ws.readyState === 1) {
          flooder.send({ type: 'ping' });
        }
      }
      const closeEvt = await flooder.waitForClose(3000);
      const floodClosedCode = closeEvt.code;

      const health = await fetch(`${isolated.baseUrl}/api/health`);
      assert.equal(health.status, 200);

      console.log(
        '[PERF][rate-limit-and-flood]',
        JSON.stringify({
          guestBurst28: { ok200: okCount, throttled429: throttledCount },
          wsFloodClosedCode: floodClosedCode,
        }),
      );

      assert.equal(okCount, 20, `Expected 20 guest creations before limit, got ${okCount}`);
      assert.equal(throttledCount, 8, `Expected 8 HTTP 429s under burst, got ${throttledCount}`);
      assert.equal(floodClosedCode, 4008, 'WS flood beyond WS_BURST must terminate with code 4008');
    } finally {
      await isolated.stop();
    }
  });
});
