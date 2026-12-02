import type { AchievementProgress, CosmeticItemId } from '../src/config/cosmetics.ts';
import type { RarityTier } from '../src/config/gameConfig.ts';

type AchievementCondition =
  | { kind: 'login_count' }
  | { kind: 'answer_streak' }
  | { kind: 'rarity_count'; tier: RarityTier }
  | { kind: 'answer_match'; questionId: string; answerId?: string };

interface AchievementDefinition {
  id: string;
  name: string;
  description: string;
  goal: number;
  rewardItemId: CosmeticItemId;
  condition: AchievementCondition;
}

// Keep IDs stable: each one identifies a player's saved progress and one-time unlock.
export const ACHIEVEMENTS: readonly AchievementDefinition[] = [
  {
    id: 'login_3', name: 'Khách Quen', description: 'Đăng nhập Discord 3 lần.',
    goal: 3, rewardItemId: 'amber_cap', condition: { kind: 'login_count' }
  },
  {
    id: 'login_10', name: 'Trở Lại Đỉnh Tháp', description: 'Đăng nhập Discord 10 lần.',
    goal: 10, rewardItemId: 'jade_coat', condition: { kind: 'login_count' }
  },
  {
    id: 'streak_2', name: 'Vào Nhịp', description: 'Đạt chuỗi 2 câu trả lời đúng trong một ván.',
    goal: 2, rewardItemId: 'boxing_gloves', condition: { kind: 'answer_streak' }
  },
  {
    id: 'streak_4', name: 'Giữ Nhịp', description: 'Đạt chuỗi 4 câu trả lời đúng trong một ván.',
    goal: 4, rewardItemId: 'steam_kettle', condition: { kind: 'answer_streak' }
  },
  {
    id: 'streak_7', name: 'Không Thể Cản', description: 'Đạt chuỗi 7 câu trả lời đúng trong một ván.',
    goal: 7, rewardItemId: 'wind_fan', condition: { kind: 'answer_streak' }
  },
  {
    id: 'tier6_1', name: 'Đáp Án Hiếm', description: 'Trả lời đúng 1 đáp án bậc 6.',
    goal: 1, rewardItemId: 'mosaic_tile', condition: { kind: 'rarity_count', tier: 6 }
  },
  {
    id: 'tier6_5', name: 'Thợ Săn Đáp Án', description: 'Trả lời đúng 5 đáp án bậc 6.',
    goal: 5, rewardItemId: 'shock_hammer', condition: { kind: 'rarity_count', tier: 6 }
  },
  {
    id: 'tier6_15', name: 'Bậc Thầy Hiếm Có', description: 'Trả lời đúng 15 đáp án bậc 6.',
    goal: 15, rewardItemId: 'mirror_charm', condition: { kind: 'rarity_count', tier: 6 }
  },
  {
    id: 'programming_answer', name: 'Dòng Mã Đầu Tiên', description: 'Trả lời đúng câu hỏi về ngôn ngữ lập trình.',
    goal: 1, rewardItemId: 'neon_ink_bottle', condition: { kind: 'answer_match', questionId: 'programming_langs' }
  },
  {
    id: 'operating_system_answer', name: 'Khởi Động Hệ Thống', description: 'Trả lời đúng câu hỏi về hệ điều hành.',
    goal: 1, rewardItemId: 'manga_sheet', condition: { kind: 'answer_match', questionId: 'operating_systems' }
  },
  {
    id: 'tech_apple', name: 'Tung Tung Tung Sten', description: 'Trả lời Tungsten hoặc Vonfram trong câu hỏi về nguyên tố hoá học.',
    goal: 1, rewardItemId: 'black_marker', condition: { kind: 'answer_match', questionId: 'periodic_elements', answerId: 'el_39' }
  },
];

const byId = new Map(ACHIEVEMENTS.map((rule) => [rule.id, rule]));
const loginRules = ACHIEVEMENTS.filter((rule) => rule.condition.kind === 'login_count');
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

export function getAchievementRule(id: string): AchievementDefinition | undefined {
  return byId.get(id);
}

export function describeAchievementProgress(rows: readonly SavedAchievement[]): AchievementProgress[] {
  const saved = new Map(rows.map((row) => [row.achievementId, row]));
  return ACHIEVEMENTS.map(({ id, name, description, goal, rewardItemId }) => {
    const row = saved.get(id);
    return { id, name, description, goal, rewardItemId, progress: Math.min(goal, row?.progress ?? 0), unlocked: row?.unlocked ?? false };
  });
}

export function loginAchievementUpdates(userId: string): AchievementUpdate[] {
  return loginRules.map(({ id }) => ({ userId, achievementId: id, value: 1 }));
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
      const rule = getAchievementRule(update.achievementId);
      if (!rule) continue;
      let playerUpdates = this.updates.get(update.userId);
      if (!playerUpdates) this.updates.set(update.userId, playerUpdates = new Map());
      const previous = playerUpdates.get(update.achievementId)?.value ?? 0;
      playerUpdates.set(update.achievementId, { ...update, value: mergeProgress(previous, update.value, rule) });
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