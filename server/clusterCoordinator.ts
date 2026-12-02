import cluster, { type Worker } from 'node:cluster';
import crypto from 'node:crypto';
import os from 'node:os';
import type { CosmeticLoadout } from '../src/config/cosmetics.ts';
import type { RedisStore, RoomDirectoryRecord, WorkerRegistryRecord } from './redis.ts';
import type { PublicRoomListing, RoomDirectorySnapshot } from './roomManager.ts';

export function resolveClusterWorkerCount(rawValue = process.env.CLUSTER_WORKERS): number {
  const normalized = (rawValue ?? '').trim().toLowerCase();
  if (!normalized || normalized === '0' || normalized === '1' || normalized === 'false') {
    return 1;
  }
  if (normalized === 'auto' || normalized === 'true') {
    return Math.min(4, Math.max(2, os.cpus().length));
  }
  const parsed = Number(normalized);
  if (!Number.isInteger(parsed) || parsed < 1) return 1;
  return Math.min(16, parsed);
}

export function verifyConstantTimeSecret(candidate: unknown, expected: string): boolean {
  if (typeof candidate !== 'string' || !candidate || !expected) return false;
  const a = Buffer.from(candidate, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

interface PrimaryWorkerSlot {
  workerIndex: number;
  workerId: string;
  worker: Worker;
  registry: WorkerRegistryRecord | null;
}

interface PrimaryRoomEntry extends RoomDirectoryRecord {
  workerIndex: number;
}

type PrimaryRpcAction =
  | { action: 'list_workers' }
  | { action: 'list_public_rooms' }
  | { action: 'lookup_room'; code: string }
  | { action: 'find_joinable_public_rooms' }
  | { action: 'pick_least_loaded_worker'; maxRoomsPerWorker: number }
  | { action: 'get_ranked_coordinator' };

export function runClusterPrimary(workerCount: number): void {
  const existingSessionSecret = process.env.SESSION_SECRET?.trim();
  const sharedSessionSecret =
    existingSessionSecret && existingSessionSecret.length >= 32
      ? existingSessionSecret
      : crypto.randomBytes(32).toString('hex');
  const sharedInternalSecret =
    process.env.INTERNAL_CLUSTER_SECRET?.trim() || crypto.randomBytes(32).toString('hex');

  const slotsByIndex = new Map<number, PrimaryWorkerSlot>();
  const rooms = new Map<string, PrimaryRoomEntry>();
  let rankedCoordinatorIndex = 0;
  let shuttingDown = false;

  const pickNextRankedCoordinator = (): void => {
    const liveIndices = Array.from(slotsByIndex.keys()).sort((a, b) => a - b);
    rankedCoordinatorIndex = liveIndices[0] ?? 0;
  };

  const removeWorkerRooms = (workerId: string): void => {
    for (const [code, rec] of rooms.entries()) {
      if (rec.workerId === workerId) {
        rooms.delete(code);
      }
    }
  };

  const getLiveWorkers = (): WorkerRegistryRecord[] => {
    const now = Date.now();
    const out: WorkerRegistryRecord[] = [];
    for (const slot of slotsByIndex.values()) {
      if (slot.registry && now - slot.registry.updatedAt <= 25_000) {
        out.push(slot.registry);
      }
    }
    return out;
  };

  const handleRpc = (
    senderSlot: PrimaryWorkerSlot,
    req: PrimaryRpcAction,
  ): unknown => {
    switch (req.action) {
      case 'list_workers': {
        return getLiveWorkers();
      }
      case 'list_public_rooms': {
        const listings: PublicRoomListing[] = [];
        for (const rec of rooms.values()) {
          if (!rec.isPublic || rec.isRanked || rec.playerCount <= 0 || !rec.listingJson) continue;
          try {
            listings.push(JSON.parse(rec.listingJson) as PublicRoomListing);
          } catch {
            // ignore corrupt listing
          }
        }
        return listings;
      }
      case 'lookup_room': {
        return rooms.get(req.code) ?? null;
      }
      case 'find_joinable_public_rooms': {
        const joinable: RoomDirectoryRecord[] = [];
        for (const rec of rooms.values()) {
          if (
            rec.isPublic &&
            !rec.isRanked &&
            rec.canJoin &&
            rec.playerCount < rec.maxPlayers
          ) {
            joinable.push(rec);
          }
        }
        return joinable;
      }
      case 'pick_least_loaded_worker': {
        const live = getLiveWorkers();
        const available = live.filter((w) => w.roomCount < req.maxRoomsPerWorker);
        if (available.length === 0) {
          return { worker: null, allFull: live.length > 0 };
        }
        available.sort((a, b) => {
          if (a.roomCount !== b.roomCount) return a.roomCount - b.roomCount;
          if (a.wsCount !== b.wsCount) return a.wsCount - b.wsCount;
          return a.workerId.localeCompare(b.workerId);
        });
        return { worker: available[0], allFull: false };
      }
      case 'get_ranked_coordinator': {
        const preferred = slotsByIndex.get(rankedCoordinatorIndex)?.registry;
        if (preferred) return preferred;
        pickNextRankedCoordinator();
        return slotsByIndex.get(rankedCoordinatorIndex)?.registry ?? getLiveWorkers()[0] ?? null;
      }
      default:
        return null;
    }
  };

  const spawnWorker = (workerIndex: number): void => {
    const workerId = `w${workerIndex}`;
    const worker = cluster.fork({
      ...process.env,
      SESSION_SECRET: sharedSessionSecret,
      INTERNAL_CLUSTER_SECRET: sharedInternalSecret,
      CLUSTER_WORKER_INDEX: String(workerIndex),
      CLUSTER_WORKER_ID: workerId,
    });

    const slot: PrimaryWorkerSlot = {
      workerIndex,
      workerId,
      worker,
      registry: null,
    };
    slotsByIndex.set(workerIndex, slot);

    worker.on('message', (rawMsg: unknown) => {
      if (!rawMsg || typeof rawMsg !== 'object') return;
      const msg = rawMsg as Record<string, unknown>;
      const type = msg.type;
      if (typeof type !== 'string') return;

      if (type === 'ipc:worker_register' || type === 'ipc:worker_heartbeat') {
        const rec = msg.record as WorkerRegistryRecord | undefined;
        if (rec && rec.workerId === workerId) {
          let count = 0;
          for (const r of rooms.values()) {
            if (r.workerId === workerId) count += 1;
          }
          slot.registry = {
            ...rec,
            roomCount: count,
            updatedAt: Date.now(),
          };
        }
        return;
      }

      if (type === 'ipc:worker_unregister') {
        slot.registry = null;
        removeWorkerRooms(workerId);
        return;
      }

      if (type === 'ipc:room_upsert') {
        const record = msg.record as RoomDirectoryRecord | undefined;
        if (record && typeof record.code === 'string') {
          rooms.set(record.code, { ...record, workerIndex, updatedAt: Date.now() });
          if (slot.registry) {
            let count = 0;
            for (const r of rooms.values()) {
              if (r.workerId === workerId) count += 1;
            }
            slot.registry.roomCount = count;
            slot.registry.updatedAt = Date.now();
          }
        }
        return;
      }

      if (type === 'ipc:room_delete') {
        const code = msg.code;
        if (typeof code === 'string') {
          const existing = rooms.get(code);
          if (!existing || existing.workerId === workerId) {
            rooms.delete(code);
            if (slot.registry) {
              let count = 0;
              for (const r of rooms.values()) {
                if (r.workerId === workerId) count += 1;
              }
              slot.registry.roomCount = count;
              slot.registry.updatedAt = Date.now();
            }
          }
        }
        return;
      }

      if (type === 'ipc:cosmetics_broadcast') {
        for (const target of slotsByIndex.values()) {
          if (target.workerId === workerId || !target.worker.isConnected()) continue;
          target.worker.send({
            type: 'ipc:cosmetics_apply',
            playerId: msg.playerId,
            equippedTorsoId: msg.equippedTorsoId,
            equippedHeadId: msg.equippedHeadId,
          });
        }
        return;
      }

      if (type === 'ipc:rpc') {
        const reqId = typeof msg.reqId === 'string' ? msg.reqId : '';
        const payload = msg.payload as PrimaryRpcAction | undefined;
        const result = payload ? handleRpc(slot, payload) : null;
        if (reqId && worker.isConnected()) {
          worker.send({ type: 'ipc:rpc_reply', reqId, result });
        }
      }
    });

    worker.once('exit', (code, signal) => {
      removeWorkerRooms(workerId);
      const current = slotsByIndex.get(workerIndex);
      if (current?.worker === worker) {
        slotsByIndex.delete(workerIndex);
      }
      if (rankedCoordinatorIndex === workerIndex) {
        pickNextRankedCoordinator();
      }
      if (!shuttingDown) {
        console.warn(
          `Cluster worker ${workerId} exited (code=${code ?? 'null'}, signal=${signal ?? 'none'}), restarting...`,
        );
        setTimeout(() => {
          if (!shuttingDown) spawnWorker(workerIndex);
        }, 250);
      } else if (slotsByIndex.size === 0) {
        process.exit(0);
      }
    });
  };

  console.log(`Cluster primary (pid=${process.pid}) starting ${workerCount} workers`);
  for (let i = 0; i < workerCount; i++) {
    spawnWorker(i);
  }

  const initiateShutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Cluster primary received ${signal}, stopping ${slotsByIndex.size} workers`);
    for (const slot of slotsByIndex.values()) {
      if (slot.worker.isConnected()) {
        slot.worker.send({ type: 'ipc:shutdown' });
      } else {
        slot.worker.kill('SIGTERM');
      }
    }
    const force = setTimeout(() => {
      for (const slot of slotsByIndex.values()) {
        slot.worker.kill('SIGKILL');
      }
      process.exit(0);
    }, 5000);
    force.unref();
    if (slotsByIndex.size === 0) {
      process.exit(0);
    }
  };

  process.once('SIGTERM', () => initiateShutdown('SIGTERM'));
  process.once('SIGINT', () => initiateShutdown('SIGINT'));
}

export interface ClusterBridgeOptions {
  workerId: string;
  internalHost: string;
  internalPort: number;
  internalSecret: string;
  maxRoomsPerWorker: number;
  redisStore: RedisStore;
  getStats: () => { roomCount: number; wsCount: number };
  onRemoteCosmeticsApply?: (playerId: string, loadout: Record<keyof CosmeticLoadout, unknown>) => void;
  onPrimaryShutdownRequested?: () => void;
}

export class ClusterBridge {
  readonly workerId: string;
  readonly internalHost: string;
  readonly internalPort: number;
  readonly internalSecret: string;
  readonly maxRoomsPerWorker: number;
  readonly isClusterWorker: boolean;
  private redisStore: RedisStore;
  private getStats: () => { roomCount: number; wsCount: number };
  private onRemoteCosmeticsApply?: ClusterBridgeOptions['onRemoteCosmeticsApply'];
  private onPrimaryShutdownRequested?: () => void;
  private pendingRpc = new Map<string, { resolve: (val: unknown) => void; timer: NodeJS.Timeout }>();
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private ipcListener: ((raw: unknown) => void) | null = null;

  constructor(opts: ClusterBridgeOptions) {
    this.workerId = opts.workerId;
    this.internalHost = opts.internalHost;
    this.internalPort = opts.internalPort;
    this.internalSecret = opts.internalSecret;
    this.maxRoomsPerWorker = opts.maxRoomsPerWorker;
    this.isClusterWorker = cluster.isWorker && typeof process.send === 'function';
    this.redisStore = opts.redisStore;
    this.getStats = opts.getStats;
    this.onRemoteCosmeticsApply = opts.onRemoteCosmeticsApply;
    this.onPrimaryShutdownRequested = opts.onPrimaryShutdownRequested;

    if (this.isClusterWorker) {
      this.ipcListener = (raw: unknown) => {
        if (!raw || typeof raw !== 'object') return;
        const msg = raw as Record<string, unknown>;
        if (msg.type === 'ipc:rpc_reply' && typeof msg.reqId === 'string') {
          const pending = this.pendingRpc.get(msg.reqId);
          if (pending) {
            this.pendingRpc.delete(msg.reqId);
            clearTimeout(pending.timer);
            pending.resolve(msg.result);
          }
          return;
        }
        if (msg.type === 'ipc:cosmetics_apply' && typeof msg.playerId === 'string') {
          this.onRemoteCosmeticsApply?.(msg.playerId, {
            equippedTorsoId: msg.equippedTorsoId,
            equippedHeadId: msg.equippedHeadId,
          });
          return;
        }
        if (msg.type === 'ipc:shutdown') {
          this.onPrimaryShutdownRequested?.();
        }
      };
      process.on('message', this.ipcListener);
    }
  }

  get isMultiWorkerEnabled(): boolean {
    return this.isClusterWorker || this.redisStore.isConnected();
  }

  verifyInternalHeader(value: unknown): boolean {
    return verifyConstantTimeSecret(value, this.internalSecret);
  }

  internalHeaders(): Record<string, string> {
    return { 'x-internal-cluster-token': this.internalSecret };
  }

  private sendIpc(payload: Record<string, unknown>): void {
    if (this.isClusterWorker && process.send) {
      try {
        process.send(payload);
      } catch {
        // ignore closed IPC channel during shutdown
      }
    }
  }

  private async rpc<T>(payload: PrimaryRpcAction, timeoutMs = 1500): Promise<T | null> {
    if (!this.isClusterWorker || !process.send) return null;
    const reqId = crypto.randomUUID();
    return new Promise<T | null>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingRpc.delete(reqId);
        resolve(null);
      }, timeoutMs);
      timer.unref?.();
      this.pendingRpc.set(reqId, {
        resolve: (val) => resolve((val ?? null) as T | null),
        timer,
      });
      this.sendIpc({ type: 'ipc:rpc', reqId, payload });
    });
  }

  private buildWorkerRecord(): WorkerRegistryRecord {
    const stats = this.getStats();
    return {
      workerId: this.workerId,
      internalHost: this.internalHost,
      internalPort: this.internalPort,
      roomCount: stats.roomCount,
      wsCount: stats.wsCount,
      updatedAt: Date.now(),
    };
  }

  async register(): Promise<void> {
    const rec = this.buildWorkerRecord();
    this.sendIpc({ type: 'ipc:worker_register', record: rec });
    if (this.redisStore.isConnected()) {
      await this.redisStore.registerWorker(rec).catch(() => undefined);
    }
    this.heartbeatTimer = setInterval(() => {
      const next = this.buildWorkerRecord();
      this.sendIpc({ type: 'ipc:worker_heartbeat', record: next });
      if (this.redisStore.isConnected()) {
        void this.redisStore.registerWorker(next).catch(() => undefined);
      }
    }, 3000);
    this.heartbeatTimer.unref?.();
  }

  publishRoomUpsert(snapshot: RoomDirectorySnapshot): void {
    const rec: RoomDirectoryRecord = {
      code: snapshot.code,
      workerId: this.workerId,
      internalHost: this.internalHost,
      internalPort: this.internalPort,
      isPublic: snapshot.isPublic,
      isRanked: snapshot.isRanked,
      canJoin: snapshot.canJoin,
      playerCount: snapshot.playerCount,
      maxPlayers: snapshot.maxPlayers,
      listingJson: snapshot.listing ? JSON.stringify(snapshot.listing) : null,
      updatedAt: Date.now(),
    };
    this.sendIpc({ type: 'ipc:room_upsert', record: rec });
    if (this.redisStore.isConnected()) {
      void this.redisStore.upsertRoomDirectory(rec).catch(() => undefined);
    }
  }

  publishRoomDelete(code: string): void {
    this.sendIpc({ type: 'ipc:room_delete', code });
    if (this.redisStore.isConnected()) {
      void this.redisStore.removeRoomDirectory(code).catch(() => undefined);
    }
  }

  broadcastCosmeticUpdate(playerId: string, loadout: CosmeticLoadout): void {
    this.sendIpc({
      type: 'ipc:cosmetics_broadcast',
      playerId,
      equippedTorsoId: loadout.equippedTorsoId,
      equippedHeadId: loadout.equippedHeadId,
    });
  }

  async listPublicRoomsMerged(localRooms: PublicRoomListing[], isLocalRoom: (code: string) => boolean): Promise<PublicRoomListing[]> {
    if (!this.isClusterWorker && !this.redisStore.isConnected()) {
      return localRooms;
    }
    if (this.isClusterWorker) {
      const fromPrimary = await this.rpc<PublicRoomListing[]>({ action: 'list_public_rooms' });
      if (Array.isArray(fromPrimary)) {
        const merged = new Map<string, PublicRoomListing>();
        for (const item of fromPrimary) if (!isLocalRoom(item.code)) merged.set(item.code, item);
        for (const item of localRooms) merged.set(item.code, item);
        return Array.from(merged.values());
      }
    }
    if (this.redisStore.isConnected()) {
      const entries = await this.redisStore.listRoomDirectoryEntries();
      const merged = new Map<string, PublicRoomListing>();
      for (const rec of entries) {
        if (isLocalRoom(rec.code) || !rec.isPublic || rec.isRanked || rec.playerCount <= 0 || !rec.listingJson) continue;
        try {
          const parsed = JSON.parse(rec.listingJson) as PublicRoomListing;
          merged.set(parsed.code, parsed);
        } catch {
          // ignore
        }
      }
      for (const item of localRooms) merged.set(item.code, item);
      return Array.from(merged.values());
    }
    return localRooms;
  }

  async lookupRoomOwner(code: string): Promise<RoomDirectoryRecord | null> {
    if (this.isClusterWorker) {
      const fromPrimary = await this.rpc<RoomDirectoryRecord | null>({
        action: 'lookup_room',
        code,
      });
      if (fromPrimary) return fromPrimary;
    }
    if (this.redisStore.isConnected()) {
      return await this.redisStore.getRoomDirectoryEntry(code);
    }
    return null;
  }

  async findJoinablePublicRooms(): Promise<RoomDirectoryRecord[]> {
    if (this.isClusterWorker) {
      const fromPrimary = await this.rpc<RoomDirectoryRecord[]>({
        action: 'find_joinable_public_rooms',
      });
      if (Array.isArray(fromPrimary)) return fromPrimary;
    }
    if (this.redisStore.isConnected()) {
      const all = await this.redisStore.listRoomDirectoryEntries();
      return all.filter(
        (rec) =>
          rec.isPublic &&
          !rec.isRanked &&
          rec.canJoin &&
          rec.playerCount < rec.maxPlayers,
      );
    }
    return [];
  }

  async pickLeastLoadedWorker(): Promise<{ worker: WorkerRegistryRecord | null; allFull: boolean }> {
    if (this.isClusterWorker) {
      const res = await this.rpc<{ worker: WorkerRegistryRecord | null; allFull: boolean }>({
        action: 'pick_least_loaded_worker',
        maxRoomsPerWorker: this.maxRoomsPerWorker,
      });
      if (res) return res;
    }
    if (this.redisStore.isConnected()) {
      const workers = await this.redisStore.listWorkers();
      const available = workers.filter((w) => w.roomCount < this.maxRoomsPerWorker);
      if (available.length === 0) {
        return { worker: null, allFull: workers.length > 0 };
      }
      available.sort((a, b) => a.roomCount - b.roomCount || a.wsCount - b.wsCount);
      return { worker: available[0], allFull: false };
    }
    const selfStats = this.getStats();
    if (selfStats.roomCount >= this.maxRoomsPerWorker) {
      return { worker: null, allFull: true };
    }
    return { worker: this.buildWorkerRecord(), allFull: false };
  }

  async getRankedCoordinatorTarget(): Promise<WorkerRegistryRecord | null> {
    if (this.isClusterWorker) {
      return await this.rpc<WorkerRegistryRecord | null>({ action: 'get_ranked_coordinator' });
    }
    if (this.redisStore.isConnected()) {
      const workers = await this.redisStore.listWorkers();
      workers.sort((a, b) => a.workerId.localeCompare(b.workerId));
      return workers[0] ?? null;
    }
    return null;
  }

  async listWorkers(): Promise<WorkerRegistryRecord[]> {
    if (this.isClusterWorker) {
      const res = await this.rpc<WorkerRegistryRecord[]>({ action: 'list_workers' });
      if (Array.isArray(res)) return res;
    }
    if (this.redisStore.isConnected()) {
      return await this.redisStore.listWorkers();
    }
    return [this.buildWorkerRecord()];
  }

  async fetchAvatarFromPeers(
    hash: string,
  ): Promise<{ mimeType: string; bytes: Buffer } | null> {
    const workers = await this.listWorkers();
    const peers = workers.filter((w) => w.workerId !== this.workerId && w.internalPort > 0);
    if (peers.length === 0) return null;

    const attempts = peers.map(async (peer) => {
      const controller = new AbortController();
      const t = setTimeout(() => controller.abort(), 1500);
      try {
        const res = await fetch(
          `http://${peer.internalHost}:${peer.internalPort}/internal/avatars/${encodeURIComponent(hash)}`,
          {
            headers: this.internalHeaders(),
            signal: controller.signal,
          },
        );
        if (!res.ok) throw new Error('miss');
        const mimeType = res.headers.get('content-type') || 'image/png';
        const arrayBuf = await res.arrayBuffer();
        const bytes = Buffer.from(arrayBuf);
        if (bytes.length === 0) throw new Error('empty');
        return { mimeType, bytes };
      } finally {
        clearTimeout(t);
      }
    });

    try {
      return await Promise.any(attempts);
    } catch {
      return null;
    }
  }

  async close(): Promise<void> {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const pending of this.pendingRpc.values()) {
      clearTimeout(pending.timer);
      pending.resolve(null);
    }
    this.pendingRpc.clear();
    if (this.ipcListener) {
      process.off('message', this.ipcListener);
      this.ipcListener = null;
    }
    this.sendIpc({ type: 'ipc:worker_unregister' });
    if (this.redisStore.isConnected()) {
      await this.redisStore.unregisterWorker(this.workerId).catch(() => undefined);
    }
  }
}
