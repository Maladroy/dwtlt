import type { CosmeticItemId } from '../src/config/cosmetics.ts';
import type { RarityTier } from '../src/config/gameConfig.ts';

type AchievementCondition =
  | { kind: 'login_count' }
  | { kind: 'login_streak' }
  | { kind: 'answer_streak' }
  | { kind: 'rarity_count'; tier: RarityTier }
  | { kind: 'answer_match'; questionId: string; answerId?: string };

export interface AchievementDefinition {
  id: string;
  goal: number;
  rewardItemId: CosmeticItemId;
  condition: AchievementCondition;
}

// Keep IDs stable: each one identifies a player's saved progress and one-time unlock.
export const ACHIEVEMENTS: readonly AchievementDefinition[] = [
  {
    id: 'login_3',
    goal: 3, rewardItemId: 'amber_cap', condition: { kind: 'login_streak' }
  },
  {
    id: 'login_10',
    goal: 10, rewardItemId: 'jade_coat', condition: { kind: 'login_count' }
  },
  {
    id: 'login_25',
    goal: 25, rewardItemId: 'bamboo_hat', condition: { kind: 'login_count' }
  },
  {
    id: 'login_50',
    goal: 50, rewardItemId: 'obsidian_coat', condition: { kind: 'login_count' }
  },
  {
    id: 'streak_4',
    goal: 4, rewardItemId: 'soap_romano', condition: { kind: 'answer_streak' }
  },
  {
    id: 'streak_7',
    goal: 7, rewardItemId: 'wind_fan', condition: { kind: 'answer_streak' }
  },
  {
    id: 'streak_15',
    goal: 15, rewardItemId: 'ink_brush', condition: { kind: 'answer_streak' }
  },
  {
    id: 'streak_20',
    goal: 20, rewardItemId: 'lotus_pin', condition: { kind: 'answer_streak' }
  },
  {
    id: 'tier6_1',
    goal: 1, rewardItemId: 'mosaic_tile', condition: { kind: 'rarity_count', tier: 6 }
  },
  {
    id: 'tier6_5',
    goal: 5, rewardItemId: 'shock_hammer', condition: { kind: 'rarity_count', tier: 6 }
  },
  {
    id: 'tier6_15',
    goal: 15, rewardItemId: 'mirror_charm', condition: { kind: 'rarity_count', tier: 6 }
  },
  {
    id: 'tier6_30',
    goal: 30, rewardItemId: 'dragon_horns', condition: { kind: 'rarity_count', tier: 6 }
  },
  {
    id: 'tier6_50',
    goal: 50, rewardItemId: 'fox_mask', condition: { kind: 'rarity_count', tier: 6 }
  },
  {
    id: 'operating_system_answer',
    goal: 1, rewardItemId: 'manga_sheet', condition: { kind: 'answer_match', questionId: 'operating_systems' }
  },
  {
    id: 'elemental_nerd',
    goal: 1, rewardItemId: 'black_marker', condition: { kind: 'answer_match', questionId: 'periodic_elements', answerId: 'el_39' }
  },
];

function isDailyLoginRule(rule: AchievementDefinition): boolean {
  return rule.condition.kind === 'login_count' || rule.condition.kind === 'login_streak';
}

export const DAILY_LOGIN_RULES: readonly AchievementDefinition[] = ACHIEVEMENTS.filter(isDailyLoginRule);
const answerRulesById = new Map(ACHIEVEMENTS.filter((rule) => !isDailyLoginRule(rule)).map((rule) => [rule.id, rule]));

// const byId = new Map(ACHIEVEMENTS.map((rule) => [rule.id, rule]));
// const loginRules = ACHIEVEMENTS.filter((rule) => rule.condition.kind === 'login_count');
const streakRules = ACHIEVEMENTS.filter((rule) => rule.condition.kind === 'answer_streak');
const byTier = new Map<RarityTier, AchievementDefinition[]>();
const byQuestion = new Map<string, AchievementDefinition[]>();

function indexRule<K>(index: Map<K, AchievementDefinition[]>, key: K, rule: AchievementDefinition): void {
  const rules = index.get(key);
  if (rules) rules.push(rule);
  else index.set(key, [rule]);
}

for (const rule of ACHIEVEMENTS) {
  if (rule.condition.kind === 'rarity_count') indexRule(byTier, rule.condition.tier, rule);
  if (rule.condition.kind === 'answer_match') indexRule(byQuestion, rule.condition.questionId, rule);
}

export interface AchievementUpdate {
  userId: string;
  achievementId: string;
  value: number;
}

export interface SavedAchievement {
  achievementId: string;
  progress: number;
  unlocked: boolean;
}

export function getAnswerAchievementRule(id: string): AchievementDefinition | undefined {
  return answerRulesById.get(id);
}

export function vietnamLoginDay(nowMs: number): number {
  // Vietnam uses UTC+07:00 year-round. An integer day also makes adjacency independent of month/year boundaries.
  return Math.floor((nowMs + 7 * 60 * 60 * 1000) / (24 * 60 * 60 * 1000));
}

export function answerAchievementUpdates(userId: string, answer: {
  questionId: string; answerId: string; tier: RarityTier; bestStreak: number; previousBestStreak: number;
}): AchievementUpdate[] {
  const updates: AchievementUpdate[] = [];
  if (answer.bestStreak > answer.previousBestStreak) {
    for (const { id } of streakRules) updates.push({ userId, achievementId: id, value: answer.bestStreak });
  }
  for (const { id } of byTier.get(answer.tier) ?? []) updates.push({ userId, achievementId: id, value: 1 });
  for (const { id, condition } of byQuestion.get(answer.questionId) ?? []) {
    if (condition.kind === 'answer_match' && (!condition.answerId || condition.answerId === answer.answerId)) {
      updates.push({ userId, achievementId: id, value: 1 });
    }
  }
  return updates;
}

export function mergeProgress(previous: number, value: number, rule: AchievementDefinition): number {
  // Login values are absolute snapshots; a streak may drop after a missed day.
  if (isDailyLoginRule(rule)) return Math.min(rule.goal, value);
  return Math.min(rule.goal, rule.condition.kind === 'answer_streak' ? Math.max(previous, value) : previous + value);
}

// A single event-triggered buffer per worker, not one timer or DB request per player/answer.
export class AchievementBuffer {
  private updates = new Map<string, Map<string, AchievementUpdate>>();
  private timer: NodeJS.Timeout | null = null;
  private writing: Promise<void> | null = null;
  private readonly persist: (updates: AchievementUpdate[]) => Promise<void>;
  private readonly delayMs: number;

  constructor(persist: (updates: AchievementUpdate[]) => Promise<void>, delayMs = 3000) {
    this.persist = persist;
    this.delayMs = delayMs;
  }

  add(updates: readonly AchievementUpdate[]): void {
    for (const update of updates) {
      const rule = getAnswerAchievementRule(update.achievementId);
      if (!rule || !Number.isSafeInteger(update.value) || update.value <= 0) continue;
      let playerUpdates = this.updates.get(update.userId);
      if (!playerUpdates) this.updates.set(update.userId, playerUpdates = new Map());
      const previous = playerUpdates.get(update.achievementId)?.value ?? 0;
      const value = mergeProgress(previous, update.value, rule);
      if (value !== previous) playerUpdates.set(update.achievementId, { ...update, value });
    }
    if (this.updates.size > 0 && !this.timer && !this.writing) this.schedule();
  }

  private schedule(): void {
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.write();
    }, this.delayMs);
    this.timer.unref?.();
  }

  private write(): Promise<void> {
    if (this.writing) return this.writing;
    const batch = [...this.updates.values()].flatMap((playerUpdates) => [...playerUpdates.values()]);
    this.updates.clear();
    this.writing = this.persist(batch).catch((err) => {
      // Don't replay additive progress after an ambiguous commit.
      console.error('Failed to persist achievement progress:', err);
    }).finally(() => {
      this.writing = null;
      if (this.updates.size > 0 && !this.timer) this.schedule();
    });
    return this.writing;
  }

  async flush(): Promise<void> {
    while (this.writing || this.updates.size > 0) {
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
      await this.write();
    }
  }
}