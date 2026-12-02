import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { eq } from 'drizzle-orm';
import { getDb } from '../../server/db/client.ts';
import { userAchievementProgress, userInventory, userLoginActivity, users } from '../../server/db/schema.ts';
import { PostgresUserRepository } from '../../server/db/userRepository.ts';

const testDatabaseUrl = process.env.ACHIEVEMENT_TEST_DATABASE_URL;

async function createTestUser(t: TestContext) {
  const originalUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = testDatabaseUrl!;
  const repo = new PostgresUserRepository();
  const discordId = randomUUID();
  t.after(async () => {
    try {
      const db = await getDb();
      await db?.delete(users).where(eq(users.discordId, discordId));
    } finally {
      await repo.close();
      if (originalUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = originalUrl;
    }
  });
  const { id } = await repo.upsertDiscordUser({ discordId, username: 'Climber' });
  return { id, repo };
}

async function progress(id: string) {
  const db = await getDb();
  assert.ok(db);
  const rows = await db.select().from(userAchievementProgress).where(eq(userAchievementProgress.userId, id));
  return new Map(rows.map((row) => [row.achievementId, row]));
}

test('PostgreSQL counts concurrent check-ins once and preserves unlocks after gaps and restarts', { skip: !testDatabaseUrl }, async (t) => {
  const { id, repo } = await createTestUser(t);
  const worker = new PostgresUserRepository();
  const login = (day: number, repository = repo) => repository.recordDailyLogin(id, Date.UTC(2026, 0, day));
  await Promise.all(Array.from({ length: 24 }, (_, i) => login(1, i % 2 ? repo : worker)));
  assert.deepEqual((await repo.getInventory(id))?.items, []);
  assert.equal((await progress(id)).get('login_10')?.progress, 1);
  await login(2);
  await login(4);
  const afterGap = await progress(id);
  assert.equal(afterGap.get('login_streak_7')?.progress, 1);
  assert.equal(afterGap.get('login_3')?.unlocked, true);
  assert.equal(afterGap.get('login_10')?.progress, 3);

  await repo.close();
  await login(4, worker);
  for (let day = 5; day <= 9; day++) await login(day, worker);
  assert.equal((await progress(id)).get('login_streak_7')?.progress, 6);
  await Promise.all([login(10), login(10, worker)]);
  await login(12);
  await login(11, worker); // Stale events do not rewrite the saved day.
  await repo.recordDailyLogin('missing', Date.UTC(2026, 0, 12));
  assert.deepEqual((await repo.getInventory(id))?.items.map(({ id: itemId }) => itemId).sort(), ['amber_cap', 'jade_coat', 'ruby_coat']);
  assert.equal((await progress(id)).get('login_streak_7')?.unlocked, true);
  const db = await getDb();
  assert.ok(db);
  const activity = await db.select().from(userLoginActivity).where(eq(userLoginActivity.userId, id));
  assert.equal(activity.length, 1);
  assert.equal(activity[0].loginCount, 10);
  assert.equal(activity[0].loginStreak, 1);
});

test('PostgreSQL keeps legacy rewards but replaces unfinished OAuth counts with distinct days', { skip: !testDatabaseUrl }, async (t) => {
  const { id, repo } = await createTestUser(t);
  const db = await getDb();
  assert.ok(db);
  await db.insert(userAchievementProgress).values([
    { userId: id, achievementId: 'login_3', progress: 3, unlocked: true },
    { userId: id, achievementId: 'login_10', progress: 9 },
  ]);
  await db.insert(userInventory).values({ userId: id, itemId: 'amber_cap' });
  await repo.recordDailyLogin(id, Date.UTC(2026, 0, 1));
  const saved = await progress(id);
  assert.equal(saved.get('login_3')?.unlocked, true);
  assert.equal(saved.get('login_10')?.progress, 1);
  assert.equal(saved.get('login_streak_7')?.progress, 1);
  assert.deepEqual((await repo.getInventory(id))?.items, [{ id: 'amber_cap' }]);
});

test('PostgreSQL merges answer progress and persists the one-time reward with its unlock', { skip: !testDatabaseUrl }, async (t) => {
  const { id, repo } = await createTestUser(t);
  await repo.recordAchievementProgress([
    { userId: id, achievementId: 'streak_7', value: 5 },
    { userId: id, achievementId: 'streak_7', value: 3 },
    { userId: id, achievementId: 'tier6_5', value: 1 },
    { userId: id, achievementId: 'tier6_5', value: 3 },
    { userId: 'missing', achievementId: 'tier6_1', value: 1 },
  ]);
  await repo.recordAchievementProgress([
    { userId: id, achievementId: 'streak_7', value: 4 },
    { userId: id, achievementId: 'tier6_5', value: 1 },
  ]);
  assert.ok((await repo.equipItem(id, 'shock_hammer')).ok);
  await repo.close();
  const reopened = await repo.getInventory(id);
  assert.deepEqual(reopened?.items, [{ id: 'shock_hammer' }]);
  assert.equal(reopened.equippedHeadId, 'shock_hammer');
  const persisted = await progress(id);
  assert.equal(persisted.get('streak_7')?.progress, 5);
  assert.equal(persisted.get('tier6_5')?.unlocked, true);
  assert.ok((await repo.equipItem(id, null, 'head')).ok);
  assert.deepEqual(await repo.getInventory(id), { ...reopened, equippedHeadId: null });
});