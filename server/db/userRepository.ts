import { and, eq, exists, sql } from 'drizzle-orm';
import {
  DEFAULT_LOADOUT,
  getCosmeticById,
  LOADOUT_KEY_BY_SLOT,
  resolveOwnedLoadout,
  type CosmeticLoadout,
  type InventoryItem,
  type InventorySnapshot,
} from '../../src/config/cosmetics.ts';
import { BASELINE_ELO, clampElo } from '../../src/engine/elo.ts';
import { describeAchievementProgress, getAchievementRule, mergeProgress, type AchievementUpdate, type SavedAchievement } from '../achievements.ts';
import { sanitizeAvatarDataUrl } from '../lib/avatar.ts';
import { cleanDisplayName } from '../lib/textSafety.ts';
import { closeDb, getDb, isPostgresConfigured, pingPostgres, type AppDatabase } from './client.ts';
import { rankedMatches, rankedMatchParticipants, userAchievementProgress, userInventory, users } from './schema.ts';

export interface UserProfileRecord extends CosmeticLoadout {
  id: string;
  discordId: string;
  username: string;
  accentColor: string;
  avatarDataUrl: string | null;
  elo: number;
  peakElo: number;
  rankedGames: number;
  rankedWins: number;
}

export interface RankedMatchOutcomeParticipant {
  playerId: string;
  eloBefore: number;
  eloAfter: number;
  delta: number;
  won: boolean;
  disconnectedEarly: boolean;
  correctAnswers: number;
  bestStreak: number;
}

export interface RecordRankedMatchParams {
  matchId: string;
  roomCode: string;
  winnerId: string | null;
  floorReached: number;
  endedReason: string;
  participants: RankedMatchOutcomeParticipant[];
}

export type EquipItemResult =
  | { ok: true; inventory: InventorySnapshot }
  | { ok: false; status: number; error: string };

export interface UserRepository {
  isPersistentDb(): boolean;
  ping(): Promise<boolean>;
  getProfile(uid: string): Promise<UserProfileRecord | null>;
  upsertDiscordUser(input: {
    discordId: string;
    username: string;
    avatarDataUrl?: string | null;
  }): Promise<UserProfileRecord>;
  updateCustomization(
    uid: string,
    patch: { username?: unknown; accentColor?: unknown; avatarDataUrl?: unknown },
  ): Promise<UserProfileRecord | null>;
  getInventory(uid: string): Promise<InventorySnapshot | null>;
  recordAchievementProgress(updates: readonly AchievementUpdate[]): Promise<void>;
  equipItem(uid: string, itemId: unknown): Promise<EquipItemResult>;
  getAuthoritativeStats(uid: string): Promise<{ elo: number; rankedGames: number } & CosmeticLoadout>;
  recordRankedMatchResults(
    params: RecordRankedMatchParams,
  ): Promise<Record<string, UserProfileRecord>>;
  close(): Promise<void>;
}

function sanitizeAccentColor(raw: unknown): string {
  return typeof raw === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw) ? raw : '#ff5fa8';
}

function normalizeName(raw: unknown): string {
  return cleanDisplayName(raw, 24) ?? 'Người leo';
}

function toProfileRecord(row: typeof users.$inferSelect, items: readonly InventoryItem[]): UserProfileRecord {
  const elo = clampElo(row.elo);
  const peakElo = Math.max(elo, clampElo(row.peakElo));
  const rankedGames = Math.max(0, row.rankedGames);
  const rankedWins = Math.max(0, Math.min(rankedGames, row.rankedWins));
  return {
    id: row.id,
    discordId: row.discordId,
    username: normalizeName(row.username),
    accentColor: sanitizeAccentColor(row.accentColor),
    avatarDataUrl: row.avatarDataUrl ? sanitizeAvatarDataUrl(row.avatarDataUrl) || null : null,
    ...resolveOwnedLoadout(row, items),
    elo,
    peakElo,
    rankedGames,
    rankedWins,
  };
}

function toInventoryItems(rows: readonly { itemId: string | null }[]): InventoryItem[] {
  return rows.flatMap(({ itemId }) => {
    const item = getCosmeticById(itemId);
    return item ? [{ id: item.id }] : [];
  });
}

async function readOwnedItems(db: Pick<AppDatabase, 'select'>, uid: string): Promise<InventoryItem[]> {
  return toInventoryItems(await db.select({ itemId: userInventory.itemId })
    .from(userInventory).where(eq(userInventory.userId, uid)));
}

function userWithInventorySelection(db: AppDatabase) {
  const ownedIds = db.select({ id: userInventory.itemId }).from(userInventory).where(eq(userInventory.userId, users.id));
  return { row: users, ownedIds: sql<string[]>`ARRAY${ownedIds}` };
}

function inventoryFromIds(ownedIds: readonly string[]): InventoryItem[] {
  return toInventoryItems(ownedIds.map((itemId) => ({ itemId })));
}

function extractAuthoritativeStats(profile: UserProfileRecord | null) {
  return profile ? {
    elo: profile.elo,
    rankedGames: profile.rankedGames,
    equippedTorsoId: profile.equippedTorsoId,
    equippedHeadId: profile.equippedHeadId,
  } : { elo: BASELINE_ELO, rankedGames: 0, ...DEFAULT_LOADOUT };
}

export class PostgresUserRepository implements UserRepository {
  isPersistentDb(): boolean {
    return true;
  }

  async ping(): Promise<boolean> {
    return pingPostgres();
  }

  async getProfile(uid: string): Promise<UserProfileRecord | null> {
    const db = await getDb();
    if (!db) return null;
    const [existing] = await db.select(userWithInventorySelection(db)).from(users).where(eq(users.id, uid));
    return existing ? toProfileRecord(existing.row, inventoryFromIds(existing.ownedIds)) : null;
  }

  async upsertDiscordUser(input: {
    discordId: string;
    username: string;
    avatarDataUrl?: string | null;
  }): Promise<UserProfileRecord> {
    const db = await getDb();
    if (!db) {
      throw new Error('PostgreSQL database is not initialized.');
    }
    const uid = `discord:${input.discordId}`;
    const safeName = normalizeName(input.username);
    const safeAvatar = input.avatarDataUrl !== undefined ? sanitizeAvatarDataUrl(input.avatarDataUrl) || null : null;
    const [created] = await db.insert(users).values({
      id: uid, discordId: input.discordId, username: safeName, avatarDataUrl: safeAvatar,
    }).onConflictDoNothing({ target: users.id }).returning();
    const profile = created ? toProfileRecord(created, []) : await this.getProfile(uid);
    if (!profile) throw new Error('Discord user no longer exists.');
    return profile;
  }

  async updateCustomization(
    uid: string,
    patch: { username?: unknown; accentColor?: unknown; avatarDataUrl?: unknown },
  ): Promise<UserProfileRecord | null> {
    const db = await getDb();
    if (!db) return null;
    const existing = await db.select().from(users).where(eq(users.id, uid)).limit(1);
    if (!existing[0]) return null;

    const nextUsername =
      patch.username !== undefined ? normalizeName(patch.username) : existing[0].username;
    const nextAccent =
      patch.accentColor !== undefined
        ? sanitizeAccentColor(patch.accentColor)
        : existing[0].accentColor;
    const nextAvatar =
      patch.avatarDataUrl !== undefined
        ? patch.avatarDataUrl === null || patch.avatarDataUrl === ''
          ? null
          : sanitizeAvatarDataUrl(patch.avatarDataUrl) || existing[0].avatarDataUrl
        : existing[0].avatarDataUrl;

    const updated = await db
      .update(users)
      .set({
        username: nextUsername,
        accentColor: nextAccent,
        avatarDataUrl: nextAvatar,
        updatedAt: new Date(),
      })
      .where(eq(users.id, uid))
      .returning();

    return updated[0] ? toProfileRecord(updated[0], await readOwnedItems(db, uid)) : null;
  }

  async getInventory(uid: string): Promise<InventorySnapshot | null> {
    const db = await getDb();
    if (!db) return null;
    const [existing] = await db.select({
      ...userWithInventorySelection(db),
      achievements: sql<SavedAchievement[]>`(
        SELECT COALESCE(jsonb_agg(jsonb_build_object(
          'achievementId', ${userAchievementProgress.achievementId}, 'progress', ${userAchievementProgress.progress},
          'unlocked', ${userAchievementProgress.unlocked}
        )), '[]'::jsonb)
        FROM ${userAchievementProgress} WHERE ${userAchievementProgress.userId} = ${users.id}
      )`,
    }).from(users).where(eq(users.id, uid));
    if (!existing) return null;
    const items = inventoryFromIds(existing.ownedIds);
    return { items, ...resolveOwnedLoadout(existing.row, items), achievements: describeAchievementProgress(existing.achievements) };
  }

  async recordAchievementProgress(updates: readonly AchievementUpdate[]): Promise<void> {
    const batch = updates.flatMap(({ userId, achievementId, value }) => {
      const rule = getAchievementRule(achievementId);
      if (!rule || !Number.isSafeInteger(value) || value <= 0) return [];
      return [{ user_id: userId, achievement_id: achievementId, value: Math.min(value, rule.goal),
        goal: rule.goal, use_max: rule.condition.kind === 'answer_streak', reward: rule.rewardItemId }];
    });
    if (batch.length === 0) return;
    const db = await getDb();
    if (!db) return;
    // One atomic statement: row locks serialize concurrent worker updates; only a newly unlocked row grants a reward.
    await db.execute(sql`
      WITH batch AS (
        SELECT * FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb)
          AS event(user_id text, achievement_id text, value integer, goal integer, use_max boolean, reward text)
      ), incoming AS (
        SELECT user_id, achievement_id, goal, use_max, reward,
          LEAST(goal, CASE WHEN use_max THEN MAX(value) ELSE SUM(value) END)::integer AS value
        FROM batch GROUP BY user_id, achievement_id, goal, use_max, reward
      ), progressed AS (
        INSERT INTO ${userAchievementProgress} AS saved (user_id, achievement_id, progress, unlocked)
        SELECT i.user_id, i.achievement_id, i.value, i.value >= i.goal
        FROM incoming i JOIN ${users} u ON u.id = i.user_id
        ORDER BY i.user_id, i.achievement_id
        ON CONFLICT (user_id, achievement_id) DO UPDATE SET (progress, unlocked) = (
          SELECT computed.progress, computed.progress >= i.goal
          FROM incoming i CROSS JOIN LATERAL (
            SELECT LEAST(i.goal, CASE WHEN i.use_max THEN GREATEST(saved.progress, i.value)
              ELSE saved.progress + i.value END) AS progress
          ) computed
          WHERE i.user_id = excluded.user_id AND i.achievement_id = excluded.achievement_id
        ) WHERE NOT saved.unlocked
        RETURNING user_id, achievement_id, unlocked
      )
      INSERT INTO ${userInventory} (user_id, item_id)
      SELECT p.user_id, i.reward FROM progressed p JOIN incoming i USING (user_id, achievement_id)
      WHERE p.unlocked ORDER BY p.user_id, i.reward
      ON CONFLICT DO NOTHING
    `);
  }

  async equipItem(uid: string, itemId: unknown): Promise<EquipItemResult> {
    const item = getCosmeticById(itemId);
    if (!item) return { ok: false, status: 400, error: 'Vật phẩm không hợp lệ.' };
    const db = await getDb();
    if (!db) return { ok: false, status: 503, error: 'Cơ sở dữ liệu chưa sẵn sàng.' };
    return db.transaction(async (tx) => {
      const owned = tx.select({ id: userInventory.itemId }).from(userInventory)
        .where(and(eq(userInventory.userId, uid), eq(userInventory.itemId, item.id)))
        .for('key share');
      const [row] = await tx.update(users)
        .set({ [LOADOUT_KEY_BY_SLOT[item.slot]]: item.id, updatedAt: new Date() })
        .where(and(eq(users.id, uid), exists(owned))).returning();
      if (!row) {
        const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.id, uid));
        return user
          ? { ok: false, status: 403, error: 'Bạn chưa sở hữu vật phẩm này.' }
          : { ok: false, status: 404, error: 'Không tìm thấy hồ sơ người chơi.' };
      }
      const items = await readOwnedItems(tx, uid);
      return { ok: true, inventory: { items, ...resolveOwnedLoadout(row, items) } };
    });
  }

  async getAuthoritativeStats(uid: string) {
    return extractAuthoritativeStats(await this.getProfile(uid));
  }

  async recordRankedMatchResults(
    params: RecordRankedMatchParams,
  ): Promise<Record<string, UserProfileRecord>> {
    const db = await getDb();
    if (!db) return {};
    if (params.participants.length === 0) return {};

    return db.transaction(async (tx) => {
      const insertedMatch = await tx
        .insert(rankedMatches)
        .values({
          id: params.matchId,
          roomCode: params.roomCode,
          winnerId: params.winnerId,
          floorReached: Math.max(1, Math.floor(params.floorReached)),
          endedReason: params.endedReason,
        })
        .onConflictDoNothing({ target: rankedMatches.id })
        .returning({ id: rankedMatches.id });

      // Idempotency guard: never apply ELO changes twice for the same matchId
      if (insertedMatch.length === 0) {
        return {};
      }

      const updatedRecords: Record<string, UserProfileRecord> = {};

      for (const p of params.participants) {
        const clampedAfter = clampElo(p.eloAfter);

        // Ensure user row exists even for synthetic/unseen IDs in integration checks
        const existingRows = await tx
          .select()
          .from(users)
          .where(eq(users.id, p.playerId))
          .limit(1);

        let updatedRow: typeof users.$inferSelect | undefined;
        if (existingRows[0]) {
          const [row] = await tx
            .update(users)
            .set({
              elo: clampedAfter,
              peakElo: sql`GREATEST(${users.peakElo}, ${clampedAfter})`,
              rankedGames: sql`${users.rankedGames} + 1`,
              rankedWins: p.won ? sql`${users.rankedWins} + 1` : users.rankedWins,
              updatedAt: new Date(),
            })
            .where(eq(users.id, p.playerId))
            .returning();
          updatedRow = row;
        } else {
          const discordId = p.playerId.startsWith('discord:')
            ? p.playerId.slice('discord:'.length)
            : p.playerId;
          const [row] = await tx
            .insert(users)
            .values({
              id: p.playerId,
              discordId,
              username: 'Người leo',
              accentColor: '#ff5fa8',
              avatarDataUrl: null,
              ...DEFAULT_LOADOUT,
              elo: clampedAfter,
              peakElo: Math.max(BASELINE_ELO, clampedAfter),
              rankedGames: 1,
              rankedWins: p.won ? 1 : 0,
            })
            .returning();
          updatedRow = row;
        }

        if (updatedRow) {
          updatedRecords[p.playerId] = toProfileRecord(updatedRow, await readOwnedItems(tx, p.playerId));
        }

        await tx
          .insert(rankedMatchParticipants)
          .values({
            matchId: params.matchId,
            playerId: p.playerId,
            eloBefore: clampElo(p.eloBefore),
            eloAfter: clampedAfter,
            delta: Math.round(p.delta),
            won: Boolean(p.won),
            disconnectedEarly: Boolean(p.disconnectedEarly),
            correctAnswers: Math.max(0, Math.floor(p.correctAnswers)),
            bestStreak: Math.max(0, Math.floor(p.bestStreak)),
          })
          .onConflictDoNothing();
      }

      return updatedRecords;
    });
  }

  async close(): Promise<void> {
    await closeDb();
  }
}

export class InMemoryUserRepository implements UserRepository {
  private profiles = new Map<string, UserProfileRecord>();
  private inventories = new Map<string, readonly InventoryItem[]>();
  private achievements = new Map<string, Map<string, SavedAchievement>>();
  private processedMatchIds = new Set<string>();

  isPersistentDb(): boolean {
    return false;
  }

  async ping(): Promise<boolean> {
    return true;
  }

  async getProfile(uid: string): Promise<UserProfileRecord | null> {
    const existing = this.profiles.get(uid);
    return existing ? { ...existing, ...resolveOwnedLoadout(existing, this.inventories.get(uid) ?? []) } : null;
  }

  async upsertDiscordUser(input: {
    discordId: string;
    username: string;
    avatarDataUrl?: string | null;
  }): Promise<UserProfileRecord> {
    const uid = `discord:${input.discordId}`;
    if (this.profiles.has(uid)) return (await this.getProfile(uid))!;
    const created: UserProfileRecord = {
      id: uid,
      discordId: input.discordId,
      username: normalizeName(input.username),
      accentColor: '#ff5fa8',
      avatarDataUrl:
        input.avatarDataUrl !== undefined ? sanitizeAvatarDataUrl(input.avatarDataUrl) || null : null,
      ...DEFAULT_LOADOUT,
      elo: BASELINE_ELO,
      peakElo: BASELINE_ELO,
      rankedGames: 0,
      rankedWins: 0,
    };
    this.profiles.set(uid, created);
    return { ...created };
  }

  async updateCustomization(
    uid: string,
    patch: { username?: unknown; accentColor?: unknown; avatarDataUrl?: unknown },
  ): Promise<UserProfileRecord | null> {
    const existing = this.profiles.get(uid);
    if (!existing) return null;
    const updated: UserProfileRecord = {
      ...existing,
      username: patch.username !== undefined ? normalizeName(patch.username) : existing.username,
      accentColor:
        patch.accentColor !== undefined
          ? sanitizeAccentColor(patch.accentColor)
          : existing.accentColor,
      avatarDataUrl:
        patch.avatarDataUrl !== undefined
          ? patch.avatarDataUrl === null || patch.avatarDataUrl === ''
            ? null
            : sanitizeAvatarDataUrl(patch.avatarDataUrl) || existing.avatarDataUrl
          : existing.avatarDataUrl,
    };
    this.profiles.set(uid, updated);
    return this.getProfile(uid);
  }

  async getInventory(uid: string): Promise<InventorySnapshot | null> {
    const existing = this.profiles.get(uid);
    if (!existing) return null;
    const items = (this.inventories.get(uid) ?? []).map(({ id }) => ({ id }));
    const progress = [...(this.achievements.get(uid)?.values() ?? [])];
    return { items, ...resolveOwnedLoadout(existing, items), achievements: describeAchievementProgress(progress) };
  }

  async recordAchievementProgress(updates: readonly AchievementUpdate[]): Promise<void> {
    for (const { userId, achievementId, value } of updates) {
      const rule = getAchievementRule(achievementId);
      if (!rule || !Number.isSafeInteger(value) || value <= 0 || !this.profiles.has(userId)) continue;
      let rows = this.achievements.get(userId);
      if (!rows) this.achievements.set(userId, rows = new Map());
      const previous = rows.get(achievementId);
      if (previous?.unlocked) continue;
      const progress = mergeProgress(previous?.progress ?? 0, value, rule);
      const unlocked = progress >= rule.goal;
      rows.set(achievementId, { achievementId, progress, unlocked });
      if (unlocked) {
        const items = this.inventories.get(userId) ?? [];
        if (!items.some(({ id }) => id === rule.rewardItemId)) {
          this.inventories.set(userId, [...items, { id: rule.rewardItemId }]);
        }
      }
    }
  }

  async equipItem(uid: string, itemId: unknown): Promise<EquipItemResult> {
    const item = getCosmeticById(itemId);
    if (!item) return { ok: false, status: 400, error: 'Vật phẩm không hợp lệ.' };
    const existing = this.profiles.get(uid);
    if (!existing) {
      return { ok: false, status: 404, error: 'Không tìm thấy hồ sơ người chơi.' };
    }
    const items = (this.inventories.get(uid) ?? []).map(({ id }) => ({ id }));
    if (!items.some(({ id }) => id === item.id)) {
      return { ok: false, status: 403, error: 'Bạn chưa sở hữu vật phẩm này.' };
    }
    const updated: UserProfileRecord = {
      ...existing,
      [LOADOUT_KEY_BY_SLOT[item.slot]]: item.id,
    };
    this.profiles.set(uid, updated);
    return {
      ok: true,
      inventory: { items, ...resolveOwnedLoadout(updated, items) },
    };
  }

  async getAuthoritativeStats(uid: string) {
    return extractAuthoritativeStats(await this.getProfile(uid));
  }

  async recordRankedMatchResults(
    params: RecordRankedMatchParams,
  ): Promise<Record<string, UserProfileRecord>> {
    if (this.processedMatchIds.has(params.matchId)) return {};
    this.processedMatchIds.add(params.matchId);

    const out: Record<string, UserProfileRecord> = {};
    for (const p of params.participants) {
      const clampedAfter = clampElo(p.eloAfter);
      const prev = this.profiles.get(p.playerId);
      const next: UserProfileRecord = prev
        ? {
            ...prev,
            elo: clampedAfter,
            peakElo: Math.max(prev.peakElo, clampedAfter),
            rankedGames: prev.rankedGames + 1,
            rankedWins: prev.rankedWins + (p.won ? 1 : 0),
          }
        : {
            id: p.playerId,
            discordId: p.playerId.startsWith('discord:')
              ? p.playerId.slice('discord:'.length)
              : p.playerId,
            username: 'Người leo',
            accentColor: '#ff5fa8',
            avatarDataUrl: null,
            ...DEFAULT_LOADOUT,
            elo: clampedAfter,
            peakElo: Math.max(BASELINE_ELO, clampedAfter),
            rankedGames: 1,
            rankedWins: p.won ? 1 : 0,
          };
      this.profiles.set(p.playerId, next);
      out[p.playerId] = { ...next, ...resolveOwnedLoadout(next, this.inventories.get(p.playerId) ?? []) };
    }
    return out;
  }

  async close(): Promise<void> {
    // nothing to close
  }
}

export function createUserRepository(): UserRepository {
  return isPostgresConfigured() ? new PostgresUserRepository() : new InMemoryUserRepository();
}
