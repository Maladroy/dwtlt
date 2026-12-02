import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { eq } from 'drizzle-orm';
import { loginAchievementUpdates } from '../../server/achievements.ts';
import { getDb } from '../../server/db/client.ts';
import { userAchievementProgress } from '../../server/db/schema.ts';
import { PostgresUserRepository } from '../../server/db/userRepository.ts';

const testDatabaseUrl = process.env.ACHIEVEMENT_TEST_DATABASE_URL;

test('PostgreSQL merges parallel progress and persists the one-time reward with its unlock', { skip: !testDatabaseUrl }, async (t) => {
  const originalUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = testDatabaseUrl!;
  const repo = new PostgresUserRepository();
  t.after(async () => {
    await repo.close();
    if (originalUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalUrl;
  });

  const { id } = await repo.upsertDiscordUser({ discordId: randomUUID(), username: 'Climber' });
  const progress = async () => {
    const db = await getDb();
    assert.ok(db);
    const rows = await db.select().from(userAchievementProgress).where(eq(userAchievementProgress.userId, id));
    return new Map(rows.map((row) => [row.achievementId, row]));
  };
  assert.deepEqual((await repo.getInventory(id))?.items, []);
  const login = () => repo.recordAchievementProgress(loginAchievementUpdates(id));
  await login();
  await Promise.all([login(), login()]);
  const inventory = await repo.getInventory(id);
  assert.deepEqual(inventory?.items, [{ id: 'amber_cap' }]);
  const afterLogin = await progress();
  assert.equal(afterLogin.get('login_3')?.unlocked, true);
  assert.equal(afterLogin.get('login_10')?.progress, 3);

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
  assert.ok((await repo.equipItem(id, 'amber_cap')).ok);
  await repo.close();
  const reopened = await repo.getInventory(id);
  assert.deepEqual(reopened?.items.map(({ id }) => id).sort(), ['amber_cap', 'shock_hammer']);
  assert.equal(reopened.equippedHeadId, 'amber_cap');
  const persisted = await progress();
  assert.equal(persisted.get('streak_7')?.progress, 5);
  assert.equal(persisted.get('tier6_5')?.unlocked, true);
  assert.ok((await repo.equipItem(id, null, 'head')).ok);
  assert.deepEqual(await repo.getInventory(id), { ...reopened, equippedHeadId: null });
});