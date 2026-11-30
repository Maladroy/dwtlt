import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { afterEach, describe, it } from 'node:test';
import type { WebSocket } from 'ws';
import { resolveGameConfig } from '../../src/config/gameConfig.ts';
import { matchAnswer } from '../../server/matcher.ts';
import { SERVER_QUESTIONS } from '../../server/questionBank.ts';
import { RoomManager } from '../../server/roomManager.ts';
import { FIXTURES } from '../../server/lib/avatar.fixtures.ts';
import {
  readMemoryMB,
  startEventLoopMonitor,
  summarizeLatencies,
} from './perfMetrics.ts';

class CountingMockSocket {
  readyState = 1;
  framesReceived = 0;
  bytesReceived = 0;
  syncBytes = 0;
  syncFrames = 0;
  avatarFrames = 0;
  typingFrames = 0;
  lastError: string | null = null;

  send(raw: string): void {
    const len = Buffer.byteLength(raw, 'utf8');
    this.framesReceived += 1;
    this.bytesReceived += len;
    if (raw.includes('"type":"sync"')) {
      this.syncFrames += 1;
      this.syncBytes += len;
    } else if (raw.includes('"type":"room:avatars"')) {
      this.avatarFrames += 1;
    } else if (raw.includes('"type":"typing"')) {
      this.typingFrames += 1;
    } else if (raw.includes('"type":"error"')) {
      this.lastError = raw;
    }
  }

  resetCounters(): void {
    this.framesReceived = 0;
    this.bytesReceived = 0;
    this.syncBytes = 0;
    this.syncFrames = 0;
    this.avatarFrames = 0;
    this.typingFrames = 0;
  }

  close(): void {
    this.readyState = 3;
  }
}

describe('Performance & Stress Suite (Matcher, Matchmaking, RoomManager)', () => {
  const managers: RoomManager[] = [];

  function createManager(): RoomManager {
    const rm = new RoomManager();
    managers.push(rm);
    return rm;
  }

  afterEach(() => {
    for (const rm of managers) {
      rm.dispose();
    }
    managers.length = 0;
  });

  it('benchmarks matchAnswer CPU throughput across exact, fuzzy typo, and adversarial miss inputs', () => {
    const cfg = resolveGameConfig({ autocorrectEnabled: true });
    const sortedByAnswers = [...SERVER_QUESTIONS].sort((a, b) => b.answers.length - a.answers.length);
    const heavyQuestion = sortedByAnswers[0] ?? SERVER_QUESTIONS[0];
    const emptyClaimed = new Set<string>();

    // Warm up question index cache
    matchAnswer(heavyQuestion.answers[0]?.canonical ?? 'test', heavyQuestion, emptyClaimed, cfg);

    // 1. Exact lookups
    const exactSamples: number[] = [];
    const exactInputs = heavyQuestion.answers.slice(0, 20).map((a) => a.canonical);
    const exactStart = performance.now();
    for (let i = 0; i < 8000; i++) {
      const inp = exactInputs[i % exactInputs.length];
      const t0 = performance.now();
      const res = matchAnswer(inp, heavyQuestion, emptyClaimed, cfg);
      exactSamples.push(performance.now() - t0);
      assert.equal(res.matched, true);
    }
    const exactTotalMs = performance.now() - exactStart;

    // 2. Fuzzy typo lookups (triggering bigram candidate ranking)
    const fuzzySamples: number[] = [];
    const fuzzyInputs = exactInputs
      .filter((s) => s.length >= 5)
      .map((s) => `${s.slice(0, -2)}${s.slice(-1)}`);
    const fuzzyStart = performance.now();
    for (let i = 0; i < 2000; i++) {
      const inp = fuzzyInputs[i % fuzzyInputs.length] ?? 'vietnam';
      const t0 = performance.now();
      matchAnswer(inp, heavyQuestion, emptyClaimed, cfg);
      fuzzySamples.push(performance.now() - t0);
    }
    const fuzzyTotalMs = performance.now() - fuzzyStart;

    // 3. Adversarial non-matching strings (worst-case fuzzy miss path)
    const missSamples: number[] = [];
    const missInputs = [
      'xyzqwertyuiopasdfghjkl',
      'khongcodapanhungdaihonbinhthuong',
      'aaaaaaaaaaabbbbbbbbbbb',
      '1234567890abcdefghij',
    ];
    const missStart = performance.now();
    for (let i = 0; i < 2000; i++) {
      const inp = missInputs[i % missInputs.length];
      const t0 = performance.now();
      const res = matchAnswer(inp, heavyQuestion, emptyClaimed, cfg);
      missSamples.push(performance.now() - t0);
      assert.equal(res.matched, false);
    }
    const missTotalMs = performance.now() - missStart;

    const exactStats = summarizeLatencies(exactSamples);
    const fuzzyStats = summarizeLatencies(fuzzySamples);
    const missStats = summarizeLatencies(missSamples);

    console.log(
      '[PERF][matchAnswer]',
      JSON.stringify({
        questionAnswers: heavyQuestion.answers.length,
        exactOpsPerSec: Math.round((8000 / exactTotalMs) * 1000),
        exactLatency: exactStats,
        fuzzyOpsPerSec: Math.round((2000 / fuzzyTotalMs) * 1000),
        fuzzyLatency: fuzzyStats,
        missOpsPerSec: Math.round((2000 / missTotalMs) * 1000),
        missLatency: missStats,
      }),
    );

    assert.ok(exactStats.p99Ms < 2, `Expected exact p99 < 2ms, got ${exactStats.p99Ms}ms`);
    assert.ok(fuzzyStats.p99Ms < 5, `Expected fuzzy p99 < 5ms, got ${fuzzyStats.p99Ms}ms`);
    assert.ok(missStats.p99Ms < 5, `Expected miss p99 < 5ms, got ${missStats.p99Ms}ms`);
  });

  it('stress-tests 125 concurrent active rooms x 8 players (1,000 simulated players) under 20Hz simulation & action bursts', async () => {
    const rm = createManager();
    const ROOM_COUNT = 125;
    const PLAYERS_PER_ROOM = 8;
    const memBefore = readMemoryMB();
    const loopMon = startEventLoopMonitor();

    const rooms: Array<{
      code: string;
      hostId: string;
      sockets: CountingMockSocket[];
      playerIds: string[];
    }> = [];

    const setupStart = performance.now();
    for (let r = 0; r < ROOM_COUNT; r++) {
      const hostId = `perf_u_${r}_0`;
      const created = rm.createRoom(
        hostId,
        { name: `Host_${r}`, avatarDataUrl: null },
        { isPublic: true, isGuest: true },
      );
      const sockets: CountingMockSocket[] = [];
      const playerIds: string[] = [hostId];

      const hostWs = new CountingMockSocket();
      const hostRes = rm.attachPlayerSocket(
        hostWs as unknown as WebSocket,
        created.code,
        hostId,
        { name: `Host_${r}` },
        true,
      );
      assert.equal(hostRes.ok, true);
      rm.handleSocketMessage(
        hostWs as unknown as WebSocket,
        JSON.stringify({ type: 'room:update_config', maxPlayers: 8 }),
      );
      sockets.push(hostWs);

      for (let p = 1; p < PLAYERS_PER_ROOM; p++) {
        const pid = `perf_u_${r}_${p}`;
        const ws = new CountingMockSocket();
        const res = rm.attachPlayerSocket(
          ws as unknown as WebSocket,
          created.code,
          pid,
          { name: `Climber_${r}_${p}` },
          true,
        );
        assert.equal(res.ok, true);
        sockets.push(ws);
        playerIds.push(pid);
      }

      rooms.push({ code: created.code, hostId, sockets, playerIds });
    }

    // Start matches across all 125 rooms simultaneously
    for (const room of rooms) {
      rm.handleSocketMessage(
        room.sockets[0] as unknown as WebSocket,
        JSON.stringify({ type: 'match:start' }),
      );
    }
    const setupMs = Number((performance.now() - setupStart).toFixed(2));

    // Drive active gameplay bursts over 1.6s while 125 x 50ms room timers tick
    const actionSamples: number[] = [];
    for (let wave = 0; wave < 8; wave++) {
      await new Promise((res) => setTimeout(res, 200));
      const t0 = performance.now();
      for (let r = 0; r < rooms.length; r++) {
        const room = rooms[r];
        const actorIdx = wave % PLAYERS_PER_ROOM;
        const actorWs = room.sockets[actorIdx];
        rm.handleSocketMessage(
          actorWs as unknown as WebSocket,
          JSON.stringify({ type: 'match:typing', text: `test_${wave}` }),
        );
        rm.handleSocketMessage(
          actorWs as unknown as WebSocket,
          JSON.stringify({ type: 'match:submit_answer', answer: 'vietnam' }),
        );
      }
      actionSamples.push(performance.now() - t0);
    }

    const memAfter = readMemoryMB();
    const loopLag = loopMon.stop();

    let totalFrames = 0;
    let totalBytes = 0;
    let totalSyncs = 0;
    let errorFrames = 0;
    for (const room of rooms) {
      for (const s of room.sockets) {
        totalFrames += s.framesReceived;
        totalBytes += s.bytesReceived;
        totalSyncs += s.syncFrames;
        if (s.lastError) errorFrames += 1;
      }
    }

    console.log(
      '[PERF][1000-players-125-rooms]',
      JSON.stringify({
        rooms: ROOM_COUNT,
        players: ROOM_COUNT * PLAYERS_PER_ROOM,
        setupMs,
        waveActionBurstLatency: summarizeLatencies(actionSamples),
        eventLoopLagMs: loopLag,
        totalFramesDelivered: totalFrames,
        totalSyncFramesDelivered: totalSyncs,
        totalThroughputMB: Number((totalBytes / (1024 * 1024)).toFixed(2)),
        memoryDeltaMB: {
          rssDelta: Number((memAfter.rssMB - memBefore.rssMB).toFixed(2)),
          heapUsedDelta: Number((memAfter.heapUsedMB - memBefore.heapUsedMB).toFixed(2)),
          heapUsedEnd: memAfter.heapUsedMB,
          rssEnd: memAfter.rssMB,
        },
        errorFrames,
      }),
    );

    assert.equal(errorFrames, 0);
    assert.ok(totalSyncs >= ROOM_COUNT * PLAYERS_PER_ROOM * 5, 'Expected periodic 180ms sync ticks across all rooms');
    assert.ok(loopLag.p99Ms < 250, `Event loop p99 lag too high for 1,000 players: ${loopLag.p99Ms}ms`);
  });

  it('measures payload amplification when 20 rooms x 8 players carry 24KB custom avatarDataUrls', async () => {
    const rm = createManager();
    const basePngBuf = Buffer.from(FIXTURES.PNG.split(',')[1], 'base64');
    const paddedPngBuf = Buffer.concat([basePngBuf, Buffer.alloc(18_000, 0)]);
    const largeAvatar = `data:image/png;base64,${paddedPngBuf.toString('base64')}`;
    assert.ok(largeAvatar.length > 20_000);
    const rooms: CountingMockSocket[][] = [];

    for (let r = 0; r < 20; r++) {
      const hostId = `av_u_${r}_0`;
      const created = rm.createRoom(
        hostId,
        { name: `AvHost_${r}`, avatarDataUrl: largeAvatar },
        { isPublic: true, isGuest: true },
      );
      const sockets: CountingMockSocket[] = [];
      for (let p = 0; p < 8; p++) {
        const pid = `av_u_${r}_${p}`;
        const ws = new CountingMockSocket();
        const res = rm.attachPlayerSocket(
          ws as unknown as WebSocket,
          created.code,
          pid,
          { name: `Av_${r}_${p}`, avatarDataUrl: largeAvatar },
          true,
        );
        assert.equal(res.ok, true, `Failed attaching avatar player ${p} in room ${r}`);
        if (p === 0) {
          rm.handleSocketMessage(
            ws as unknown as WebSocket,
            JSON.stringify({ type: 'room:update_config', maxPlayers: 8 }),
          );
        }
        sockets.push(ws);
      }
      rm.handleSocketMessage(
        sockets[0] as unknown as WebSocket,
        JSON.stringify({ type: 'match:start' }),
      );
      rooms.push(sockets);
    }

    // Verify one-time avatar frames were delivered during join, then measure 1s steady-state sync
    let initialAvatarFrames = 0;
    for (const sockets of rooms) {
      for (const s of sockets) {
        initialAvatarFrames += s.avatarFrames;
        s.resetCounters();
      }
    }

    const loopMon = startEventLoopMonitor();
    await new Promise((res) => setTimeout(res, 1000));
    const loopLag = loopMon.stop();

    let totalBytes = 0;
    let totalSyncBytes = 0;
    let totalSyncs = 0;
    for (const sockets of rooms) {
      for (const s of sockets) {
        totalBytes += s.bytesReceived;
        totalSyncBytes += s.syncBytes;
        totalSyncs += s.syncFrames;
      }
    }
    const mbPerSec = Number((totalBytes / (1024 * 1024)).toFixed(2));
    const avgSyncKB = totalSyncs > 0 ? Number((totalSyncBytes / totalSyncs / 1024).toFixed(2)) : 0;

    console.log(
      '[PERF][avatar-payload-20-rooms]',
      JSON.stringify({
        rooms: 20,
        players: 160,
        initialAvatarFrames,
        totalSyncFrames: totalSyncs,
        avgSyncFrameKB: avgSyncKB,
        aggregateBytesMBOver1s: mbPerSec,
        eventLoopLagMs: loopLag,
      }),
    );

    assert.ok(initialAvatarFrames >= 160, `Expected one-time room:avatars frames, got ${initialAvatarFrames}`);
    assert.ok(totalSyncs > 0);
    assert.ok(avgSyncKB < 15, `Expected slimmed sync frame < 15 KB (was 274.63 KB), got ${avgSyncKB} KB`);
    assert.ok(mbPerSec < 25, `Expected steady-state throughput < 25 MB/s (was 453.79 MB/s), got ${mbPerSec} MB/s`);
  });

  it('stress-tests Ranked matchmaking queue (300 players) and Public room directory listing (200 rooms)', () => {
    const rm = createManager();

    // 1. Ranked Queue 300 players
    const enqueueSamples: number[] = [];
    const pollSamples: number[] = [];
    const playerIds: string[] = [];
    const matchedIds = new Set<string>();
    const matchedRoomCodes = new Set<string>();

    for (let i = 0; i < 300; i++) {
      const pid = `discord:rank_${i}`;
      playerIds.push(pid);
      const t0 = performance.now();
      const res = rm.joinRankedQueue(pid, {
        name: `Ranker_${i}`,
        elo: 500 + ((i * 37) % 1400),
        rankedGames: i % 30,
      });
      enqueueSamples.push(performance.now() - t0);
      if (res.status === 'matched') {
        matchedIds.add(pid);
        matchedRoomCodes.add(res.room.code);
      }
    }

    for (const pid of playerIds) {
      if (matchedIds.has(pid)) continue;
      const t0 = performance.now();
      const res = rm.pollRankedQueue(pid);
      pollSamples.push(performance.now() - t0);
      if (res.status === 'matched') {
        matchedIds.add(pid);
        matchedRoomCodes.add(res.room.code);
      }
    }

    // 2. Public Directory Listing across 200 public rooms
    for (let i = 0; i < 200; i++) {
      rm.createRoom(`pub_host_${i}`, { name: `PubHost_${i}` }, { isPublic: true, isGuest: true });
    }
    const listSamples: number[] = [];
    for (let i = 0; i < 250; i++) {
      const t0 = performance.now();
      const rooms = rm.listPublicRooms();
      listSamples.push(performance.now() - t0);
      assert.ok(rooms.length >= 200);
    }

    const enqueueStats = summarizeLatencies(enqueueSamples);
    const pollStats = summarizeLatencies(pollSamples);
    const listStats = summarizeLatencies(listSamples);

    console.log(
      '[PERF][matchmaking-and-directory]',
      JSON.stringify({
        rankedPlayers: 300,
        matchedCount: matchedIds.size,
        rankedRoomsCreated: matchedRoomCodes.size,
        enqueueLatencyMs: enqueueStats,
        pollLatencyMs: pollStats,
        publicRoomsCount: 200,
        listRooms250xLatencyMs: listStats,
      }),
    );

    assert.ok(matchedIds.size >= 280, `Expected majority of 300 ranked players to pair immediately, got ${matchedIds.size}`);
    assert.ok(enqueueStats.p95Ms < 15, `Expected ranked enqueue p95 < 15ms, got ${enqueueStats.p95Ms}ms`);
    assert.ok(listStats.p95Ms < 15, `Expected listPublicRooms p95 < 15ms, got ${listStats.p95Ms}ms`);
  });
});
