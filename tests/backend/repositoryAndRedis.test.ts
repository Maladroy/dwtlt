import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { InMemoryUserRepository, PostgresUserRepository } from '../../server/db/userRepository.ts';
import { createRedisStore } from '../../server/redis.ts';

describe('UserRepository & RedisStore (Phase 2a)', () => {
  it('upserts Discord users, preserves customized names/avatars, and records idempotent ranked outcomes', async () => {
    const repo = new InMemoryUserRepository();
    const u1 = await repo.upsertDiscordUser({ discordId: '999000111222333444', username: 'DiscordNick' });
    assert.equal(u1.id, 'discord:999000111222333444');
    assert.equal(u1.elo, 500);

    await repo.updateCustomization(u1.id, { username: 'CustomName', accentColor: '#38bdf8' });
    // Subsequent login does NOT clobber customized username
    const reLogin = await repo.upsertDiscordUser({
      discordId: '999000111222333444',
      username: 'DiscordNick',
    });
    assert.equal(reLogin.username, 'CustomName');
    assert.equal(reLogin.accentColor, '#38bdf8');

    await repo.upsertDiscordUser({ discordId: '999000111222333555', username: 'Opponent' });

    const updated = await repo.recordRankedMatchResults({
      matchId: 'match_1',
      roomCode: 'ABCD12',
      winnerId: u1.id,
      floorReached: 4,
      endedReason: 'victory',
      participants: [
        {
          playerId: u1.id,
          eloBefore: 500,
          eloAfter: 545,
          delta: 45,
          won: true,
          disconnectedEarly: false,
          correctAnswers: 8,
          bestStreak: 4,
        },
        {
          playerId: 'discord:999000111222333555',
          eloBefore: 500,
          eloAfter: 465,
          delta: -35,
          won: false,
          disconnectedEarly: true,
          correctAnswers: 2,
          bestStreak: 1,
        },
      ],
    });
    assert.equal(updated[u1.id].elo, 545);
    assert.equal(updated[u1.id].peakElo, 545);
    assert.equal(updated[u1.id].rankedWins, 1);

    // Replaying same matchId is idempotent
    const replay = await repo.recordRankedMatchResults({
      matchId: 'match_1',
      roomCode: 'ABCD12',
      winnerId: u1.id,
      floorReached: 4,
      endedReason: 'victory',
      participants: [
        {
          playerId: u1.id,
          eloBefore: 545,
          eloAfter: 590,
          delta: 45,
          won: true,
          disconnectedEarly: false,
          correctAnswers: 8,
          bestStreak: 4,
        },
      ],
    });
    assert.deepEqual(replay, {});
    const afterReplay = await repo.getProfile(u1.id);
    assert.equal(afterReplay?.elo, 545);
    assert.equal(afterReplay?.rankedGames, 1);
  });

  it('supports one-time OAuth exchange codes, ELO cache, queue mirroring, and JWT/session revocation', async () => {
    const store = createRedisStore();
    await store.setCachedElo('discord:1', { elo: 1234, rankedGames: 7 });
    assert.deepEqual(await store.getCachedElo('discord:1'), { elo: 1234, rankedGames: 7 });

    await store.storeOAuthExchangeCode('code123', { token: 'tok', uid: 'discord:1' }, 60);
    assert.deepEqual(await store.consumeOAuthExchangeCode('code123'), {
      token: 'tok',
      uid: 'discord:1',
    });
    // Consumed once -> second consume returns null
    assert.equal(await store.consumeOAuthExchangeCode('code123'), null);

    await store.syncRankedQueueEntry({
      playerId: 'discord:1',
      name: 'One',
      elo: 1234,
      rankedGames: 7,
      enqueuedAt: 1000,
      lastPolledAt: 1000,
      matchedRoomCode: null,
    });
    assert.equal((await store.listRankedQueueEntries()).length, 1);
    await store.removeRankedQueueEntry('discord:1');
    assert.equal((await store.listRankedQueueEntries()).length, 0);

    await store.revokeSessionJti('jti-abc', 300);
    assert.equal(await store.isSessionRevoked('jti-abc'), true);
    assert.equal(await store.isSessionRevoked('jti-other'), false);
    await store.close();
  });

  it('loads PostgresUserRepository cleanly for production PostgreSQL mode', () => {
    const pgRepo = new PostgresUserRepository();
    assert.equal(pgRepo.isPersistentDb(), true);
  });
});
