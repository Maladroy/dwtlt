import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import WebSocket from 'ws';
import type { LobbyChatMessage, MatchState } from '../../src/engine/gameTypes.ts';
import type { RoomSession } from '../../src/data/multiplayerService.ts';

export interface SyncMessage {
  type: 'sync';
  room: Omit<RoomSession, 'isHost'>;
  matchId?: string;
  lobbyChat?: LobbyChatMessage[];
  matchState: MatchState;
  grabTargetingActorId: string | null;
  grabBeatdown: { actorId: string; targetId: string; remainingMs: number } | null;
  messages?: string[];
  sounds?: Array<{ kind: string; rarity?: number }>;
}

export interface TestServerHandle {
  port: number;
  baseUrl: string;
  wsUrl: string;
  stop: () => Promise<void>;
}

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        server.close(() => reject(new Error('Failed to resolve free port')));
        return;
      }
      const { port } = addr;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

export async function startIsolatedTestServer(options?: { preload?: string; env?: NodeJS.ProcessEnv }): Promise<TestServerHandle> {
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}/ws`;
  const hasBuiltDist = fs.existsSync(path.resolve(process.cwd(), 'dist/index.html'));

  const child: ChildProcess = spawn(
    process.execPath,
    ['--import', 'tsx', ...(options?.preload ? ['--import', options.preload] : []), 'server.ts'],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        ...options?.env,
        PORT: String(port),
        NODE_ENV: hasBuiltDist ? 'production' : 'development',
        DISABLE_HMR: 'true',
        SESSION_SECRET: 'test-session-secret-do-not-use-in-prod',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );

  let logs = '';
  child.stdout?.on('data', (chunk) => {
    logs += chunk.toString();
  });
  child.stderr?.on('data', (chunk) => {
    logs += chunk.toString();
  });

  const deadline = Date.now() + 20000;
  let ready = false;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Test server exited prematurely (${child.exitCode}):\n${logs}`);
    }
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) {
        ready = true;
        break;
      }
    } catch {
      // retry until bound
    }
    await new Promise((r) => setTimeout(r, 120));
  }

  if (!ready) {
    child.kill('SIGTERM');
    throw new Error(`Timed out waiting for isolated test server on ${baseUrl}:\n${logs}`);
  }

  return {
    port,
    baseUrl,
    wsUrl,
    stop: async () => {
      if (child.exitCode !== null) return;
      await new Promise<void>((resolve) => {
        const killTimer = setTimeout(() => {
          child.kill('SIGKILL');
          resolve();
        }, 3000);
        child.once('exit', () => {
          clearTimeout(killTimer);
          resolve();
        });
        child.kill('SIGTERM');
      });
    },
  };
}

export class TestWsClient {
  readonly ws: WebSocket;
  readonly messages: Array<Record<string, unknown>> = [];
  closeEvent: { code: number; reason: string } | null = null;
  private listeners: Array<() => void> = [];

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.on('message', (data) => {
      try {
        const parsed = JSON.parse(data.toString('utf8')) as Record<string, unknown>;
        this.messages.push(parsed);
        this.notify();
      } catch {
        // ignore invalid frames
      }
    });
    ws.on('close', (code, reasonBuf) => {
      this.closeEvent = { code, reason: reasonBuf.toString('utf8') };
      this.notify();
    });
  }

  private notify(): void {
    const current = this.listeners.splice(0, this.listeners.length);
    for (const fn of current) fn();
  }

  static async connectAndAuth(
    wsUrl: string,
    params: {
      token: string;
      roomCode: string;
      resumeMatchId?: string;
      profile: { name: string; avatarDataUrl?: string | null; elo?: number; rankedGames?: number };
    },
  ): Promise<TestWsClient> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    const client = new TestWsClient(ws);
    client.send({
      type: 'auth',
      token: params.token,
      roomCode: params.roomCode,
      resumeMatchId: params.resumeMatchId,
      profile: params.profile,
    });
    return client;
  }

  send(payload: Record<string, unknown>): void {
    this.ws.send(JSON.stringify(payload));
  }

  lastSync(): SyncMessage | undefined {
    for (let i = this.messages.length - 1; i >= 0; i--) {
      if (this.messages[i].type === 'sync') return this.messages[i] as unknown as SyncMessage;
    }
    return undefined;
  }

  async waitForMessage<T extends Record<string, unknown>>(
    predicate: (msg: Record<string, unknown>) => boolean,
    timeoutMs = 5000,
  ): Promise<T> {
    for (const m of this.messages) {
      if (predicate(m)) return m as T;
    }
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, Math.min(200, Math.max(10, deadline - Date.now())));
        this.listeners.push(() => {
          clearTimeout(t);
          resolve();
        });
      });
      for (const m of this.messages) {
        if (predicate(m)) return m as T;
      }
    }
    throw new Error(`Timed out after ${timeoutMs}ms waiting for WS message`);
  }

  async waitForSync(
    predicate: (sync: SyncMessage) => boolean,
    timeoutMs = 5000,
  ): Promise<SyncMessage> {
    const existing = this.messages.filter((m) => m.type === 'sync') as unknown as SyncMessage[];
    for (let i = existing.length - 1; i >= 0; i--) {
      if (predicate(existing[i])) return existing[i];
    }
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, Math.min(200, Math.max(10, deadline - Date.now())));
        this.listeners.push(() => {
          clearTimeout(t);
          resolve();
        });
      });
      const all = this.messages.filter((m) => m.type === 'sync') as unknown as SyncMessage[];
      for (let i = all.length - 1; i >= 0; i--) {
        if (predicate(all[i])) return all[i];
      }
    }
    throw new Error(
      `Timed out after ${timeoutMs}ms waiting for sync state. Last sync: ${JSON.stringify(this.lastSync()?.matchState?.phase ?? null)}`,
    );
  }

  async waitForClose(timeoutMs = 3000): Promise<{ code: number; reason: string }> {
    if (this.closeEvent) return this.closeEvent;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 100);
        this.listeners.push(() => {
          clearTimeout(t);
          resolve();
        });
      });
      if (this.closeEvent) return this.closeEvent;
    }
    throw new Error('Timed out waiting for WS close');
  }

  close(): void {
    try {
      this.ws.close(1000, 'test done');
    } catch {
      // ignore
    }
  }
}

export async function createGuest(baseUrl: string): Promise<{ playerId: string; token: string }> {
  const res = await fetch(`${baseUrl}/api/session/guest`, { method: 'POST' });
  if (!res.ok) throw new Error(`Guest session failed: ${res.status}`);
  return (await res.json()) as { playerId: string; token: string };
}
