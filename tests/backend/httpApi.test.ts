import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { startIsolatedTestServer, type TestServerHandle } from '../e2e/serverTestHarness.ts';

describe('server.ts HTTP API routes', () => {
  let srv: TestServerHandle;

  before(async () => {
    srv = await startIsolatedTestServer();
  });

  after(async () => {
    await srv.stop();
  });

  it('GET /api/health returns { ok: true }', async () => {
    const res = await fetch(`${srv.baseUrl}/api/health`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true });
  });

  it('POST /api/session/guest issues HMAC-signed token and rejects tampered or malformed Bearer tokens', async () => {
    const res = await fetch(`${srv.baseUrl}/api/session/guest`, { method: 'POST' });
    assert.equal(res.status, 200);
    const data = (await res.json()) as { playerId: string; token: string };
    assert.match(data.playerId, /^guest_[0-9a-f-]+$/);
    assert.match(data.token, /^guest\./);

    // Valid token works
    const okRoom = await fetch(`${srv.baseUrl}/api/rooms`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${data.token}`,
      },
      body: JSON.stringify({ name: 'Tester', isPublic: true }),
    });
    assert.equal(okRoom.status, 200);

    // Tampered signature rejected
    const parts = data.token.split('.');
    const tampered = `${parts[0]}.${parts[1]}.${parts[2].slice(0, -2)}XX`;
    const badRes = await fetch(`${srv.baseUrl}/api/rooms`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tampered}`,
      },
      body: JSON.stringify({ name: 'Hacker' }),
    });
    assert.equal(badRes.status, 401);

    // Unauthenticated rejected
    const noAuth = await fetch(`${srv.baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Anon' }),
    });
    assert.equal(noAuth.status, 401);
  });

  it('validates room creation, privacy, code format rules, and guest Ranked restrictions', async () => {
    const g1 = (await (await fetch(`${srv.baseUrl}/api/session/guest`, { method: 'POST' })).json()) as {
      playerId: string;
      token: string;
    };
    const g2 = (await (await fetch(`${srv.baseUrl}/api/session/guest`, { method: 'POST' })).json()) as {
      playerId: string;
      token: string;
    };

    // Guest cannot create Ranked room
    const rankedCreate = await fetch(`${srv.baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${g1.token}` },
      body: JSON.stringify({ name: 'GuestRank', isRanked: true }),
    });
    assert.equal(rankedCreate.status, 403);

    // Guest cannot join Ranked queue or poll status
    const rankedJoin = await fetch(`${srv.baseUrl}/api/matchmaking/ranked/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${g1.token}` },
      body: JSON.stringify({ name: 'GuestRank' }),
    });
    assert.equal(rankedJoin.status, 403);

    const rankedPoll = await fetch(`${srv.baseUrl}/api/matchmaking/ranked/status`, {
      headers: { Authorization: `Bearer ${g1.token}` },
    });
    assert.equal(rankedPoll.status, 403);

    // Create private room -> absent from GET /api/rooms, joinable by valid 6-char code
    const privRes = await fetch(`${srv.baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${g1.token}` },
      body: JSON.stringify({ name: 'PrivHost', isPublic: false }),
    });
    assert.equal(privRes.status, 200);
    const privBody = (await privRes.json()) as { room: { code: string; isPublic: boolean } };
    assert.equal(privBody.room.isPublic, false);
    assert.match(privBody.room.code, /^[A-Z0-9]{4,6}$/);

    const listRes = await (await fetch(`${srv.baseUrl}/api/rooms`)).json() as {
      rooms: Array<{ code: string }>;
    };
    assert.equal(listRes.rooms.some((r) => r.code === privBody.room.code), false);

    // Special chars / invalid length rejected with 400
    const badCode = await fetch(`${srv.baseUrl}/api/rooms/AB$12/join`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${g2.token}` },
    });
    assert.equal(badCode.status, 400);

    const tooLong = await fetch(`${srv.baseUrl}/api/rooms/ABCDEF1/join`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${g2.token}` },
    });
    assert.equal(tooLong.status, 400);

    const notFound = await fetch(`${srv.baseUrl}/api/rooms/ZZZZ99/join`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${g2.token}` },
    });
    assert.equal(notFound.status, 404);

    const validJoin = await fetch(`${srv.baseUrl}/api/rooms/${privBody.room.code}/join`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${g2.token}` },
    });
    assert.equal(validJoin.status, 200);
  });

  it('enforces WebSocket origin validation and sanitizes unsafe display names & spoofed avatars', async () => {
    const WebSocket = (await import('ws')).default;
    const { FIXTURES } = await import('../../server/lib/avatar.fixtures.ts');

    // Foreign browser Origin rejected on /ws upgrade with 403
    const foreignStatus = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(srv.wsUrl, { headers: { Origin: 'https://evil.example' } });
      ws.on('unexpected-response', (_req, res) => {
        resolve(res.statusCode ?? 0);
        ws.close();
      });
      ws.on('open', () => {
        ws.close();
        resolve(200);
      });
      ws.on('error', (err) => {
        if (!String(err.message).includes('403')) reject(err);
      });
    });
    assert.equal(foreignStatus, 403);

    // Same-origin header allowed? Let's test unsafe display name & spoofed PNG stripping
    const guest = (await (await fetch(`${srv.baseUrl}/api/session/guest`, { method: 'POST' })).json()) as {
      token: string;
    };
    const res = await fetch(`${srv.baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${guest.token}` },
      body: JSON.stringify({
        name: 'Ad\u200Bmin\u202E',
        roomName: 'Phòng\u00A0Xịn\u0000',
        avatarDataUrl: 'data:image/png;base64,QUJDRA==', // fake PNG header
      }),
    });
    assert.equal(res.status, 200);
    const created = (await res.json()) as {
      room: { hostName: string; name: string; players: Array<{ avatarDataUrl: string | null }> };
    };
    assert.equal(created.room.hostName, 'Admin');
    assert.equal(created.room.name, 'Phòng Xịn');
    assert.equal(created.room.players[0].avatarDataUrl, null);

    // Valid PNG fixture passes
    const res2 = await fetch(`${srv.baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${guest.token}` },
      body: JSON.stringify({
        name: 'ValidUser',
        avatarDataUrl: FIXTURES.PNG,
      }),
    });
    assert.equal(res2.status, 200);
    const created2 = (await res2.json()) as {
      room: { players: Array<{ avatarDataUrl: string | null }> };
    };
    assert.equal(created2.room.players[0].avatarDataUrl, FIXTURES.PNG);
  });

  it('[BUG PROBE] POST /api/rooms with Content-Type: application/json and empty body should default to {} rather than 400', async () => {
    const guest = (await (await fetch(`${srv.baseUrl}/api/session/guest`, { method: 'POST' })).json()) as {
      token: string;
    };
    const res = await fetch(`${srv.baseUrl}/api/rooms`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${guest.token}`,
      },
    });
    assert.equal(
      res.status,
      200,
      `BUG DETECTED (server.ts:96-151): Empty body with Content-Type: application/json returned HTTP ${res.status} (Fastify FST_ERR_CTP_EMPTY_JSON_BODY).`,
    );
  });

  it('enforces Discord OAuth state checks and guards /api/profile endpoints', async () => {
    const urlRes = await fetch(`${srv.baseUrl}/api/auth/discord/url`);
    // Without DISCORD_CLIENT_ID / DISCORD_CLIENT_SECRET in isolated test env, server returns 503 cleanly
    assert.ok(urlRes.status === 503 || urlRes.status === 200);

    // Tampered OAuth state rejected at callback
    const cbRes = await fetch(`${srv.baseUrl}/auth/callback?code=fake&state=oauth.tampered.sig`);
    assert.equal(cbRes.status, 400);
    const html = await cbRes.text();
    assert.ok(html.includes('DISCORD_OAUTH_ERROR'));

    // Invalid exchange code rejected
    const exRes = await fetch(`${srv.baseUrl}/api/auth/discord/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ exchangeCode: 'nonexistent-code' }),
    });
    assert.equal(exRes.status, 401);

    // Guest cannot access authenticated /api/profile
    const guest = (await (await fetch(`${srv.baseUrl}/api/session/guest`, { method: 'POST' })).json()) as {
      token: string;
    };
    const profRes = await fetch(`${srv.baseUrl}/api/profile`, {
      headers: { Authorization: `Bearer ${guest.token}` },
    });
    assert.equal(profRes.status, 401);

    const patchRes = await fetch(`${srv.baseUrl}/api/profile`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${guest.token}` },
      body: JSON.stringify({ username: 'Hacker' }),
    });
    assert.equal(patchRes.status, 401);
  });

  it('POST /api/matchmaking/random returns 404 without creating a room when none exist, and joins existing open rooms', async () => {
    const isolated = await startIsolatedTestServer();
    try {
      const seeker = (await (
        await fetch(`${isolated.baseUrl}/api/session/guest`, { method: 'POST' })
      ).json()) as { playerId: string; token: string };

      // 1. No public rooms -> returns 404 and does NOT create a new room
      const emptyRandom = await fetch(`${isolated.baseUrl}/api/matchmaking/random`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${seeker.token}`,
        },
        body: JSON.stringify({ name: 'RandomSeeker' }),
      });
      assert.equal(emptyRandom.status, 404);
      const listAfterEmpty = (await (
        await fetch(`${isolated.baseUrl}/api/rooms`)
      ).json()) as { rooms: unknown[] };
      assert.equal(listAfterEmpty.rooms.length, 0);

      // 2. Host creates a public room -> another user's Vào ngẫu nhiên joins that room!
      const host = (await (
        await fetch(`${isolated.baseUrl}/api/session/guest`, { method: 'POST' })
      ).json()) as { playerId: string; token: string };
      const createdRes = await fetch(`${isolated.baseUrl}/api/rooms`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${host.token}`,
        },
        body: JSON.stringify({ name: 'OpenHost', isPublic: true }),
      });
      assert.equal(createdRes.status, 200);
      const created = (await createdRes.json()) as { room: { code: string } };

      const joinedRandom = await fetch(`${isolated.baseUrl}/api/matchmaking/random`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${seeker.token}`,
        },
        body: JSON.stringify({ name: 'RandomSeeker' }),
      });
      assert.equal(joinedRandom.status, 200);
      const joinedBody = (await joinedRandom.json()) as {
        room: { code: string; players: Array<{ id: string }> };
        joinedExisting: boolean;
      };
      assert.equal(joinedBody.joinedExisting, true);
      assert.equal(joinedBody.room.code, created.room.code);
      assert.equal(joinedBody.room.players.some((p) => p.id === seeker.playerId), true);
    } finally {
      await isolated.stop();
    }
  });

  it('joins full rooms via POST /api/rooms/:code/join as spectator without occupying a player slot', async () => {
    const isolated = await startIsolatedTestServer();
    try {
      const WebSocket = (await import('ws')).default;
      const g1 = (await (await fetch(`${isolated.baseUrl}/api/session/guest`, { method: 'POST' })).json()) as {
        playerId: string;
        token: string;
      };
      const g2 = (await (await fetch(`${isolated.baseUrl}/api/session/guest`, { method: 'POST' })).json()) as {
        playerId: string;
        token: string;
      };
      const g3 = (await (await fetch(`${isolated.baseUrl}/api/session/guest`, { method: 'POST' })).json()) as {
        playerId: string;
        token: string;
      };

      const { room } = (await (
        await fetch(`${isolated.baseUrl}/api/rooms`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${g1.token}` },
          body: JSON.stringify({ name: 'Host', isPublic: true }),
        })
      ).json()) as { room: { code: string } };

      const wsHost = new WebSocket(isolated.wsUrl);
      await new Promise<void>((resolve) => wsHost.once('open', () => resolve()));
      wsHost.send(
        JSON.stringify({
          type: 'auth',
          token: g1.token,
          roomCode: room.code,
          profile: { name: 'Host' },
        }),
      );
      await new Promise((r) => setTimeout(r, 80));
      wsHost.send(JSON.stringify({ type: 'room:update_config', maxPlayers: 2 }));
      await new Promise((r) => setTimeout(r, 80));

      const joinP2 = await fetch(`${isolated.baseUrl}/api/rooms/${room.code}/join`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${g2.token}` },
      });
      assert.equal(joinP2.status, 200);

      // Room is now 2/2 -> g3 joins as spectator
      const joinSpec = await fetch(`${isolated.baseUrl}/api/rooms/${room.code}/join`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${g3.token}` },
      });
      assert.equal(joinSpec.status, 200);
      const specBody = (await joinSpec.json()) as {
        joinedAs: string;
        room: { players: unknown[]; spectators: Array<{ id: string }> };
      };
      assert.equal(specBody.joinedAs, 'spectator');
      assert.equal(specBody.room.players.length, 2);
      assert.equal(specBody.room.spectators.length, 1);
      assert.equal(specBody.room.spectators[0].id, g3.playerId);

      wsHost.close();
    } finally {
      await isolated.stop();
    }
  });
});
