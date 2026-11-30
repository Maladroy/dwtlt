import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { evaluateEffectiveRarity, recordAnswerPick } from '../../server/rarityEvaluator.ts';
import { RARITY_TIERS, resolveGameConfig } from '../../src/config/gameConfig.ts';
import { getRarityStyle } from '../../src/engine/gameLogic.ts';
import type { QuestionAnswer, QuestionEntry } from '../../src/engine/gameTypes.ts';

function makeQuestion(id: string, answers: QuestionAnswer[]): QuestionEntry {
  return {
    id,
    prompt: 'Sample prompt',
    category: 'Test',
    pack: 'science-nature',
    hint: 'Sample hint',
    answers,
  };
}

describe('server/rarityEvaluator.ts', () => {
  const cfg = resolveGameConfig();

  it('clamps base rarity into [1.0, 3.0] and returns exact base rarity when dynamic is disabled', () => {
    const staticCfg = { ...cfg, rarityDynamicEnabled: false };
    const lowAns: QuestionAnswer = { id: 'low', canonical: 'Low', aliases: [], rarity: 0.2 };
    const highAns: QuestionAnswer = { id: 'high', canonical: 'High', aliases: [], rarity: 4.8 };
    const midAns: QuestionAnswer = { id: 'mid', canonical: 'Mid', aliases: [], rarity: 2.137 };
    const q = makeQuestion('q_static_1', [lowAns, highAns, midAns]);

    assert.equal(evaluateEffectiveRarity(q, lowAns, 0, 5, staticCfg), 1.0);
    assert.equal(evaluateEffectiveRarity(q, highAns, 4, 5, staticCfg), 3.0);
    assert.equal(evaluateEffectiveRarity(q, midAns, 2, 5, staticCfg), 2.14);
  });

  it('applies scarcity bonus up to rarityDynamicScarcityBonusMax as floor clears progress', () => {
    const qId = `q_scarcity_${Date.now()}_${Math.random()}`;
    const ans: QuestionAnswer = { id: 'a1', canonical: 'Neon', aliases: [], rarity: 2.0 };
    const q = makeQuestion(qId, [ans]);

    const atStart = evaluateEffectiveRarity(q, ans, 0, 5, cfg);
    const atHalf = evaluateEffectiveRarity(q, ans, 2.5, 5, cfg);
    const atEnd = evaluateEffectiveRarity(q, ans, 5, 5, cfg);

    assert.equal(atStart, 2.0);
    assert.ok(atHalf > atStart);
    assert.equal(atEnd, Number((2.0 + cfg.rarityDynamicScarcityBonusMax).toFixed(2)));
  });

  it('lowers effective rarity for heavily picked popular answers and raises unpicked ones', () => {
    const qId = `q_freq_${Date.now()}_${Math.random()}`;
    const popular: QuestionAnswer = { id: 'pop', canonical: 'Popular', aliases: [], rarity: 2.0 };
    const niche: QuestionAnswer = { id: 'niche', canonical: 'Niche', aliases: [], rarity: 2.0 };
    const q = makeQuestion(qId, [popular, niche]);

    for (let i = 0; i < 30; i++) {
      recordAnswerPick(qId, 'pop');
    }

    const popEff = evaluateEffectiveRarity(q, popular, 0, 5, cfg);
    const nicheEff = evaluateEffectiveRarity(q, niche, 0, 5, cfg);

    assert.ok(popEff < 2.0, `Expected popular answer rarity < 2.0, got ${popEff}`);
    assert.ok(nicheEff > 2.0, `Expected unpicked answer rarity > 2.0, got ${nicheEff}`);
  });

  it('handles periodic decay past DECAY_THRESHOLD (400 picks) without NaN or bounds violations', () => {
    const qId = `q_decay_${Date.now()}_${Math.random()}`;
    const a1: QuestionAnswer = { id: 'a1', canonical: 'Alpha', aliases: [], rarity: 1.5 };
    const a2: QuestionAnswer = { id: 'a2', canonical: 'Beta', aliases: [], rarity: 2.5 };
    const q = makeQuestion(qId, [a1, a2]);

    for (let i = 0; i < 450; i++) {
      recordAnswerPick(qId, i % 10 === 0 ? 'a2' : 'a1');
    }

    const r1 = evaluateEffectiveRarity(q, a1, 2, 5, cfg);
    const r2 = evaluateEffectiveRarity(q, a2, 2, 5, cfg);
    assert.ok(Number.isFinite(r1) && r1 >= 1.0 && r1 <= 3.0);
    assert.ok(Number.isFinite(r2) && r2 >= 1.0 && r2 <= 3.0);
    assert.ok(r2 > r1);
  });

  it('aligns effective rarities cleanly with frontend RARITY_TIERS including Không Chung mâm', () => {
    assert.equal(getRarityStyle(2.45).label, 'Không Chung mâm');
    assert.equal(getRarityStyle(2.44).label, 'Khác bọt');
    assert.equal(getRarityStyle(2.0).label, 'Khác bọt');
    assert.equal(getRarityStyle(1.65).label, 'Out Trình');
    assert.equal(getRarityStyle(1.35).label, 'Có nét');
    assert.equal(getRarityStyle(1.15).label, 'Công nghiệp');
    assert.equal(getRarityStyle(1.0).label, 'Nhạt');

    // Verify RARITY_TIERS are strictly descending by minRarity
    for (let i = 1; i < RARITY_TIERS.length; i++) {
      assert.ok(RARITY_TIERS[i - 1].minRarity > RARITY_TIERS[i].minRarity);
    }
  });
});
