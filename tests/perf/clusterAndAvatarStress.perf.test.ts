import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { afterEach, describe, it } from 'node:test';
import WebSocket from 'ws';
import { FIXTURES } from '../../server/lib/avatar.fixtures.ts';
import { readMemoryMB, startEventLoopMonitor, summarizeLatencies } from './perfMetrics.ts';

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        server.close(() => reject(new Error('Failed to resolve free port')));
        return;
      }
      const { port } = addr;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function startClusterTestServer(opts: {
  workers: number;
  maxRoomsPerWorker: number;
}): Promise<{
  port: number;
  baseUrl: string;
  wsUrl: string;
  getLogs: () => string;
  stop: () => Promise<void>;
}> {
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}/ws`;
  const hasBuiltDist = fs.existsSync(path.resolve(process.cwd(), 'dist/index.html'));

  const child: ChildProcess = spawn(process.execPath, ['--import', 'tsx', 'server.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      NODE_ENV: hasBuiltDist ? 'production' : 'development',
      DISABLE_HMR: 'true',
      SESSION_SECRET: 'cluster-test-session-secret-32chars!!',
      CLUSTER_WORKERS: String(opts.workers),
      MAX_ROOMS_PER_WORKER: String(opts.maxRoomsPerWorker),
      MAX_WS_CONNECTIONS: '2000',
      WS_RATE_PER_SEC: '120',
      WS_BURST: '240',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let logs = '';
  child.stdout?.on('data', (chunk) => {
    logs += chunk.toString();
  });
  child.stderr?.on('data', (chunk) => {
    logs += chunk.toString();
  });

  const deadline = Date.now() + 25_000;
  let ready = false;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Cluster server exited early (${child.exitCode}):\n${logs}`);
    }
    try {
      const res = await fetch(`${baseUrl}/api/cluster/health`);
      if (res.ok) {
        const health = (await res.json()) as { workerCount?: number };
        if (health.workerCount === opts.workers) {
          ready = true;
          break;
        }
      }
    } catch {
      // retry until all workers register
    }
    await new Promise((r) => setTimeout(r, 150));
  }

  if (!ready) {
    child.kill('SIGTERM');
    throw new Error(`Timed out waiting for ${opts.workers} cluster workers:\n${logs}`);
  }

  return {
    port,
    baseUrl,
    wsUrl,
    getLogs: () => logs,
    stop: async () => {
      if (child.exitCode !== null) return;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          resolve();
        }, 5000);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
        child.kill('SIGTERM');
      });
    },
  };
}

describe('Multi-Worker Cluster & Content-Addressed Avatar Stress Suite', () => {
  const stopFns: Array<() => Promise<void>> = [];
  const openSockets: WebSocket[] = [];

  afterEach(async () => {
    for (const ws of openSockets) {
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
    openSockets.length = 0;
    while (stopFns.length > 0) {
      const fn = stopFns.pop()!;
      await fn();
    }
  });

  it('spills rooms cleanly across 4 workers (bypassing single-process cap), caches/serves /api/avatars/:hash, and pipes cross-worker WS traffic with tiny sync frames', async () => {
    const WORKERS = 4;
    const CAP_PER_WORKER = 2; // Effective cluster capacity = 8 rooms (vs 2 single-process)
    const server = await startClusterTestServer({
      workers: WORKERS,
      maxRoomsPerWorker: CAP_PER_WORKER,
    });
    stopFns.push(server.stop);

    const basePngBuf = Buffer.from(FIXTURES.PNG.split(',')[1], 'base64');
    const paddedPngBuf = Buffer.concat([basePngBuf, Buffer.alloc(18_000, 1)]);
    const largeAvatar = `data:image/png;base64,${paddedPngBuf.toString('base64')}`;
    assert.ok(largeAvatar.length > 20_000);

    // 1. Create 8 rooms sequentially (4x single-worker cap of 2) using distinct guests
    const rooms: Array<{
      code: string;
      host: { playerId: string; token: string };
      avatarHash: string | null;
    }> = [];

    const createLatencies: number[] = [];
    for (let i = 0; i < WORKERS * CAP_PER_WORKER; i++) {
      const gRes = await fetch(`${server.baseUrl}/api/session/guest`, {
        method: 'POST',
        headers: { Connection: 'close' },
      });
      assert.equal(gRes.status, 200);
      const guest = (await gRes.json()) as { playerId: string; token: string };

      const t0 = performance.now();
      const cRes = await fetch(`${server.baseUrl}/api/rooms`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${guest.token}`,
          Connection: 'close',
        },
        body: JSON.stringify({
          name: `ClusterHost_${i}`,
          avatarDataUrl: largeAvatar,
          roomName: `Cluster Room ${i}`,
          isPublic: true,
        }),
      });
      createLatencies.push(performance.now() - t0);
      assert.equal(
        cRes.status,
        200,
        `Room ${i} failed (status=${cRes.status}, body=${cRes.status !== 200 ? await cRes.text() : ''})`,
      );
      const created = (await cRes.json()) as {
        room: { code: string; players: Array<{ avatarHash?: string | null }> };
      };
      rooms.push({
        code: created.room.code,
        host: guest,
        avatarHash: created.room.players[0]?.avatarHash ?? null,
      });
    }

    // 2. Verify 9th room returns 503 when all 4 workers reach CAP_PER_WORKER=2
    const overflowGuestRes = await fetch(`${server.baseUrl}/api/session/guest`, {
      method: 'POST',
    });
    const overflowGuest = (await overflowGuestRes.json()) as { playerId: string; token: string };
    const overflowRes = await fetch(`${server.baseUrl}/api/rooms`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${overflowGuest.token}`,
      },
      body: JSON.stringify({ name: 'OverflowUser', isPublic: true }),
    });
    assert.equal(overflowRes.status, 503, `Expected 503 at cluster capacity (8/8 rooms), got ${overflowRes.status}`);

    // 3. Verify cluster balanced 8 rooms across all 4 workers (2 rooms per worker)
    const healthRes = await fetch(`${server.baseUrl}/api/cluster/health`);
    assert.equal(healthRes.status, 200);
    const clusterHealth = (await healthRes.json()) as {
      workerCount: number;
      totalRooms: number;
      workers: Array<{ workerId: string; roomCount: number; wsCount: number }>;
    };
    assert.equal(clusterHealth.workerCount, WORKERS);
    assert.equal(clusterHealth.totalRooms, WORKERS * CAP_PER_WORKER);
    for (const w of clusterHealth.workers) {
      assert.equal(w.roomCount, CAP_PER_WORKER, `Expected even spread (${CAP_PER_WORKER}/worker), got ${JSON.stringify(clusterHealth.workers)}`);
    }

    // 4. Verify GET /api/rooms merges public rooms across all workers WITHOUT inline base64 blobs
    const listRes = await fetch(`${server.baseUrl}/api/rooms`);
    assert.equal(listRes.status, 200);
    const listBody = (await listRes.json()) as {
      rooms: Array<{ code: string; climbers: Array<{ avatarDataUrl: string | null; avatarHash?: string | null }> }>;
    };
    assert.equal(listBody.rooms.length, WORKERS * CAP_PER_WORKER);
    for (const listedRoom of listBody.rooms) {
      const avUrl = listedRoom.climbers[0]?.avatarDataUrl ?? '';
      assert.ok(avUrl.startsWith('/api/avatars/'), `Expected slim avatar URL in listing, got ${avUrl.slice(0, 40)}`);
    }

    // 5. Verify GET /api/avatars/:hash fetches immutable binary PNG across ANY worker hitting the cluster
    const sampleHash = rooms[0].avatarHash;
    assert.ok(sampleHash && /^[a-f0-9]{16}$/.test(sampleHash), `Expected valid avatarHash, got ${sampleHash}`);
    for (let k = 0; k < 8; k++) {
      const avRes: Response = await fetch(`${server.baseUrl}/api/avatars/${sampleHash}`);
      assert.equal(avRes.status, 200);
      assert.equal(avRes.headers.get('content-type'), 'image/png');
      assert.match(avRes.headers.get('cache-control') ?? '', /immutable/);
      const buf = Buffer.from(await avRes.arrayBuffer());
      assert.ok(buf.byteLength > 18_000, `Expected full PNG payload, got ${buf.byteLength} bytes`);
    }

    // 6. Connect 4 real WS players per room (32 players total across workers), start matches & measure sync frames
    const PLAYERS_PER_ROOM = 4;
    const allSyncSizes: number[] = [];
    let avatarFrameHits = 0;
    const roomSockets: WebSocket[][] = [];

    const connectClient = async (
      guest: { playerId: string; token: string },
      roomCode: string,
      name: string,
    ): Promise<WebSocket> => {
      const ws = new WebSocket(server.wsUrl);
      openSockets.push(ws);
      let firstSyncSeen = false;
      ws.on('message', (raw) => {
        const text = raw.toString('utf8');
        if (text.includes('"type":"room:avatars"')) {
          avatarFrameHits += 1;
        } else if (text.includes('"type":"sync"')) {
          allSyncSizes.push(Buffer.byteLength(text, 'utf8'));
          firstSyncSeen = true;
        }
      });
      await new Promise<void>((resolve, reject) => {
        ws.once('open', () => resolve());
        ws.once('error', reject);
      });
      ws.send(
        JSON.stringify({
          type: 'auth',
          token: guest.token,
          roomCode,
          profile: { name, avatarDataUrl: largeAvatar },
        }),
      );
      const waitDeadline = Date.now() + 5000;
      while (!firstSyncSeen && Date.now() < waitDeadline) {
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.ok(firstSyncSeen, `Timed out waiting for sync on cross-worker room ${roomCode}`);
      return ws;
    };

    // Pre-mint 7 additional guests (total guest mints across test = 16, staying safely under the 20/min IP limit)
    const guestPool: Array<{ playerId: string; token: string }> = rooms.map((r) => r.host);
    for (let g = 0; g < 7; g++) {
      const gRes = await fetch(`${server.baseUrl}/api/session/guest`, { method: 'POST' });
      assert.equal(gRes.status, 200, `Guest session mint failed at ${g}: status=${gRes.status}`);
      guestPool.push((await gRes.json()) as { playerId: string; token: string });
    }

    for (let r = 0; r < rooms.length; r++) {
      const roomInfo = rooms[r];
      const sockets: WebSocket[] = [];
      sockets.push(await connectClient(roomInfo.host, roomInfo.code, `ClusterHost_${r}`));

      for (let p = 1; p < PLAYERS_PER_ROOM; p++) {
        const guest = guestPool[(r + p) % guestPool.length];
        // Cross-worker HTTP join validates room discovery + reservation across workers
        const jRes = await fetch(`${server.baseUrl}/api/rooms/${roomInfo.code}/join`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${guest.token}` },
        });
        assert.equal(jRes.status, 200, `Cross-worker join failed for room ${roomInfo.code} (${jRes.status})`);
        sockets.push(await connectClient(guest, roomInfo.code, `ClusterClimber_${r}_${p}`));
      }

      // Start match across worker boundary!
      sockets[0].send(JSON.stringify({ type: 'match:start' }));
      roomSockets.push(sockets);
    }

    // Drive active gameplay burst for 1s
    const loopMon = startEventLoopMonitor();
    const memBefore = readMemoryMB();
    allSyncSizes.length = 0;
    await new Promise((r) => setTimeout(r, 500));
    for (const sockets of roomSockets) {
      for (const s of sockets) {
        s.send(JSON.stringify({ type: 'match:typing', text: 'vietnam' }));
        s.send(JSON.stringify({ type: 'match:submit_answer', answer: 'vietnam' }));
      }
    }
    await new Promise((r) => setTimeout(r, 700));
    const loopLag = loopMon.stop();
    const memAfter = readMemoryMB();

    const avgSyncKB =
      allSyncSizes.length > 0
        ? Number((allSyncSizes.reduce((a, b) => a + b, 0) / allSyncSizes.length / 1024).toFixed(2))
        : 0;

    console.log(
      '[PERF][cluster-4-workers-32-ws-avatars]',
      JSON.stringify({
        workers: WORKERS,
        capPerWorker: CAP_PER_WORKER,
        roomsCreatedAcrossCluster: rooms.length,
        overflowStatus: overflowRes.status,
        createRoomLatencyMs: summarizeLatencies(createLatencies),
        avatarFramesDelivered: avatarFrameHits,
        steadyStateSyncFrames: allSyncSizes.length,
        avgSyncFrameKB: avgSyncKB,
        coordinatorLoopLagMs: loopLag,
        coordinatorMemoryMB: memAfter,
        memDeltaRSS: Number((memAfter.rssMB - memBefore.rssMB).toFixed(2)),
      }),
    );

    assert.ok(avatarFrameHits >= rooms.length * PLAYERS_PER_ROOM);
    assert.ok(allSyncSizes.length >= 60, `Expected ongoing match sync frames, got ${allSyncSizes.length}`);
    assert.ok(avgSyncKB < 10, `Expected slimmed sync frame < 10 KB, got ${avgSyncKB} KB`);
  });
});
