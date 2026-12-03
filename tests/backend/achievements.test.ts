import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ACHIEVEMENTS, AchievementBuffer, answerAchievementUpdates, vietnamLoginDay, type AchievementUpdate } from '../../server/achievements.ts';
import { InMemoryUserRepository } from '../../server/db/userRepository.ts';
import { SERVER_QUESTIONS } from '../../server/questionBank.ts';
import { COSMETIC_CATALOG } from '../../src/config/cosmetics.ts';
import { getRarityStyle } from '../../src/engine/gameLogic.ts';

test('achievement rules use unique IDs and real rewards, questions, and answers', () => {
  assert.equal(new Set(ACHIEVEMENTS.map(({ id }) => id)).size, ACHIEVEMENTS.length);
  assert.deepEqual(new Set(ACHIEVEMENTS.map(({ rewardItemId }) => rewardItemId)), new Set(COSMETIC_CATALOG.map(({ id }) => id)));
  for (const { condition, rewardItemId, goal } of ACHIEVEMENTS) {
    assert.ok(Number.isSafeInteger(goal) && goal > 0);
    assert.ok(COSMETIC_CATALOG.some(({ id }) => id === rewardItemId));
    if (condition.kind === 'answer_match') {
      const question = SERVER_QUESTIONS.find(({ id }) => id === condition.questionId);
      assert.ok(question);
      if (condition.answerId) assert.ok(question.answers.some(({ id }) => id === condition.answerId));
    }
  }
});

test('answer events combine highest streak and cumulative rarity, and use exact question/answer IDs', async () => {
  const repo = new InMemoryUserRepository();
  const { id } = await repo.upsertDiscordUser({ discordId: '1', username: 'Climber' });
  const writeBatches: AchievementUpdate[][] = [];
  const buffer = new AchievementBuffer(async (updates) => {
    writeBatches.push(updates);
    await repo.recordAchievementProgress(updates);
  });
  const answer = (questionId: string, answerId: string, rarity: number, bestStreak: number, previousBestStreak = 0) =>
    buffer.add(answerAchievementUpdates(id, { questionId, answerId, tier: getRarityStyle(rarity).tier, bestStreak, previousBestStreak }));

  answer('other_question', 'tb_0', 2.69, 1);
  answer('tech_brands', 'tb_1', 2.7, 2, 1);
  answer('programming_langs', 'pl_0', 3, 3, 2);
  buffer.add([{ userId: 'unknown-user', achievementId: 'tier6_1', value: 1 }]);
  assert.equal(writeBatches.length, 0);
  await buffer.flush();
  assert.equal(writeBatches.length, 1);
  const first = await repo.getInventory(id);
  assert.deepEqual(first?.items, [{ id: 'mosaic_tile' }]);
  assert.equal(await repo.getInventory('unknown-user'), null);

  answer('periodic_elements', 'el_38', 1, 2);
  answer('periodic_elements', 'el_39', 3, 3, 2);
  await buffer.flush();
  assert.deepEqual((await repo.getInventory(id))?.items.map(({ id }) => id).sort(), ['black_marker', 'mosaic_tile']);

  answer('operating_systems', 'os_0', 3, 4, 3);
  answer('tech_brands', 'tb_2', 3, 1);
  await buffer.flush();
  const next = await repo.getInventory(id);
  assert.deepEqual(next?.items.map(({ id }) => id).sort(), ['black_marker', 'manga_sheet', 'mosaic_tile', 'shock_hammer', 'soap_romano']);
  await repo.recordAchievementProgress([{ userId: id, achievementId: 'elemental_nerd', value: 1 }]);
  assert.deepEqual(await repo.getInventory(id), next);
});

test('daily login counts distinct Vietnam calendar days, even across a year boundary', async () => {
  const repo = new InMemoryUserRepository();
  const { id } = await repo.upsertDiscordUser({ discordId: '1', username: 'Climber' });
  const { id: other } = await repo.upsertDiscordUser({ discordId: '2', username: 'Peer' });
  const midnight = Date.parse('2025-12-31T17:00:00Z'); // 2026-01-01 in Vietnam
  const dayMs = 24 * 60 * 60 * 1000;
  assert.equal(vietnamLoginDay(midnight - 1) + 1, vietnamLoginDay(midnight));
  assert.equal(vietnamLoginDay(midnight), vietnamLoginDay(midnight + dayMs - 1));
  await repo.recordAchievementProgress([
    { userId: id, achievementId: 'login_3', value: 10 },
    { userId: id, achievementId: 'login_streak_7', value: 10 },
  ]);
  await Promise.all(Array.from({ length: 50 }, () => repo.recordDailyLogin(id, midnight - 1)));
  await repo.recordDailyLogin(id, midnight);
  await repo.recordDailyLogin(id, midnight + dayMs - 1);
  await repo.recordDailyLogin(id, midnight - dayMs); // An older event must not rewind progress.
  await repo.recordDailyLogin(other, midnight);
  await repo.recordDailyLogin('unknown-user', midnight);
  assert.deepEqual((await repo.getInventory(id))?.items, []);
  assert.equal(await repo.getInventory('unknown-user'), null);
  await repo.recordDailyLogin(id, midnight + 2 * dayMs); // Jan 2 missed; still the third distinct day.
  assert.deepEqual((await repo.getInventory(id))?.items, [{ id: 'amber_cap' }]);
  assert.deepEqual((await repo.getInventory(other))?.items, []);
});

test('a missed day resets the login streak but does not reset the total or revoke a reward', async () => {
  const repo = new InMemoryUserRepository();
  const { id } = await repo.upsertDiscordUser({ discordId: '1', username: 'Climber' });
  const login = (day: number) => repo.recordDailyLogin(id, Date.UTC(2026, 0, day));
  const items = async () => (await repo.getInventory(id))?.items.map(({ id: itemId }) => itemId).sort();
  await login(1);
  await login(2);
  for (let day = 4; day <= 9; day++) await login(day);
  await login(9);
  assert.deepEqual(await items(), ['amber_cap']); // Eight days total, but only six in a row.
  await login(10);
  assert.deepEqual(await items(), ['amber_cap', 'ruby_coat']);
  await login(12);
  assert.deepEqual(await items(), ['amber_cap', 'jade_coat', 'ruby_coat']);
});

test('the achievement buffer coalesces bursts, drains an in-flight write, and stays idle after flush', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const batches: AchievementUpdate[][] = [];
  let finishFirstWrite!: () => void;
  const firstWrite = new Promise<void>((resolve) => { finishFirstWrite = resolve; });
  const buffer = new AchievementBuffer(async (updates) => {
    batches.push(updates);
    if (batches.length === 1) await firstWrite;
  });
  const answer = { userId: 'player', achievementId: 'tier6_15', value: 1 };
  for (let i = 0; i < 100; i++) buffer.add([answer]);
  t.mock.timers.tick(2999);
  assert.deepEqual(batches, []);
  t.mock.timers.tick(1);
  assert.deepEqual(batches, [[{ ...answer, value: 15 }]]);

  buffer.add([answer]);
  t.mock.timers.tick(9000);
  assert.equal(batches.length, 1);
  const drained = buffer.flush();
  finishFirstWrite();
  await drained;
  assert.deepEqual(batches, [[{ ...answer, value: 15 }], [answer]]);

  t.mock.timers.tick(9000);
  await buffer.flush();
  assert.equal(batches.length, 2);
});