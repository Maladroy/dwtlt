import crypto from 'node:crypto';
import { sanitizeAvatarDataUrl } from './avatar.ts';
import type { RedisStore } from '../redis.ts';

export type AvatarMimeType = 'image/png' | 'image/jpeg' | 'image/webp';

export interface CachedAvatarEntry {
  hash: string;
  dataUrl: string;
  mimeType: AvatarMimeType;
  bytes: Buffer;
}

const HASH_RE = /^[a-f0-9]{16}$/;
const DATA_URL_PARTS_RE = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/;

export function isValidAvatarHash(hash: unknown): hash is string {
  return typeof hash === 'string' && HASH_RE.test(hash);
}

export function hashAvatarDataUrl(validDataUrl: string): string {
  return crypto.createHash('sha256').update(validDataUrl).digest('hex').slice(0, 16);
}

export function decodeAvatarEntry(dataUrl: string): CachedAvatarEntry | null {
  const safe = sanitizeAvatarDataUrl(dataUrl);
  if (!safe) return null;
  const match = DATA_URL_PARTS_RE.exec(safe);
  if (!match) return null;
  const mimeType = match[1] as AvatarMimeType;
  const bytes = Buffer.from(match[2], 'base64');
  if (bytes.length === 0) return null;
  return {
    hash: hashAvatarDataUrl(safe),
    dataUrl: safe,
    mimeType,
    bytes,
  };
}

export class AvatarStore {
  private entries = new Map<string, CachedAvatarEntry>();
  private readonly maxEntries: number;
  private redisStore: RedisStore | null;

  constructor(opts?: { maxEntries?: number; redisStore?: RedisStore | null }) {
    this.maxEntries = Math.max(128, opts?.maxEntries ?? 2000);
    this.redisStore = opts?.redisStore ?? null;
  }

  private setLocal(entry: CachedAvatarEntry): void {
    if (this.entries.has(entry.hash)) {
      this.entries.delete(entry.hash);
    } else if (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) {
        this.entries.delete(oldestKey);
      }
    }
    this.entries.set(entry.hash, entry);
  }

  register(rawDataUrl: unknown): { hash: string; dataUrl: string } | null {
    const safe = sanitizeAvatarDataUrl(rawDataUrl);
    if (!safe) return null;
    const hash = hashAvatarDataUrl(safe);
    if (this.entries.has(hash)) {
      const existing = this.entries.get(hash)!;
      // Refresh LRU order
      this.entries.delete(hash);
      this.entries.set(hash, existing);
      return { hash, dataUrl: existing.dataUrl };
    }
    const decoded = decodeAvatarEntry(safe);
    if (!decoded) return null;
    this.setLocal(decoded);
    if (this.redisStore) {
      void this.redisStore.setCachedAvatar(decoded.hash, decoded.dataUrl).catch(() => undefined);
    }
    return { hash: decoded.hash, dataUrl: decoded.dataUrl };
  }

  getDataUrlSync(hash: unknown): string | null {
    if (!isValidAvatarHash(hash)) return null;
    const entry = this.entries.get(hash);
    if (!entry) return null;
    this.entries.delete(hash);
    this.entries.set(hash, entry);
    return entry.dataUrl;
  }

  async getEntry(hash: unknown): Promise<CachedAvatarEntry | null> {
    if (!isValidAvatarHash(hash)) return null;
    const local = this.entries.get(hash);
    if (local) {
      this.entries.delete(hash);
      this.entries.set(hash, local);
      return local;
    }
    if (this.redisStore) {
      const remoteDataUrl = await this.redisStore.getCachedAvatar(hash).catch(() => null);
      if (remoteDataUrl) {
        const decoded = decodeAvatarEntry(remoteDataUrl);
        if (decoded && decoded.hash === hash) {
          this.setLocal(decoded);
          return decoded;
        }
      }
    }
    return null;
  }
}
