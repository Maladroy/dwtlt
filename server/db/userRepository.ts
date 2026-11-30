import { eq, sql } from 'drizzle-orm';
import {
  DEFAULT_GRAB_ITEM_ID,
  DEFAULT_INK_ITEM_ID,
  getCosmeticById,
  isValidCosmeticId,
  sanitizeCosmeticForSlot,
  STARTER_COSMETIC_IDS,
  type CosmeticItemId,
  type CosmeticSlot,
  type GrabItemId,
  type InkItemId,
} from '../../src/config/cosmetics.ts';
import { BASELINE_ELO, clampElo } from '../../src/engine/elo.ts';
import { sanitizeAvatarDataUrl } from '../lib/avatar.ts';
import { cleanDisplayName } from '../lib/textSafety.ts';
import { closeDb, getDb, isPostgresConfigured, pingPostgres } from './client.ts';
import { rankedMatches, rankedMatchParticipants, userInventory, users } from './schema.ts';

export interface UserProfileRecord {
  id: string;
  discordId: string;
  username: string;
  accentColor: string;
  avatarDataUrl: string | null;
  equippedInkId: InkItemId;
  equippedGrabId: GrabItemId;
  elo: number;
  peakElo: number;
  rankedGames: number;
  rankedWins: number;
}

export interface UserInventoryRecord {
  items: CosmeticItemId[];
  equippedInkId: InkItemId;
  equippedGrabId: GrabItemId;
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
  | { ok: true; inventory: UserInventoryRecord; profile: UserProfileRecord }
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
  getInventory(uid: string): Promise<UserInventoryRecord | null>;
  equipItem(uid: string, slot: unknown, itemId: unknown): Promise<EquipItemResult>;
  getAuthoritativeStats(
    uid: string,
  ): Promise<{ elo: number; rankedGames: number; equippedInkId: InkItemId; equippedGrabId: GrabItemId }>;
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

function toProfileRecord(row: typeof users.$inferSelect): UserProfileRecord {
  const elo = clampElo(row.elo);
  const peakElo = Math.max(elo, clampElo(row.peakElo));
  const rankedGames = Math.max(0, row.rankedGames);
  const rankedWins = Math.max(0, Math.min(rankedGames, row.rankedWins));
  const equippedInkId = sanitizeCosmeticForSlot(row.equippedInkId, 'ink') as InkItemId;
  const equippedGrabId = sanitizeCosmeticForSlot(row.equippedGrabId, 'grab') as GrabItemId;
  return {
    id: row.id,
    discordId: row.discordId,
    username: normalizeName(row.username),
    accentColor: sanitizeAccentColor(row.accentColor),
    avatarDataUrl: row.avatarDataUrl ? sanitizeAvatarDataUrl(row.avatarDataUrl) || null : null,
    equippedInkId,
    equippedGrabId,
    elo,
    peakElo,
    rankedGames,
    rankedWins,
  };
}

function validateEquipRequest(
  slot: unknown,
  itemId: unknown,
): { ok: true; slot: CosmeticSlot; itemId: CosmeticItemId } | { ok: false; status: number; error: string } {
  if (slot !== 'ink' && slot !== 'grab') {
    return { ok: false, status: 400, error: 'Loại vật phẩm trang bị không hợp lệ.' };
  }
  if (!isValidCosmeticId(itemId)) {
    return { ok: false, status: 400, error: 'Vật phẩm không tồn tại trong kho đồ.' };
  }
  const item = getCosmeticById(itemId);
  if (!item || item.slot !== slot) {
    return { ok: false, status: 400, error: 'Vật phẩm không khớp với ô trang bị.' };
  }
  return { ok: true, slot, itemId: item.id };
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
    const rows = await db.select().from(users).where(eq(users.id, uid)).limit(1);
    return rows[0] ? toProfileRecord(rows[0]) : null;
  }

  private async ensureStarterInventory(uid: string): Promise<void> {
    const db = await getDb();
    if (!db || STARTER_COSMETIC_IDS.length === 0) return;
    await db
      .insert(userInventory)
      .values(STARTER_COSMETIC_IDS.map((itemId) => ({ userId: uid, itemId })))
      .onConflictDoNothing();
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
    const safeAvatar =
      input.avatarDataUrl !== undefined ? sanitizeAvatarDataUrl(input.avatarDataUrl) || null : null;

    const existing = await db.select().from(users).where(eq(users.id, uid)).limit(1);
    if (existing[0]) {
      await this.ensureStarterInventory(uid);
      return toProfileRecord(existing[0]);
    }

    const inserted = await db
      .insert(users)
      .values({
        id: uid,
        discordId: input.discordId,
        username: safeName,
        accentColor: '#ff5fa8',
        avatarDataUrl: safeAvatar,
        equippedInkId: DEFAULT_INK_ITEM_ID,
        equippedGrabId: DEFAULT_GRAB_ITEM_ID,
        elo: BASELINE_ELO,
        peakElo: BASELINE_ELO,
        rankedGames: 0,
        rankedWins: 0,
      })
      .onConflictDoNothing({ target: users.id })
      .returning();

    await this.ensureStarterInventory(uid);

    if (inserted[0]) {
      return toProfileRecord(inserted[0]);
    }
    const retry = await db.select().from(users).where(eq(users.id, uid)).limit(1);
    return toProfileRecord(retry[0]);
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

    return updated[0] ? toProfileRecord(updated[0]) : null;
  }

  async getInventory(uid: string): Promise<UserInventoryRecord | null> {
    const db = await getDb();
    if (!db) return null;
    const existing = await db.select().from(users).where(eq(users.id, uid)).limit(1);
    if (!existing[0]) return null;

    await this.ensureStarterInventory(uid);
    const rows = await db
      .select({ itemId: userInventory.itemId })
      .from(userInventory)
      .where(eq(userInventory.userId, uid));
    const items = rows.map((r) => r.itemId).filter(isValidCosmeticId);
    const profile = toProfileRecord(existing[0]);

    return {
      items,
      equippedInkId: profile.equippedInkId,
      equippedGrabId: profile.equippedGrabId,
    };
  }

  async equipItem(uid: string, slot: unknown, itemId: unknown): Promise<EquipItemResult> {
    const check = validateEquipRequest(slot, itemId);
    if ('error' in check) {
      return { ok: false, status: check.status, error: check.error };
    }

    const db = await getDb();
    if (!db) return { ok: false, status: 503, error: 'Cơ sở dữ liệu chưa sẵn sàng.' };

    const existing = await db.select().from(users).where(eq(users.id, uid)).limit(1);
    if (!existing[0]) {
      return { ok: false, status: 404, error: 'Không tìm thấy hồ sơ người chơi.' };
    }

    await this.ensureStarterInventory(uid);
    const invRows = await db
      .select({ itemId: userInventory.itemId })
      .from(userInventory)
      .where(eq(userInventory.userId, uid));
    const ownedItems = invRows.map((r) => r.itemId).filter(isValidCosmeticId);
    if (!ownedItems.includes(check.itemId)) {
      return { ok: false, status: 403, error: 'Bạn chưa sở hữu vật phẩm này.' };
    }

    const [updatedRow] = await db
      .update(users)
      .set(
        check.slot === 'ink'
          ? { equippedInkId: check.itemId, updatedAt: new Date() }
          : { equippedGrabId: check.itemId, updatedAt: new Date() },
      )
      .where(eq(users.id, uid))
      .returning();

    if (!updatedRow) {
      return { ok: false, status: 404, error: 'Không tìm thấy hồ sơ người chơi.' };
    }
    const profile = toProfileRecord(updatedRow);
    return {
      ok: true,
      profile,
      inventory: {
        items: ownedItems,
        equippedInkId: profile.equippedInkId,
        equippedGrabId: profile.equippedGrabId,
      },
    };
  }

  async getAuthoritativeStats(
    uid: string,
  ): Promise<{ elo: number; rankedGames: number; equippedInkId: InkItemId; equippedGrabId: GrabItemId }> {
    const profile = await this.getProfile(uid);
    if (!profile) {
      return {
        elo: BASELINE_ELO,
        rankedGames: 0,
        equippedInkId: DEFAULT_INK_ITEM_ID,
        equippedGrabId: DEFAULT_GRAB_ITEM_ID,
      };
    }
    return {
      elo: profile.elo,
      rankedGames: profile.rankedGames,
      equippedInkId: profile.equippedInkId,
      equippedGrabId: profile.equippedGrabId,
    };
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
              equippedInkId: DEFAULT_INK_ITEM_ID,
              equippedGrabId: DEFAULT_GRAB_ITEM_ID,
              elo: clampedAfter,
              peakElo: Math.max(BASELINE_ELO, clampedAfter),
              rankedGames: 1,
              rankedWins: p.won ? 1 : 0,
            })
            .returning();
          updatedRow = row;
        }

        if (updatedRow) {
          updatedRecords[p.playerId] = toProfileRecord(updatedRow);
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
  private inventories = new Map<string, Set<CosmeticItemId>>();
  private processedMatchIds = new Set<string>();

  isPersistentDb(): boolean {
    return false;
  }

  async ping(): Promise<boolean> {
    return true;
  }

  async getProfile(uid: string): Promise<UserProfileRecord | null> {
    const existing = this.profiles.get(uid);
    return existing ? { ...existing } : null;
  }

  private ensureStarterInventory(uid: string): Set<CosmeticItemId> {
    let owned = this.inventories.get(uid);
    if (!owned) {
      owned = new Set<CosmeticItemId>(STARTER_COSMETIC_IDS);
      this.inventories.set(uid, owned);
    }
    return owned;
  }

  async upsertDiscordUser(input: {
    discordId: string;
    username: string;
    avatarDataUrl?: string | null;
  }): Promise<UserProfileRecord> {
    const uid = `discord:${input.discordId}`;
    const existing = this.profiles.get(uid);
    if (existing) {
      this.ensureStarterInventory(uid);
      return { ...existing };
    }
    const created: UserProfileRecord = {
      id: uid,
      discordId: input.discordId,
      username: normalizeName(input.username),
      accentColor: '#ff5fa8',
      avatarDataUrl:
        input.avatarDataUrl !== undefined ? sanitizeAvatarDataUrl(input.avatarDataUrl) || null : null,
      equippedInkId: DEFAULT_INK_ITEM_ID,
      equippedGrabId: DEFAULT_GRAB_ITEM_ID,
      elo: BASELINE_ELO,
      peakElo: BASELINE_ELO,
      rankedGames: 0,
      rankedWins: 0,
    };
    this.profiles.set(uid, created);
    this.ensureStarterInventory(uid);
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
    return { ...updated };
  }

  async getInventory(uid: string): Promise<UserInventoryRecord | null> {
    const existing = this.profiles.get(uid);
    if (!existing) return null;
    const owned = this.ensureStarterInventory(uid);
    return {
      items: Array.from(owned),
      equippedInkId: existing.equippedInkId,
      equippedGrabId: existing.equippedGrabId,
    };
  }

  async equipItem(uid: string, slot: unknown, itemId: unknown): Promise<EquipItemResult> {
    const check = validateEquipRequest(slot, itemId);
    if ('error' in check) {
      return { ok: false, status: check.status, error: check.error };
    }
    const existing = this.profiles.get(uid);
    if (!existing) {
      return { ok: false, status: 404, error: 'Không tìm thấy hồ sơ người chơi.' };
    }
    const owned = this.ensureStarterInventory(uid);
    if (!owned.has(check.itemId)) {
      return { ok: false, status: 403, error: 'Bạn chưa sở hữu vật phẩm này.' };
    }
    const updated: UserProfileRecord = {
      ...existing,
      equippedInkId:
        check.slot === 'ink' ? (check.itemId as InkItemId) : existing.equippedInkId,
      equippedGrabId:
        check.slot === 'grab' ? (check.itemId as GrabItemId) : existing.equippedGrabId,
    };
    this.profiles.set(uid, updated);
    return {
      ok: true,
      profile: { ...updated },
      inventory: {
        items: Array.from(owned),
        equippedInkId: updated.equippedInkId,
        equippedGrabId: updated.equippedGrabId,
      },
    };
  }

  async getAuthoritativeStats(
    uid: string,
  ): Promise<{ elo: number; rankedGames: number; equippedInkId: InkItemId; equippedGrabId: GrabItemId }> {
    const existing = this.profiles.get(uid);
    if (!existing) {
      return {
        elo: BASELINE_ELO,
        rankedGames: 0,
        equippedInkId: DEFAULT_INK_ITEM_ID,
        equippedGrabId: DEFAULT_GRAB_ITEM_ID,
      };
    }
    return {
      elo: existing.elo,
      rankedGames: existing.rankedGames,
      equippedInkId: existing.equippedInkId,
      equippedGrabId: existing.equippedGrabId,
    };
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
            equippedInkId: DEFAULT_INK_ITEM_ID,
            equippedGrabId: DEFAULT_GRAB_ITEM_ID,
            elo: clampedAfter,
            peakElo: Math.max(BASELINE_ELO, clampedAfter),
            rankedGames: 1,
            rankedWins: p.won ? 1 : 0,
          };
      this.profiles.set(p.playerId, next);
      out[p.playerId] = { ...next };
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
