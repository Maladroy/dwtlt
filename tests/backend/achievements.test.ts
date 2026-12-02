import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ACHIEVEMENTS, AchievementBuffer, answerAchievementUpdates, loginAchievementUpdates, type AchievementUpdate } from '../../server/achievements.ts';
import { InMemoryUserRepository } from '../../server/db/userRepository.ts';
import { SERVER_QUESTIONS } from '../../server/questionBank.ts';
import { COSMETIC_CATALOG } from '../../src/config/cosmetics.ts';
import { getRarityStyle } from '../../src/engine/gameLogic.ts';

test('achievement rules use unique IDs and real rewards, questions, and answers', () => {
  assert.equal(new Set(ACHIEVEMENTS.map(({ id }) => id)).size, ACHIEVEMENTS.length);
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
  buffer.add(loginAchievementUpdates('unknown-user'));
  assert.equal(writeBatches.length, 0);
  await buffer.flush();
  assert.equal(writeBatches.length, 1);
  const first = await repo.getInventory(id);
  const entry = (id: string, snapshot = first) => snapshot?.achievements?.find((row) => row.id === id);
  assert.deepEqual(first?.items.map(({ id }) => id).sort(), ['boxing_gloves', 'mosaic_tile', 'neon_ink_bottle']);
  assert.equal(entry('tier6_5')?.progress, 2);
  assert.equal(entry('streak_4')?.progress, 3);
  assert.equal(entry('tech_apple')?.progress, 0);
  assert.equal(await repo.getInventory('unknown-user'), null);

  answer('tech_brands', 'tb_0', 1, 1);
  answer('tech_brands', 'tb_0', 3, 2, 2);
  await buffer.flush();
  const next = await repo.getInventory(id);
  assert.equal(entry('tier6_5', next)?.progress, 3);
  assert.equal(entry('streak_4', next)?.progress, 3);
  assert.equal(entry('tech_apple', next)?.unlocked, true);
  assert.equal(next?.items.filter(({ id }) => id === 'black_marker').length, 1);
  await repo.recordAchievementProgress([{ userId: id, achievementId: 'tech_apple', value: 1 }]);
  assert.deepEqual(await repo.getInventory(id), next);
});