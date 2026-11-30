import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  BASELINE_ELO,
  MASTER_ELO,
  MAX_ELO,
  MIN_ELO,
  calculateRankedMatchElo,
  clampElo,
  computeDynamicKFactor,
  getRankTier,
  type EloParticipantInput,
} from '../../src/engine/elo.ts';

function makeParticipant(
  id: string,
  overrides: Partial<EloParticipantInput> = {},
): EloParticipantInput {
  return {
    playerId: id,
    elo: BASELINE_ELO,
    rankedGames: 10,
    isGuest: false,
    alive: false,
    health: 0,
    correctAnswers: 2,
    bestStreak: 1,
    ...overrides,
  };
}

describe('src/engine/elo.ts', () => {
  it('defines expected baseline (500), master (5000), and clamp bounds [100, 10000]', () => {
    assert.equal(BASELINE_ELO, 500);
    assert.equal(MASTER_ELO, 5000);
    assert.equal(MIN_ELO, 100);
    assert.equal(MAX_ELO, 10000);

    assert.equal(clampElo(NaN), BASELINE_ELO);
    assert.equal(clampElo(undefined), BASELINE_ELO);
    assert.equal(clampElo(20), MIN_ELO);
    assert.equal(clampElo(99999), MAX_ELO);
    assert.equal(clampElo(1234.6), 1235);
  });

  it('maps ELO thresholds to correct RankTier badges including Master at 5000', () => {
    assert.equal(getRankTier(100).id, 'bronze');
    assert.equal(getRankTier(749).id, 'bronze');
    assert.equal(getRankTier(750).id, 'silver');
    assert.equal(getRankTier(1200).id, 'gold');
    assert.equal(getRankTier(2000).id, 'platinum');
    assert.equal(getRankTier(3000).id, 'diamond');
    assert.equal(getRankTier(4000).id, 'grandmaster');
    assert.equal(getRankTier(4999).id, 'grandmaster');
    assert.equal(getRankTier(5000).id, 'master');
    assert.equal(getRankTier(5000).label, 'Kỳ Vương');
  });

  it('computes dynamic K-factor scaling down by ELO bracket, up for placement games & underdogs, and normalized for multiplayer', () => {
    const kLow = computeDynamicKFactor(500, 10, 500, 2);
    const kMid = computeDynamicKFactor(2000, 10, 2000, 2);
    const kHigh = computeDynamicKFactor(4500, 10, 4500, 2);
    const kMaster = computeDynamicKFactor(5200, 10, 5200, 2);

    assert.ok(kLow > kMid && kMid > kHigh && kHigh > kMaster);

    const kPlacement = computeDynamicKFactor(500, 0, 500, 2);
    assert.ok(kPlacement > kLow);

    const kUnderdog = computeDynamicKFactor(500, 10, 1200, 2);
    assert.ok(kUnderdog > kLow);

    const k4Players = computeDynamicKFactor(500, 10, 500, 4);
    assert.ok(k4Players < kLow);
  });

  it('excludes guest accounts completely and returns {} if fewer than 2 non-guests remain', () => {
    const withOneRealOneGuest = calculateRankedMatchElo([
      makeParticipant('real1', { alive: true, health: 2 }),
      makeParticipant('guest1', { isGuest: true, alive: false, health: 0 }),
    ]);
    assert.deepEqual(withOneRealOneGuest, {});

    const twoRealOneGuest = calculateRankedMatchElo([
      makeParticipant('real1', { alive: true, health: 2 }),
      makeParticipant('real2', { alive: false, health: 0 }),
      makeParticipant('guest1', { isGuest: true, alive: false, health: 0 }),
    ]);
    assert.equal('guest1' in twoRealOneGuest, false);
    assert.equal('real1' in twoRealOneGuest, true);
    assert.equal('real2' in twoRealOneGuest, true);
    assert.equal(twoRealOneGuest.real1.won, true);
    assert.ok(twoRealOneGuest.real1.delta >= 10);
    assert.ok(twoRealOneGuest.real2.delta < 0);
  });

  it('guarantees >= +10 ELO for solo winner even in heavily favored upsets', () => {
    const res = calculateRankedMatchElo([
      makeParticipant('titan', { elo: 4500, rankedGames: 200, alive: true, health: 2 }),
      makeParticipant('novice', { elo: 500, rankedGames: 20, alive: false, health: 0 }),
    ]);
    assert.equal(res.titan.rank, 1);
    assert.equal(res.titan.won, true);
    assert.ok(res.titan.delta >= 10);
  });

  it('applies placement tiebreakers (alive > health > correctAnswers > bestStreak) and shared ranks on exact ties', () => {
    const res = calculateRankedMatchElo([
      makeParticipant('p1', { alive: true, health: 1, correctAnswers: 4 }),
      makeParticipant('p2', { alive: false, health: 0, correctAnswers: 5, bestStreak: 3 }),
      makeParticipant('p3', { alive: false, health: 0, correctAnswers: 3, bestStreak: 2 }),
      makeParticipant('p4', { alive: false, health: 0, correctAnswers: 3, bestStreak: 2 }),
    ]);

    assert.equal(res.p1.rank, 1);
    assert.equal(res.p2.rank, 2);
    assert.equal(res.p3.rank, 3);
    assert.equal(res.p4.rank, 3);
    assert.equal(res.p3.delta, res.p4.delta);
  });
});
