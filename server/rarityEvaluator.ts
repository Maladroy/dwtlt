import type { ResolvedConfig } from '../src/config/gameConfig.ts';
import type { QuestionAnswer, QuestionEntry } from '../src/engine/gameTypes.ts';

interface QuestionPickStats {
  totalPicks: number;
  answerPicks: Map<string, number>;
}

const pickStatsByQuestion = new Map<string, QuestionPickStats>();
const DECAY_THRESHOLD = 400;
const DECAY_FACTOR = 0.6;

function getOrCreateStats(questionId: string): QuestionPickStats {
  let stats = pickStatsByQuestion.get(questionId);
  if (!stats) {
    stats = {
      totalPicks: 0,
      answerPicks: new Map<string, number>(),
    };
    pickStatsByQuestion.set(questionId, stats);
  }
  return stats;
}

export function recordAnswerPick(questionId: string, answerId: string): void {
  const stats = getOrCreateStats(questionId);
  stats.totalPicks += 1;
  stats.answerPicks.set(answerId, (stats.answerPicks.get(answerId) ?? 0) + 1);

  // Decay old counts periodically so live meta trends stay responsive without unbounded growth.
  if (stats.totalPicks >= DECAY_THRESHOLD) {
    let newTotal = 0;
    for (const [id, count] of stats.answerPicks.entries()) {
      const decayed = Math.floor(count * DECAY_FACTOR);
      if (decayed > 0) {
        stats.answerPicks.set(id, decayed);
        newTotal += decayed;
      } else {
        stats.answerPicks.delete(id);
      }
    }
    stats.totalPicks = newTotal;
  }
}

export function evaluateEffectiveRarity(
  question: QuestionEntry,
  answer: QuestionAnswer,
  claimedCount: number,
  requiredAnswers: number,
  config: ResolvedConfig,
): number {
  const baseRarity = Math.min(3.0, Math.max(1.0, answer.rarity));
  if (!config.rarityDynamicEnabled) {
    return Number(baseRarity.toFixed(2));
  }

  let frequencyAdjustment = 0;
  const stats = pickStatsByQuestion.get(question.id);
  const answerCount = Math.max(8, question.answers.length);

  if (stats && stats.totalPicks > 0) {
    const sampleWeight = Math.min(1, stats.totalPicks / 16);
    const picksForAnswer = stats.answerPicks.get(answer.id) ?? 0;
    const smoothing = Math.max(6, answerCount * 0.4);
    const observedShare = (picksForAnswer + 0.5) / (stats.totalPicks + smoothing);
    const expectedShare = 1 / Math.max(8, answerCount * 0.65);
    const logRatio = Math.log2(expectedShare / observedShare);
    const normalizedDelta = Math.max(-1, Math.min(1, logRatio / 2.2));
    frequencyAdjustment = normalizedDelta * config.rarityDynamicFrequencyWeight * sampleWeight;
  }

  const scarcityProgress = Math.max(
    0,
    Math.min(1, claimedCount / Math.max(1, requiredAnswers)),
  );
  const scarcityBonus = scarcityProgress * config.rarityDynamicScarcityBonusMax;

  const effective = Math.min(3.0, Math.max(1.0, baseRarity + frequencyAdjustment + scarcityBonus));
  return Number(effective.toFixed(2));
}
