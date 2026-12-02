import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { AchievementBuffer, answerAchievementUpdates } from '../../server/achievements.ts';
import { InMemoryUserRepository } from '../../server/db/userRepository.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
const EVENTS_PER_BATCH = 100_000;
const MAX_RETAINED_HEAP = 3 * 1024 * 1024;
const gc = globalThis.gc;

function heapUsed(): number {
  assert.ok(gc);
  gc();
  return process.memoryUsage().heapUsed;
}

async function cpuMs(run: () => Promise<void>): Promise<number> {
  const start = process.cpuUsage();
  await run();
  const { user, system } = process.cpuUsage(start);
  return (user + system) / 1000;
}

function assertBounded(t: TestContext, before: number, earlyCpu: number, lateCpu: number) {
  const retained = heapUsed() - before;
  t.diagnostic(`retained heap: ${retained} B; CPU per ${EVENTS_PER_BATCH} events: ${earlyCpu.toFixed(1)} → ${lateCpu.toFixed(1)} ms`);
  assert.ok(retained < MAX_RETAINED_HEAP, `retained ${retained} B after repeated batches`);
  assert.ok(lateCpu < 1000, `last batch used ${lateCpu} ms CPU`);
  assert.ok(lateCpu < earlyCpu * 4 + 50, `CPU cost grew from ${earlyCpu} to ${lateCpu} ms`);
}

const options = { skip: gc ? false : 'run npm run test:perf:achievements to enable forced GC' };

test('daily logins stay bounded under same-day bursts and many days for a fixed set of users', options, async (t) => {
  const repo = new InMemoryUserRepository();
  const ids = await Promise.all(Array.from({ length: 16 }, async (_, i) =>
    (await repo.upsertDiscordUser({ discordId: `perf-${i}`, username: 'Climber' })).id));
  const start = Date.UTC(2026, 0, 1);
  let day = 0;
  const batch = async () => {
    for (let event = 0; event < EVENTS_PER_BATCH; event++) {
      // Four requests per user per day, then a fresh day for the same set of users.
      if (event % (ids.length * 4) === 0) day++;
      await repo.recordDailyLogin(ids[event % ids.length], start + day * DAY_MS);
    }
  };
  await batch();
  const before = heapUsed();
  const early = await cpuMs(batch);
  for (let i = 0; i < 6; i++) await batch();
  const late = await cpuMs(batch);
  assertBounded(t, before, early, late);
  for (const id of ids) {
    assert.deepEqual((await repo.getInventory(id))?.items.map((item) => item.id).sort(),
      ['amber_cap', 'jade_coat', 'ruby_coat']);
  }
});

test('flushed answer bursts do not retain past batches or accumulate CPU cost', options, async (t) => {
  const playersPerWindow = 1000;
  const windowsPerBatch = 10;
  let window = 0;
  let writes = 0;
  let wrongSizes = 0;
  const buffer = new AchievementBuffer(async (updates) => {
    writes++;
    if (updates.length !== playersPerWindow * 3) wrongSizes++;
  });
  const batch = async () => {
    for (let i = 0; i < windowsPerBatch; i++) {
      const events = Array.from({ length: playersPerWindow }, (_, player) => answerAchievementUpdates(`window-${window}-${player}`, {
        questionId: 'tech_brands', answerId: 'tb_0', tier: 6, bestStreak: 0, previousBestStreak: 0,
      }));
      window++;
      for (let event = 0; event < EVENTS_PER_BATCH / windowsPerBatch; event++) {
        buffer.add(events[event % playersPerWindow]);
      }
      await buffer.flush();
    }
  };
  await batch();
  const before = heapUsed();
  const early = await cpuMs(batch);
  for (let i = 0; i < 6; i++) await batch();
  const late = await cpuMs(batch);
  assertBounded(t, before, early, late);
  await buffer.flush();
  assert.equal(writes, window);
  assert.equal(wrongSizes, 0); // Three tier rules per player, not one update per answer.
});