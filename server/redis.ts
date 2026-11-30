import { Redis } from 'ioredis';

export interface CachedEloStats {
  elo: number;
  rankedGames: number;
}

export interface PersistedRankedQueueEntry {
  playerId: string;
  name: string;
  elo: number;
  rankedGames: number;
  enqueuedAt: number;
  lastPolledAt: number;
  matchedRoomCode: string | null;
}

export interface OAuthExchangePayload {
  token: string;
  uid: string;
}

export interface WorkerRegistryRecord {
  workerId: string;
  internalHost: string;
  internalPort: number;
  roomCount: number;
  wsCount: number;
  updatedAt: number;
}

export interface RoomDirectoryRecord {
  code: string;
  workerId: string;
  internalHost: string;
  internalPort: number;
  isPublic: boolean;
  isRanked: boolean;
  canJoin: boolean;
  playerCount: number;
  maxPlayers: number;
  listingJson: string | null;
  updatedAt: number;
}

export interface RedisStore {
  isConnected(): boolean;
  ping(): Promise<boolean>;
  getCachedElo(uid: string): Promise<CachedEloStats | null>;
  setCachedElo(uid: string, stats: CachedEloStats): Promise<void>;
  invalidateCachedElo(uid: string): Promise<void>;
  getCachedAvatar(hash: string): Promise<string | null>;
  setCachedAvatar(hash: string, dataUrl: string): Promise<void>;
  syncRankedQueueEntry(entry: PersistedRankedQueueEntry): Promise<void>;
  removeRankedQueueEntry(playerId: string): Promise<void>;
  listRankedQueueEntries(): Promise<PersistedRankedQueueEntry[]>;
  storeOAuthExchangeCode(code: string, payload: OAuthExchangePayload, ttlSec?: number): Promise<void>;
  consumeOAuthExchangeCode(code: string): Promise<OAuthExchangePayload | null>;
  revokeSessionJti(jti: string, ttlSec: number): Promise<void>;
  isSessionRevoked(jti: string): Promise<boolean>;
  registerWorker(record: WorkerRegistryRecord): Promise<void>;
  unregisterWorker(workerId: string): Promise<void>;
  listWorkers(): Promise<WorkerRegistryRecord[]>;
  upsertRoomDirectory(record: RoomDirectoryRecord): Promise<void>;
  removeRoomDirectory(code: string): Promise<void>;
  getRoomDirectoryEntry(code: string): Promise<RoomDirectoryRecord | null>;
  listRoomDirectoryEntries(): Promise<RoomDirectoryRecord[]>;
  getRawRedisClient(): Redis | null;
  close(): Promise<void>;
}

function resolveRedisUrl(): string | null {
  const url = process.env.REDIS_URL?.trim();
  if (url) return url;
  const host = process.env.REDIS_HOST?.trim();
  if (!host) return null;
  const port = Number(process.env.REDIS_PORT) || 6379;
  const password = process.env.REDIS_PASSWORD?.trim();
  if (password) {
    return `redis://:${encodeURIComponent(password)}@${host}:${port}`;
  }
  return `redis://${host}:${port}`;
}

export function isRedisConfigured(): boolean {
  return resolveRedisUrl() !== null;
}

const ELO_CACHE_TTL_SEC = 600;
const AVATAR_CACHE_TTL_SEC = 3600;
const WORKER_STALE_MS = 20_000;
const ROOM_STALE_MS = 45_000;
const RANKED_QUEUE_HASH_KEY = 'bot:ranked:queue';
const WORKERS_HASH_KEY = 'bot:cluster:workers';
const ROOMS_HASH_KEY = 'bot:cluster:rooms';

class LiveRedisStore implements RedisStore {
  private client: Redis;
  private connectPromise: Promise<void> | null = null;
  private ready = false;

  constructor(url: string) {
    this.client = new Redis(url, {
      lazyConnect: true,
      maxRetriesPerRequest: 2,
      enableReadyCheck: true,
      retryStrategy: (times) => Math.min(times * 250, 3000),
    });
    this.client.on('ready', () => {
      this.ready = true;
    });
    this.client.on('close', () => {
      this.ready = false;
    });
    this.client.on('error', (err) => {
      console.warn('Redis error:', err.message);
    });
  }

  private async ensureConnected(): Promise<Redis | null> {
    if (this.ready) return this.client;
    if (!this.connectPromise) {
      this.connectPromise = this.client
        .connect()
        .then(() => {
          this.ready = true;
        })
        .catch(() => {
          this.ready = false;
          this.connectPromise = null;
        });
    }
    await this.connectPromise;
    return this.ready ? this.client : null;
  }

  isConnected(): boolean {
    return this.ready;
  }

  getRawRedisClient(): Redis | null {
    return this.client;
  }

  async ping(): Promise<boolean> {
    try {
      const c = await this.ensureConnected();
      if (!c) return false;
      const res = await c.ping();
      return res === 'PONG';
    } catch {
      return false;
    }
  }

  async getCachedElo(uid: string): Promise<CachedEloStats | null> {
    try {
      const c = await this.ensureConnected();
      if (!c) return null;
      const raw = await c.get(`bot:elo:${uid}`);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<CachedEloStats>;
      if (typeof parsed.elo !== 'number' || typeof parsed.rankedGames !== 'number') return null;
      return { elo: parsed.elo, rankedGames: parsed.rankedGames };
    } catch {
      return null;
    }
  }

  async setCachedElo(uid: string, stats: CachedEloStats): Promise<void> {
    try {
      const c = await this.ensureConnected();
      if (!c) return;
      await c.set(`bot:elo:${uid}`, JSON.stringify(stats), 'EX', ELO_CACHE_TTL_SEC);
    } catch {
      // non-fatal cache miss
    }
  }

  async invalidateCachedElo(uid: string): Promise<void> {
    try {
      const c = await this.ensureConnected();
      if (!c) return;
      await c.del(`bot:elo:${uid}`);
    } catch {
      // ignore
    }
  }

  async getCachedAvatar(hash: string): Promise<string | null> {
    try {
      const c = await this.ensureConnected();
      if (!c) return null;
      return await c.get(`bot:avatar:${hash}`);
    } catch {
      return null;
    }
  }

  async setCachedAvatar(hash: string, dataUrl: string): Promise<void> {
    try {
      const c = await this.ensureConnected();
      if (!c) return;
      await c.set(`bot:avatar:${hash}`, dataUrl, 'EX', AVATAR_CACHE_TTL_SEC);
    } catch {
      // non-fatal cache miss
    }
  }

  async syncRankedQueueEntry(entry: PersistedRankedQueueEntry): Promise<void> {
    try {
      const c = await this.ensureConnected();
      if (!c) return;
      await c.hset(RANKED_QUEUE_HASH_KEY, entry.playerId, JSON.stringify(entry));
    } catch {
      // ignore transient redis failure
    }
  }

  async removeRankedQueueEntry(playerId: string): Promise<void> {
    try {
      const c = await this.ensureConnected();
      if (!c) return;
      await c.hdel(RANKED_QUEUE_HASH_KEY, playerId);
    } catch {
      // ignore
    }
  }

  async listRankedQueueEntries(): Promise<PersistedRankedQueueEntry[]> {
    try {
      const c = await this.ensureConnected();
      if (!c) return [];
      const all = await c.hgetall(RANKED_QUEUE_HASH_KEY);
      const list: PersistedRankedQueueEntry[] = [];
      for (const raw of Object.values(all)) {
        try {
          list.push(JSON.parse(raw) as PersistedRankedQueueEntry);
        } catch {
          // ignore malformed entry
        }
      }
      return list;
    } catch {
      return [];
    }
  }

  async storeOAuthExchangeCode(
    code: string,
    payload: OAuthExchangePayload,
    ttlSec = 90,
  ): Promise<void> {
    const c = await this.ensureConnected();
    if (!c) {
      throw new Error('Redis unavailable for OAuth exchange code');
    }
    await c.set(`bot:oauth:${code}`, JSON.stringify(payload), 'EX', Math.max(10, ttlSec));
  }

  async consumeOAuthExchangeCode(code: string): Promise<OAuthExchangePayload | null> {
    const c = await this.ensureConnected();
    if (!c) return null;
    const key = `bot:oauth:${code}`;
    const raw = await c.getdel(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as OAuthExchangePayload;
    } catch {
      return null;
    }
  }

  async revokeSessionJti(jti: string, ttlSec: number): Promise<void> {
    try {
      const c = await this.ensureConnected();
      if (!c) return;
      await c.set(`bot:revoked:${jti}`, '1', 'EX', Math.max(60, Math.floor(ttlSec)));
    } catch {
      // ignore
    }
  }

  async isSessionRevoked(jti: string): Promise<boolean> {
    try {
      const c = await this.ensureConnected();
      if (!c) return false;
      const val = await c.get(`bot:revoked:${jti}`);
      return val === '1';
    } catch {
      return false;
    }
  }

  async registerWorker(record: WorkerRegistryRecord): Promise<void> {
    try {
      const c = await this.ensureConnected();
      if (!c) return;
      await c.hset(WORKERS_HASH_KEY, record.workerId, JSON.stringify(record));
    } catch {
      // ignore
    }
  }

  async unregisterWorker(workerId: string): Promise<void> {
    try {
      const c = await this.ensureConnected();
      if (!c) return;
      await c.hdel(WORKERS_HASH_KEY, workerId);
      const allRooms = await c.hgetall(ROOMS_HASH_KEY);
      const deadCodes: string[] = [];
      for (const [code, raw] of Object.entries(allRooms)) {
        try {
          const parsed = JSON.parse(raw) as RoomDirectoryRecord;
          if (parsed.workerId === workerId) deadCodes.push(code);
        } catch {
          deadCodes.push(code);
        }
      }
      if (deadCodes.length > 0) {
        await c.hdel(ROOMS_HASH_KEY, ...deadCodes);
      }
    } catch {
      // ignore
    }
  }

  async listWorkers(): Promise<WorkerRegistryRecord[]> {
    try {
      const c = await this.ensureConnected();
      if (!c) return [];
      const all = await c.hgetall(WORKERS_HASH_KEY);
      const now = Date.now();
      const live: WorkerRegistryRecord[] = [];
      const stale: string[] = [];
      for (const [id, raw] of Object.entries(all)) {
        try {
          const rec = JSON.parse(raw) as WorkerRegistryRecord;
          if (now - rec.updatedAt <= WORKER_STALE_MS) {
            live.push(rec);
          } else {
            stale.push(id);
          }
        } catch {
          stale.push(id);
        }
      }
      if (stale.length > 0) {
        void c.hdel(WORKERS_HASH_KEY, ...stale).catch(() => undefined);
      }
      return live;
    } catch {
      return [];
    }
  }

  async upsertRoomDirectory(record: RoomDirectoryRecord): Promise<void> {
    try {
      const c = await this.ensureConnected();
      if (!c) return;
      await c.hset(ROOMS_HASH_KEY, record.code, JSON.stringify(record));
    } catch {
      // ignore
    }
  }

  async removeRoomDirectory(code: string): Promise<void> {
    try {
      const c = await this.ensureConnected();
      if (!c) return;
      await c.hdel(ROOMS_HASH_KEY, code);
    } catch {
      // ignore
    }
  }

  async getRoomDirectoryEntry(code: string): Promise<RoomDirectoryRecord | null> {
    try {
      const c = await this.ensureConnected();
      if (!c) return null;
      const raw = await c.hget(ROOMS_HASH_KEY, code);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as RoomDirectoryRecord;
      if (Date.now() - parsed.updatedAt > ROOM_STALE_MS) {
        void c.hdel(ROOMS_HASH_KEY, code).catch(() => undefined);
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  async listRoomDirectoryEntries(): Promise<RoomDirectoryRecord[]> {
    try {
      const c = await this.ensureConnected();
      if (!c) return [];
      const all = await c.hgetall(ROOMS_HASH_KEY);
      const now = Date.now();
      const live: RoomDirectoryRecord[] = [];
      const stale: string[] = [];
      for (const [code, raw] of Object.entries(all)) {
        try {
          const rec = JSON.parse(raw) as RoomDirectoryRecord;
          if (now - rec.updatedAt <= ROOM_STALE_MS) {
            live.push(rec);
          } else {
            stale.push(code);
          }
        } catch {
          stale.push(code);
        }
      }
      if (stale.length > 0) {
        void c.hdel(ROOMS_HASH_KEY, ...stale).catch(() => undefined);
      }
      return live;
    } catch {
      return [];
    }
  }

  async close(): Promise<void> {
    await this.client.quit().catch(() => {
      this.client.disconnect();
    });
    this.ready = false;
  }
}

class MemoryRedisStore implements RedisStore {
  private eloCache = new Map<string, { stats: CachedEloStats; expiresAt: number }>();
  private avatarCache = new Map<string, { dataUrl: string; expiresAt: number }>();
  private queueMap = new Map<string, PersistedRankedQueueEntry>();
  private oauthCodes = new Map<string, { payload: OAuthExchangePayload; expiresAt: number }>();
  private revokedJtis = new Map<string, number>();
  private workers = new Map<string, WorkerRegistryRecord>();
  private roomsDir = new Map<string, RoomDirectoryRecord>();

  isConnected(): boolean {
    return false;
  }

  getRawRedisClient(): Redis | null {
    return null;
  }

  async ping(): Promise<boolean> {
    return true;
  }

  async getCachedElo(uid: string): Promise<CachedEloStats | null> {
    const entry = this.eloCache.get(uid);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.eloCache.delete(uid);
      return null;
    }
    return { ...entry.stats };
  }

  async setCachedElo(uid: string, stats: CachedEloStats): Promise<void> {
    this.eloCache.set(uid, {
      stats: { ...stats },
      expiresAt: Date.now() + ELO_CACHE_TTL_SEC * 1000,
    });
  }

  async invalidateCachedElo(uid: string): Promise<void> {
    this.eloCache.delete(uid);
  }

  async getCachedAvatar(hash: string): Promise<string | null> {
    const entry = this.avatarCache.get(hash);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.avatarCache.delete(hash);
      return null;
    }
    return entry.dataUrl;
  }

  async setCachedAvatar(hash: string, dataUrl: string): Promise<void> {
    this.avatarCache.set(hash, {
      dataUrl,
      expiresAt: Date.now() + AVATAR_CACHE_TTL_SEC * 1000,
    });
  }

  async syncRankedQueueEntry(entry: PersistedRankedQueueEntry): Promise<void> {
    this.queueMap.set(entry.playerId, { ...entry });
  }

  async removeRankedQueueEntry(playerId: string): Promise<void> {
    this.queueMap.delete(playerId);
  }

  async listRankedQueueEntries(): Promise<PersistedRankedQueueEntry[]> {
    return Array.from(this.queueMap.values()).map((e) => ({ ...e }));
  }

  async storeOAuthExchangeCode(
    code: string,
    payload: OAuthExchangePayload,
    ttlSec = 90,
  ): Promise<void> {
    this.oauthCodes.set(code, {
      payload: { ...payload },
      expiresAt: Date.now() + Math.max(10, ttlSec) * 1000,
    });
  }

  async consumeOAuthExchangeCode(code: string): Promise<OAuthExchangePayload | null> {
    const entry = this.oauthCodes.get(code);
    this.oauthCodes.delete(code);
    if (!entry || Date.now() > entry.expiresAt) return null;
    return entry.payload;
  }

  async revokeSessionJti(jti: string, ttlSec: number): Promise<void> {
    this.revokedJtis.set(jti, Date.now() + Math.max(60, ttlSec) * 1000);
  }

  async isSessionRevoked(jti: string): Promise<boolean> {
    const exp = this.revokedJtis.get(jti);
    if (!exp) return false;
    if (Date.now() > exp) {
      this.revokedJtis.delete(jti);
      return false;
    }
    return true;
  }

  async registerWorker(record: WorkerRegistryRecord): Promise<void> {
    this.workers.set(record.workerId, { ...record });
  }

  async unregisterWorker(workerId: string): Promise<void> {
    this.workers.delete(workerId);
    for (const [code, rec] of this.roomsDir.entries()) {
      if (rec.workerId === workerId) this.roomsDir.delete(code);
    }
  }

  async listWorkers(): Promise<WorkerRegistryRecord[]> {
    const now = Date.now();
    return Array.from(this.workers.values()).filter((w) => now - w.updatedAt <= WORKER_STALE_MS);
  }

  async upsertRoomDirectory(record: RoomDirectoryRecord): Promise<void> {
    this.roomsDir.set(record.code, { ...record });
  }

  async removeRoomDirectory(code: string): Promise<void> {
    this.roomsDir.delete(code);
  }

  async getRoomDirectoryEntry(code: string): Promise<RoomDirectoryRecord | null> {
    const rec = this.roomsDir.get(code);
    if (!rec) return null;
    if (Date.now() - rec.updatedAt > ROOM_STALE_MS) {
      this.roomsDir.delete(code);
      return null;
    }
    return rec;
  }

  async listRoomDirectoryEntries(): Promise<RoomDirectoryRecord[]> {
    const now = Date.now();
    return Array.from(this.roomsDir.values()).filter((r) => now - r.updatedAt <= ROOM_STALE_MS);
  }

  async close(): Promise<void> {
    this.eloCache.clear();
    this.avatarCache.clear();
    this.queueMap.clear();
    this.oauthCodes.clear();
    this.revokedJtis.clear();
    this.workers.clear();
    this.roomsDir.clear();
  }
}

export function createRedisStore(): RedisStore {
  const url = resolveRedisUrl();
  return url ? new LiveRedisStore(url) : new MemoryRedisStore();
}
