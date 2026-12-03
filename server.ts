import cluster from 'node:cluster';
import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyReply, type FastifyInstance, type FastifyRequest } from 'fastify';
import WebSocket, { WebSocketServer } from 'ws';
import {
  ClusterBridge,
  resolveClusterWorkerCount,
  runClusterPrimary,
} from './server/clusterCoordinator.ts';
import { createUserRepository } from './server/db/userRepository.ts';
import { sanitizeAvatarDataUrl } from './server/lib/avatar.ts';
import { isValidAvatarHash } from './server/lib/avatarStore.ts';
import { cleanDisplayName } from './server/lib/textSafety.ts';
import { SERVER_QUESTION_PACKS } from './server/questionBank.ts';
import { createRedisStore } from './server/redis.ts';
import {
  isValidRoomCodeFormat,
  RoomManager,
  sanitizeRoomCode,
} from './server/roomManager.ts';
import cookie from '@fastify/cookie';
import 'dotenv/config';

// ---------------------------------------------------------------------------
// Configuration (see .env.example & docker-compose.yml)
// ---------------------------------------------------------------------------
const isProd = process.env.NODE_ENV === 'production';

function positiveInt(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

const SESSION_COOKIE = 'tol_session';
const GUEST_SESSION_COOKIE = 'tol_guest_session';
const GUEST_TOKEN_TTL_MS = 1000 * 60 * 60 * 24;

function setSessionCookie(request: FastifyRequest, reply: FastifyReply, token: string) {
  reply.setCookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: request.protocol === 'https', // respects X-Forwarded-Proto when TRUST_PROXY=true
    path: '/',
    maxAge: USER_TOKEN_TTL_MS / 1000,
  });
}

const TRUST_PROXY = process.env.TRUST_PROXY === 'true';
const MAX_WS_CONNECTIONS = positiveInt(process.env.MAX_WS_CONNECTIONS, 2000);
const WS_RATE_PER_SEC = positiveInt(process.env.WS_RATE_PER_SEC, 60);
const WS_BURST = positiveInt(process.env.WS_BURST, 120);
const MAX_ROOMS_PER_WORKER = positiveInt(process.env.MAX_ROOMS_PER_WORKER, 500);
const requestedBotRooms = Number(process.env.BOT_ROOM_LIMIT ?? 2);
const BOT_ROOM_LIMIT = Number.isInteger(requestedBotRooms) ? Math.max(0, Math.min(3, requestedBotRooms)) : 2;
const CLUSTER_WORKER_COUNT = resolveClusterWorkerCount();
const INTERNAL_CLUSTER_SECRET =
  process.env.INTERNAL_CLUSTER_SECRET?.trim() || crypto.randomBytes(32).toString('hex');

const DISCORD_CLIENT_ID = process.env.DISCORD_CLIENT_ID?.trim() || '';
const DISCORD_CLIENT_SECRET = process.env.DISCORD_CLIENT_SECRET?.trim() || '';

function originOf(value: string): string | null {
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

/** Extra browser origins allowed to open a WebSocket or receive OAuth popup messages. */
const ALLOWED_ORIGINS = new Set(
  [...(process.env.ALLOWED_ORIGINS ?? '').split(','), process.env.APP_URL ?? '']
    .map((v) => originOf(v.trim()))
    .filter((v): v is string => v !== null),
);

// SESSION_SECRET signs guest & Discord session tokens.
const envSecret = process.env.SESSION_SECRET?.trim();
if (isProd && envSecret && envSecret.length < 32) {
  throw new Error('SESSION_SECRET is set but shorter than 32 characters; refusing to start.');
}
if ((!envSecret || envSecret.length < 32) && isProd) {
  console.warn('WARNING: SESSION_SECRET is not set; sessions will not survive a restart.');
}
const SESSION_SECRET =
  envSecret && envSecret.length >= 32 ? envSecret : crypto.randomBytes(32).toString('hex');

const USER_TOKEN_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days

// ---------------------------------------------------------------------------
// Auth & OAuth state helpers
// ---------------------------------------------------------------------------
function signHmacToken(prefix: 'guest' | 'user' | 'oauth', payloadObj: Record<string, unknown>): string {
  const payload = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(`${prefix}.${payload}`)
    .digest('base64url');
  return `${prefix}.${payload}.${sig}`;
}

function verifyHmacToken<T>(prefix: 'guest' | 'user' | 'oauth', token: string): T | null {
  if (!token.startsWith(`${prefix}.`)) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [, payload, sig] = parts;
  const expected = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(`${prefix}.${payload}`)
    .digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as T;
  } catch {
    return null;
  }
}

function verifyGuestToken(token: string): string | null {
  if (!token.startsWith('guest.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [, payload, sig] = parts;
  // Keep guest.<payload>.<sig> compatible with existing HMAC format
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    const fallback = verifyHmacToken<{ pid?: string; exp?: number }>('guest', token);
    if (!fallback?.pid || typeof fallback.exp !== 'number' || fallback.exp < Date.now()) {
      return null;
    }
    return fallback.pid;
  }
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      pid?: string;
      exp?: number;
    };
    if (!parsed.pid || typeof parsed.exp !== 'number' || parsed.exp < Date.now()) {
      return null;
    }
    return parsed.pid;
  } catch {
    return null;
  }
}

function signGuestCompatToken(playerId: string): string {
  const payload = Buffer.from(
    JSON.stringify({ pid: playerId, exp: Date.now() + GUEST_TOKEN_TTL_MS }),
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return `guest.${payload}.${sig}`;
}

function signUserToken(uid: string): string {
  return signHmacToken('user', {
    uid,
    jti: crypto.randomUUID(),
    exp: Date.now() + USER_TOKEN_TTL_MS,
  });
}

interface VerifiedCaller {
  playerId: string;
  isAuthenticated: boolean;
  jti?: string;
  exp?: number;
}

function extractBearerToken(req: FastifyRequest): string | undefined {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return undefined;
  return authHeader.slice(7).trim();
}

function resolveRequestOrigin(request: FastifyRequest, requestedOrigin?: string): string {
  const host = request.headers.host;
  const protoHeader = TRUST_PROXY ? request.headers['x-forwarded-proto'] : undefined;
  const proto =
    typeof protoHeader === 'string' && protoHeader.split(',')[0].trim() === 'https'
      ? 'https'
      : request.protocol === 'https'
        ? 'https'
        : 'http';
  const serverOrigin = host ? `${proto}://${host}` : originOf(process.env.APP_URL ?? '') ?? 'http://127.0.0.1:3000';

  if (requestedOrigin) {
    const normalized = originOf(requestedOrigin);
    if (normalized) {
      if (ALLOWED_ORIGINS.has(normalized) || (host && new URL(normalized).host === host)) {
        return normalized;
      }
    }
  }

  const appOrigin = originOf(process.env.APP_URL ?? '');
  if (appOrigin && !host) return appOrigin;
  return serverOrigin;
}

function renderOAuthPopupHtml(
  payload: Record<string, unknown>,
  targetOrigin: string,
  nonce: string,
): string {
  const safePayloadJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const safeTargetJson = JSON.stringify(targetOrigin).replace(/</g, '\\u003c');
  const ok = payload.type === 'DISCORD_OAUTH_SUCCESS';
  const heading = ok ? 'Đăng nhập Discord thành công' : 'Đăng nhập Discord thất bại';
  const sub = ok
    ? 'Đang quay lại Tháp Lạng Sơn...'
    : 'Vui lòng đóng cửa sổ này và thử lại.';

  return `<!doctype html>
<html lang="vi">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${heading}</title>
    <style>
      body { font-family: system-ui, sans-serif; background: #1d1a4a; color: #fff; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; text-align: center; padding: 24px; }
      .card { background: #2b2768; border: 2px solid #8f8df7; border-radius: 16px; padding: 24px 28px; max-width: 360px; }
      h1 { font-size: 18px; margin: 0 0 8px; }
      p { font-size: 14px; color: #d8d5ff; margin: 0; }
    </style>
  </head>
  <body>
    <div class="card">
      <h1>${heading}</h1>
      <p>${sub}</p>
    </div>
    <script nonce="${nonce}">
      (function () {
        var payload = ${safePayloadJson};
        var targetOrigin = ${safeTargetJson};
        try {
          if (window.opener && !window.opener.closed) {
            window.opener.postMessage(payload, targetOrigin);
          }
        } catch (e) {}
        setTimeout(function () {
          try { window.close(); } catch (e) {}
        }, 120);
      })();
    </script>
  </body>
</html>`;
}

// ---------------------------------------------------------------------------
// Untrusted input sanitising
// ---------------------------------------------------------------------------
function sanitizeProfile(input: unknown): {
  name: string | undefined;
  avatarDataUrl: string;
  elo?: unknown;
  rankedGames?: unknown;
} {
  const p = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  return {
    name: cleanDisplayName(p.name, 24),
    avatarDataUrl: sanitizeAvatarDataUrl(p.avatarDataUrl),
    elo: p.elo,
    rankedGames: p.rankedGames,
  };
}

// ---------------------------------------------------------------------------
// WebSocket helpers
// ---------------------------------------------------------------------------
function isAllowedWsOrigin(request: IncomingMessage): boolean {
  const origin = request.headers.origin;
  if (!origin) return true;
  const normalized = originOf(origin);
  if (!normalized) return false;
  if (ALLOWED_ORIGINS.has(normalized)) return true;
  try {
    return new URL(normalized).host === request.headers.host;
  } catch {
    return false;
  }
}

function rejectUpgrade(socket: Duplex, status: string): void {
  socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
}

function createRateLimiter(ratePerSec: number, burst: number): () => boolean {
  let tokens = burst;
  let last = Date.now();
  return () => {
    const now = Date.now();
    tokens = Math.min(burst, tokens + ((now - last) / 1000) * ratePerSec);
    last = now;
    if (tokens < 1) return false;
    tokens -= 1;
    return true;
  };
}

function safeWsCloseCode(code?: number): number {
  if (
    typeof code === 'number' &&
    (code === 1000 || code === 1001 || (code >= 3000 && code <= 4999))
  ) {
    return code;
  }
  return 1000;
}

async function forwardInternalJson(
  target: { internalHost: string; internalPort: number },
  routePath: string,
  method: 'GET' | 'POST',
  headers: Record<string, string>,
  payload?: unknown,
): Promise<{ status: number; body: unknown }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(`http://${target.internalHost}:${target.internalPort}${routePath}`, {
      method,
      headers: {
        ...headers,
        ...(payload !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: payload !== undefined ? JSON.stringify(payload) : undefined,
      signal: controller.signal,
    });
    const text = await res.text();
    let body: unknown = {};
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      body = { error: 'Phản hồi nội bộ không hợp lệ.' };
    }
    return { status: res.status, body };
  } finally {
    clearTimeout(timeout);
  }
}

async function startServer() {
  const userRepository = createUserRepository();
  const redisStore = createRedisStore();
  let clusterBridge: ClusterBridge | null = null;
  const roomManager = new RoomManager({
    userRepository,
    redisStore,
    maxRooms: MAX_ROOMS_PER_WORKER,
    onRoomUpsert: (snapshot) => {
      clusterBridge?.publishRoomUpsert(snapshot);
    },
    onRoomDelete: (code) => {
      clusterBridge?.publishRoomDelete(code);
    },
  });

  const redisReady = await redisStore.ping().catch(() => false);
  const workerId = process.env.CLUSTER_WORKER_ID?.trim() || `w_${process.pid}`;

  const fastify = Fastify({
    logger: isProd ? { level: 'info', redact: ['req.headers.authorization'] } : false,
    bodyLimit: 256 * 1024,
    trustProxy: TRUST_PROXY,
    requestTimeout: 30_000,
  });

  await fastify.register(cookie);

  fastify.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    const text = typeof body === 'string' ? body.trim() : '';
    if (!text) {
      done(null, {});
      return;
    }
    try {
      done(null, JSON.parse(text));
    } catch {
      const parseErr = new Error('Dữ liệu JSON không hợp lệ.') as Error & { statusCode?: number };
      parseErr.statusCode = 400;
      done(parseErr, undefined);
    }
  });

  async function verifyCallerToken(token: string | undefined): Promise<VerifiedCaller | null> {
    if (!token || typeof token !== 'string') return null;

    const guestId = verifyGuestToken(token);
    if (guestId) {
      return { playerId: guestId, isAuthenticated: false };
    }

    const userClaims = verifyHmacToken<{ uid?: string; jti?: string; exp?: number }>('user', token);
    if (
      userClaims?.uid &&
      typeof userClaims.jti === 'string' &&
      typeof userClaims.exp === 'number' &&
      userClaims.exp > Date.now()
    ) {
      const revoked = await redisStore.isSessionRevoked(userClaims.jti);
      if (revoked) return null;
      return {
        playerId: userClaims.uid,
        isAuthenticated: true,
        jti: userClaims.jti,
        exp: userClaims.exp,
      };
    }

    return null;
  }

  async function recordDailyLogin(request: FastifyRequest, userId: string): Promise<void> {
    await userRepository.recordDailyLogin(userId).catch((err) => {
      request.log.error({ err }, 'Failed to persist daily login achievement progress');
    });
  }

  if (isProd) {
    await fastify.register(helmet, {
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
          imgSrc: ["'self'", 'data:', 'blob:', 'https://cdn.discordapp.com'],
          connectSrc: ["'self'"],
          frameSrc: ["'self'"],
          workerSrc: ["'self'", 'blob:'],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
          frameAncestors: ["'self'"],
          upgradeInsecureRequests: null,
        },
      },
      // Discord OAuth sign-in opens a popup; default "same-origin" breaks window.opener.
      crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
      crossOriginEmbedderPolicy: false,
      strictTransportSecurity: { maxAge: 15_552_000, includeSubDomains: false },
    });
  }

  await fastify.register(rateLimit, {
    global: false,
    skipOnError: true,
    ...(redisReady && redisStore.getRawRedisClient()
      ? { redis: redisStore.getRawRedisClient()! }
      : {}),
  });
  const limit = (max: number) => ({ config: { rateLimit: { max, timeWindow: '1 minute' } } });

  fastify.setErrorHandler((error, request, reply) => {
    const status = (error as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) {
      request.log.error({ err: error }, 'request failed');
      return reply.code(500).send({
        statusCode: 500,
        error: 'Internal Server Error',
        message: 'Lỗi máy chủ.',
      });
    }
    return reply.send(error);
  });

  fastify.get(
    '/api/health',
    {
      schema: {
        response: {
          200: {
            type: 'object',
            properties: { ok: { type: 'boolean' } },
            required: ['ok'],
          },
        },
      },
    },
    async () => ({ ok: true }),
  );

  fastify.get('/api/cluster/health', limit(60), async () => {
    const workers = clusterBridge ? await clusterBridge.listWorkers() : [];
    const totalRooms =
      workers.length > 0
        ? workers.reduce((sum, w) => sum + w.roomCount, 0)
        : roomManager.getRoomCount();
    const totalWs =
      workers.length > 0
        ? workers.reduce((sum, w) => sum + w.wsCount, 0)
        : wss.clients.size;
    return {
      ok: true,
      workerId,
      maxRoomsPerWorker: MAX_ROOMS_PER_WORKER,
      workerCount: workers.length > 0 ? workers.length : 1,
      totalRooms,
      totalWs,
      workers:
        workers.length > 0
          ? workers.map((w) => ({
            workerId: w.workerId,
            roomCount: w.roomCount,
            wsCount: w.wsCount,
          }))
          : [
            {
              workerId,
              roomCount: roomManager.getRoomCount(),
              wsCount: wss.clients.size,
            },
          ],
    };
  });

  fastify.get<{ Params: { hash: string } }>(
    '/api/avatars/:hash',
    limit(240),
    async (request, reply) => {
      const { hash } = request.params;
      if (!isValidAvatarHash(hash)) {
        return reply.code(400).send({ error: 'Mã ảnh đại diện không hợp lệ.' });
      }
      const local = await roomManager.avatarStore.getEntry(hash);
      let mimeType = local?.mimeType;
      let bytes = local?.bytes;

      if ((!bytes || !mimeType) && clusterBridge) {
        const remote = await clusterBridge.fetchAvatarFromPeers(hash);
        if (remote) {
          mimeType = remote.mimeType as typeof mimeType;
          bytes = remote.bytes;
          const reconstructed = `data:${remote.mimeType};base64,${remote.bytes.toString('base64')}`;
          roomManager.avatarStore.register(reconstructed);
        }
      }

      if (!bytes || !mimeType) {
        return reply.code(404).send({ error: 'Không tìm thấy ảnh đại diện.' });
      }

      return reply
        .code(200)
        .header('Content-Type', mimeType)
        .header('Cache-Control', 'public, max-age=86400, immutable')
        .header('X-Content-Type-Options', 'nosniff')
        .send(bytes);
    },
  );

  // -------------------------------------------------------------------------
  // Discord OAuth2 Authentication & Profile Endpoints
  // -------------------------------------------------------------------------
  fastify.get<{ Querystring: { redirectOrigin?: string } }>(
    '/api/auth/discord/url',
    limit(20),
    async (request, reply) => {
      if (!DISCORD_CLIENT_ID || !DISCORD_CLIENT_SECRET) {
        return reply.code(503).send({
          error:
            'Đăng nhập Discord chưa được cấu hình (thiếu DISCORD_CLIENT_ID / DISCORD_CLIENT_SECRET).',
        });
      }

      const origin = resolveRequestOrigin(request, request.query?.redirectOrigin);
      const redirectUri = `${origin}/auth/callback`;
      const state = signHmacToken('oauth', {
        nonce: crypto.randomBytes(16).toString('hex'),
        redirectUri,
        origin,
        exp: Date.now() + 10 * 60_000,
      });

      const params = new URLSearchParams({
        client_id: DISCORD_CLIENT_ID,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: 'identify',
        state,
        prompt: 'consent',
      });

      return { url: `https://discord.com/api/oauth2/authorize?${params.toString()}` };
    },
  );

  const handleDiscordCallback = async (
    request: FastifyRequest<{ Querystring: { code?: string; state?: string; error?: string } }>,
    reply: FastifyReply,
  ) => {
    const nonce = crypto.randomBytes(16).toString('base64');
    const query = request.query ?? {};
    const stateClaims =
      typeof query.state === 'string'
        ? verifyHmacToken<{ nonce?: string; redirectUri?: string; origin?: string; exp?: number }>(
          'oauth',
          query.state,
        )
        : null;

    const targetOrigin =
      stateClaims?.origin && originOf(stateClaims.origin)
        ? stateClaims.origin
        : resolveRequestOrigin(request);

    const sendPopupHtml = (payload: Record<string, unknown>, status = 200) => {
      return reply
        .code(status)
        .header(
          'Content-Security-Policy',
          `default-src 'self'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; base-uri 'self'; frame-ancestors 'self'`,
        )
        .header('Cross-Origin-Opener-Policy', 'unsafe-none')
        .type('text/html; charset=utf-8')
        .send(renderOAuthPopupHtml(payload, targetOrigin, nonce));
    };

    if (query.error) {
      return sendPopupHtml(
        { type: 'DISCORD_OAUTH_ERROR', error: 'Bạn đã hủy đăng nhập Discord.' },
        400,
      );
    }

    if (
      !stateClaims ||
      typeof stateClaims.exp !== 'number' ||
      stateClaims.exp < Date.now() ||
      !stateClaims.redirectUri ||
      typeof query.code !== 'string' ||
      !query.code.trim()
    ) {
      return sendPopupHtml(
        { type: 'DISCORD_OAUTH_ERROR', error: 'Phiên xác thực Discord không hợp lệ hoặc đã hết hạn.' },
        400,
      );
    }

    if (!DISCORD_CLIENT_ID || !DISCORD_CLIENT_SECRET) {
      return sendPopupHtml(
        { type: 'DISCORD_OAUTH_ERROR', error: 'Máy chủ chưa cấu hình Discord OAuth.' },
        503,
      );
    }

    try {
      const tokenRes = await fetch('https://discord.com/api/oauth2/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: DISCORD_CLIENT_ID,
          client_secret: DISCORD_CLIENT_SECRET,
          grant_type: 'authorization_code',
          code: query.code,
          redirect_uri: stateClaims.redirectUri,
        }).toString(),
      });

      if (!tokenRes.ok) {
        return sendPopupHtml(
          { type: 'DISCORD_OAUTH_ERROR', error: 'Không thể đổi mã xác thực với Discord.' },
          502,
        );
      }

      const tokenJson = (await tokenRes.json()) as { access_token?: string };
      if (!tokenJson.access_token) {
        return sendPopupHtml(
          { type: 'DISCORD_OAUTH_ERROR', error: 'Discord không trả về mã truy cập.' },
          502,
        );
      }

      const userRes = await fetch('https://discord.com/api/users/@me', {
        headers: { Authorization: `Bearer ${tokenJson.access_token}` },
      });
      if (!userRes.ok) {
        return sendPopupHtml(
          { type: 'DISCORD_OAUTH_ERROR', error: 'Không thể lấy thông tin tài khoản Discord.' },
          502,
        );
      }

      const discordUser = (await userRes.json()) as {
        id?: string;
        username?: string;
        global_name?: string | null;
      };
      if (!discordUser.id || !/^\d{15,24}$/.test(discordUser.id)) {
        return sendPopupHtml(
          { type: 'DISCORD_OAUTH_ERROR', error: 'Tài khoản Discord trả về không hợp lệ.' },
          502,
        );
      }

      const displayName =
        cleanDisplayName(discordUser.global_name || discordUser.username, 24) ?? 'Người leo';
      const profile = await userRepository.upsertDiscordUser({
        discordId: discordUser.id,
        username: displayName,
      });

      await redisStore.setCachedElo(profile.id, {
        elo: profile.elo,
        rankedGames: profile.rankedGames,
      });

      const sessionToken = signUserToken(profile.id);
      setSessionCookie(request, reply, sessionToken);
      const exchangeCode = crypto.randomBytes(24).toString('base64url');
      await redisStore.storeOAuthExchangeCode(
        exchangeCode,
        { token: sessionToken, uid: profile.id },
        90,
      );
      await recordDailyLogin(request, profile.id);

      return sendPopupHtml({ type: 'DISCORD_OAUTH_SUCCESS', exchangeCode }, 200).header('Cross-Origin-Opener-Policy', 'unsafe-none')
    } catch (err) {
      request.log.error({ err }, 'Discord OAuth callback failed');
      return sendPopupHtml(
        { type: 'DISCORD_OAUTH_ERROR', error: 'Lỗi kết nối khi xác thực Discord.' },
        500,
      );
    }
  };

  fastify.get('/auth/callback', limit(30), handleDiscordCallback);
  fastify.get('/auth/callback/', limit(30), handleDiscordCallback);

  fastify.post('/api/auth/discord/exchange', limit(20), async (request, reply) => {
    const body = (request.body && typeof request.body === 'object' ? request.body : {}) as {
      exchangeCode?: unknown;
    };
    const code = typeof body.exchangeCode === 'string' ? body.exchangeCode.trim() : '';
    if (!code || code.length > 128) {
      return reply.code(400).send({ error: 'Mã trao đổi phiên không hợp lệ.' });
    }
    const payload = await redisStore.consumeOAuthExchangeCode(code);
    if (!payload) {
      return reply.code(401).send({ error: 'Mã trao đổi phiên đã hết hạn hoặc đã được sử dụng.' });
    }
    const profile = await userRepository.getProfile(payload.uid);
    if (!profile) {
      return reply.code(404).send({ error: 'Không tìm thấy hồ sơ người chơi.' });
    }
    await redisStore.setCachedElo(profile.id, {
      elo: profile.elo,
      rankedGames: profile.rankedGames,
    });
    return { token: payload.token, profile };
  });

  fastify.post('/api/auth/session', limit(30), async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const token = request.cookies[SESSION_COOKIE];
    const caller = await verifyCallerToken(token);
    const profile =
      caller?.isAuthenticated ? await userRepository.getProfile(caller.playerId) : null;
    if (!token || !profile) {
      reply.clearCookie(SESSION_COOKIE, { path: '/' });
      return reply.code(401).send({ error: 'Chưa đăng nhập.' });
    }
    await recordDailyLogin(request, profile.id);
    return { token, profile };
  });

  fastify.get('/api/profile', limit(60), async (request, reply) => {
    const caller = await verifyCallerToken(extractBearerToken(request));
    if (!caller || !caller.isAuthenticated) {
      return reply.code(401).send({ error: 'Yêu cầu đăng nhập Discord.' });
    }
    const profile = await userRepository.getProfile(caller.playerId);
    if (!profile) {
      return reply.code(404).send({ error: 'Không tìm thấy hồ sơ người chơi.' });
    }
    return { profile };
  });

  fastify.patch('/api/profile', limit(30), async (request, reply) => {
    const caller = await verifyCallerToken(extractBearerToken(request));
    if (!caller || !caller.isAuthenticated) {
      return reply.code(401).send({ error: 'Yêu cầu đăng nhập Discord.' });
    }
    const body = (request.body && typeof request.body === 'object' ? request.body : {}) as {
      username?: unknown;
      accentColor?: unknown;
      avatarDataUrl?: unknown;
    };
    const updated = await userRepository.updateCustomization(caller.playerId, {
      username: body.username,
      accentColor: body.accentColor,
      avatarDataUrl: body.avatarDataUrl,
    });
    if (!updated) {
      return reply.code(404).send({ error: 'Không tìm thấy hồ sơ người chơi.' });
    }
    return { profile: updated };
  });

  fastify.get('/api/inventory', limit(60), async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const caller = await verifyCallerToken(extractBearerToken(request));
    if (!caller) {
      return reply.code(401).send({ error: 'Phiên đăng nhập không hợp lệ.' });
    }
    if (!caller.isAuthenticated) {
      return reply.code(403).send({
        error: 'Tài khoản khách không có kho đồ. Vui lòng đăng nhập Discord.',
      });
    }
    const inventory = await userRepository.getInventory(caller.playerId);
    if (!inventory) {
      return reply.code(404).send({ error: 'Không tìm thấy kho đồ người chơi.' });
    }
    return inventory;
  });

  fastify.post('/api/inventory/equip', limit(30), async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const caller = await verifyCallerToken(extractBearerToken(request));
    if (!caller) {
      return reply.code(401).send({ error: 'Phiên đăng nhập không hợp lệ.' });
    }
    if (!caller.isAuthenticated) {
      return reply.code(403).send({
        error: 'Tài khoản khách không thể trang bị vật phẩm. Vui lòng đăng nhập Discord.',
      });
    }
    const origin = request.headers.origin;
    if (origin && origin !== resolveRequestOrigin(request) && origin !== originOf(process.env.APP_URL ?? '')) {
      return reply.code(403).send({ error: 'Nguồn yêu cầu không hợp lệ.' });
    }
    const body = request.body as { itemId?: unknown; slot?: unknown } | null | undefined;
    if (!body || typeof body !== 'object' || !Object.hasOwn(body, 'itemId') ||
      (body.itemId === null ? !Object.hasOwn(body, 'slot') || Object.keys(body).length !== 2 : Object.keys(body).length !== 1)) {
      return reply.code(400).send({ error: 'Yêu cầu trang bị không hợp lệ.' });
    }
    const result = await userRepository.equipItem(caller.playerId, body.itemId, body.slot);
    if ('error' in result) {
      return reply.code(result.status).send({ error: result.error });
    }
    roomManager.updatePlayerCosmetics(caller.playerId, result.inventory);
    clusterBridge?.broadcastCosmeticUpdate(caller.playerId, result.inventory);
    return result.inventory;
  });

  fastify.post('/api/auth/logout', limit(20), async (request, reply) => {
    const caller = await verifyCallerToken(
      extractBearerToken(request) ?? request.cookies[SESSION_COOKIE],
    );
    if (caller?.isAuthenticated && caller.jti && caller.exp) {
      const remainingSec = Math.max(60, Math.ceil((caller.exp - Date.now()) / 1000));
      await redisStore.revokeSessionJti(caller.jti, remainingSec);
    }
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  // -------------------------------------------------------------------------
  // Guest session & Game rooms
  // -------------------------------------------------------------------------
  fastify.post(
    '/api/session/guest',
    {
      ...limit(20),
      schema: {
        response: {
          200: {
            type: 'object',
            properties: {
              playerId: { type: 'string' },
              token: { type: 'string' },
            },
            required: ['playerId', 'token'],
          },
        },
      },
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      const cookie = request.cookies[GUEST_SESSION_COOKIE];
      const existingId = cookie && verifyGuestToken(cookie);
      if (existingId) return { playerId: existingId, token: cookie };

      const playerId = `guest_${crypto.randomUUID().slice(0, 12)}`;
      const token = signGuestCompatToken(playerId);
      reply.setCookie(GUEST_SESSION_COOKIE, token, {
        httpOnly: true,
        sameSite: 'lax',
        secure: request.protocol === 'https',
        path: '/',
        maxAge: GUEST_TOKEN_TTL_MS / 1000,
      });
      return { playerId, token };
    },
  );

  fastify.get('/api/question-packs', limit(60), async (_request, reply) => {
    reply.header('Cache-Control', 'no-cache');
    return {
      packs: SERVER_QUESTION_PACKS.map(({ id, label, description }) => ({ id, label, description })),
    };
  });

  fastify.get('/api/rooms', limit(60), async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const localRooms = roomManager.listPublicRooms();
    const rooms = clusterBridge
      ? await clusterBridge.listPublicRoomsMerged(localRooms, (code) => roomManager.hasRoom(code))
      : localRooms;
    return { rooms };
  });

  fastify.post('/api/rooms', limit(10), async (request, reply) => {
    const caller = await verifyCallerToken(extractBearerToken(request));
    if (!caller) {
      return reply.code(401).send({ error: 'Phiên đăng nhập không hợp lệ.' });
    }
    const body = (request.body && typeof request.body === 'object' ? request.body : {}) as {
      name?: unknown;
      avatarDataUrl?: unknown;
      roomName?: unknown;
      isPublic?: unknown;
      isRanked?: unknown;
      elo?: unknown;
      rankedGames?: unknown;
    };
    if (body.isRanked === true && !caller.isAuthenticated) {
      return reply.code(403).send({
        error: 'Tài khoản khách không thể tạo phòng Đấu Xếp Hạng.',
      });
    }

    if (clusterBridge?.isMultiWorkerEnabled) {
      const { worker: target, allFull } = await clusterBridge.pickLeastLoadedWorker();
      if (allFull || !target) {
        return reply.code(503).send({
          error: 'Máy chủ đang đạt giới hạn số phòng tối đa. Vui lòng thử lại sau ít phút.',
        });
      }
      if (
        target.workerId !== clusterBridge.workerId &&
        (roomManager.isAtRoomCapacity() || target.roomCount < roomManager.getRoomCount())
      ) {
        const forwarded = await forwardInternalJson(
          target,
          '/internal/rooms/create',
          'POST',
          clusterBridge.internalHeaders(),
          {
            playerId: caller.playerId,
            isAuthenticated: caller.isAuthenticated,
            body,
          },
        );
        return reply.code(forwarded.status).send(forwarded.body);
      }
    }

    if (roomManager.isAtRoomCapacity()) {
      return reply.code(503).send({
        error: 'Máy chủ đang đạt giới hạn số phòng tối đa. Vui lòng thử lại sau ít phút.',
      });
    }

    await roomManager.preloadPlayerStats(caller.playerId, !caller.isAuthenticated);
    const room = roomManager.createRoom(
      caller.playerId,
      sanitizeProfile({
        name: body.name,
        avatarDataUrl: body.avatarDataUrl,
        elo: body.elo,
        rankedGames: body.rankedGames,
      }),
      {
        name: body.roomName,
        isPublic: typeof body.isPublic === 'boolean' ? body.isPublic : true,
        isRanked: body.isRanked === true,
        isGuest: !caller.isAuthenticated,
      },
    );
    return { room };
  });

  fastify.post<{ Params: { code: string } }>(
    '/api/rooms/:code/join',
    limit(30),
    async (request, reply) => {
      const caller = await verifyCallerToken(extractBearerToken(request));
      if (!caller) {
        return reply.code(401).send({ error: 'Phiên đăng nhập không hợp lệ.' });
      }
      const body = (request.body && typeof request.body === 'object' ? request.body : {}) as {
        spectate?: unknown;
        allowSpectate?: unknown;
      };
      const spectate = body.spectate === true;
      const allowSpectate =
        typeof body.allowSpectate === 'boolean' ? body.allowSpectate : undefined;

      const rawCode = request.params.code;
      if (
        !roomManager.hasRoom(rawCode) &&
        isValidRoomCodeFormat(rawCode) &&
        clusterBridge?.isMultiWorkerEnabled
      ) {
        const owner = await clusterBridge.lookupRoomOwner(sanitizeRoomCode(rawCode));
        if (owner && owner.workerId !== clusterBridge.workerId) {
          const forwarded = await forwardInternalJson(
            owner,
            `/internal/rooms/${encodeURIComponent(sanitizeRoomCode(rawCode))}/join`,
            'POST',
            clusterBridge.internalHeaders(),
            {
              playerId: caller.playerId,
              isAuthenticated: caller.isAuthenticated,
              spectate,
              allowSpectate,
            },
          );
          return reply.code(forwarded.status).send(forwarded.body);
        }
      }

      await roomManager.preloadPlayerStats(caller.playerId, !caller.isAuthenticated);
      const result = roomManager.validateJoinRoom(
        rawCode,
        caller.playerId,
        !caller.isAuthenticated,
        { spectate, allowSpectate },
      );
      if (!result.ok) {
        return reply.code(result.status).send({ error: result.error });
      }
      return { room: result.room, joinedAs: result.joinedAs };
    },
  );

  fastify.post('/api/matchmaking/random', limit(20), async (request, reply) => {
    const caller = await verifyCallerToken(extractBearerToken(request));
    if (!caller) {
      return reply.code(401).send({ error: 'Phiên đăng nhập không hợp lệ.' });
    }
    const body = (request.body && typeof request.body === 'object' ? request.body : {}) as {
      name?: unknown;
      avatarDataUrl?: unknown;
      elo?: unknown;
      rankedGames?: unknown;
    };

    if (clusterBridge?.isMultiWorkerEnabled) {
      const joinables = await clusterBridge.findJoinablePublicRooms();
      if (joinables.length > 0) {
        const picked = joinables[Math.floor(Math.random() * joinables.length)];
        if (picked.workerId !== clusterBridge.workerId) {
          const forwarded = await forwardInternalJson(
            picked,
            '/internal/matchmaking/random',
            'POST',
            clusterBridge.internalHeaders(),
            {
              playerId: caller.playerId,
              isAuthenticated: caller.isAuthenticated,
              preferredCode: picked.code,
              body,
            },
          );
          if (forwarded.status !== 503) {
            return reply.code(forwarded.status).send(forwarded.body);
          }
        } else {
          await roomManager.preloadPlayerStats(caller.playerId, !caller.isAuthenticated);
          const localPick = roomManager.joinOrCreateRandomPublicRoom(
            caller.playerId,
            sanitizeProfile({
              name: body.name,
              avatarDataUrl: body.avatarDataUrl,
              elo: body.elo,
              rankedGames: body.rankedGames,
            }),
            !caller.isAuthenticated,
            picked.code,
          );
          if (!localPick.ok) {
            return reply.code(localPick.status).send({ error: localPick.error });
          }
          return { room: localPick.room, joinedExisting: true };
        }
      }

      const mergedPublic = await clusterBridge.listPublicRoomsMerged(
        roomManager.listPublicRooms(),
        (code) => roomManager.hasRoom(code),
      );
      return reply.code(404).send({
        error:
          mergedPublic.length > 0
            ? 'Các phòng công khai hiện đều đã đầy hoặc đang thi đấu ở tầng cao. Hãy bấm Xem trận hoặc Tạo Phòng mới!'
            : 'Hiện chưa có phòng công khai nào đang mở. Hãy thử làm mới hoặc bấm Tạo Phòng!',
      });
    }

    await roomManager.preloadPlayerStats(caller.playerId, !caller.isAuthenticated);
    const result = roomManager.joinOrCreateRandomPublicRoom(
      caller.playerId,
      sanitizeProfile({
        name: body.name,
        avatarDataUrl: body.avatarDataUrl,
        elo: body.elo,
        rankedGames: body.rankedGames,
      }),
      !caller.isAuthenticated,
    );
    if (!result.ok) {
      return reply.code(result.status).send({ error: result.error });
    }
    return { room: result.room, joinedExisting: true };
  });

  fastify.post('/api/matchmaking/ranked/join', limit(20), async (request, reply) => {
    const caller = await verifyCallerToken(extractBearerToken(request));
    if (!caller) {
      return reply.code(401).send({ error: 'Phiên đăng nhập không hợp lệ.' });
    }
    if (!caller.isAuthenticated) {
      return reply.code(403).send({
        error: 'Tài khoản khách không thể vào Đấu Xếp Hạng. Vui lòng đăng nhập Discord.',
      });
    }
    const body = (request.body && typeof request.body === 'object' ? request.body : {}) as {
      name?: unknown;
      avatarDataUrl?: unknown;
      elo?: unknown;
      rankedGames?: unknown;
    };

    if (clusterBridge?.isMultiWorkerEnabled) {
      const coordinator = await clusterBridge.getRankedCoordinatorTarget();
      if (coordinator && coordinator.workerId !== clusterBridge.workerId) {
        const forwarded = await forwardInternalJson(
          coordinator,
          '/internal/matchmaking/ranked/join',
          'POST',
          clusterBridge.internalHeaders(),
          { playerId: caller.playerId, body },
        );
        return reply.code(forwarded.status).send(forwarded.body);
      }
    }

    await roomManager.preloadPlayerStats(caller.playerId, false);
    return roomManager.joinRankedQueue(
      caller.playerId,
      sanitizeProfile({
        name: body.name,
        avatarDataUrl: body.avatarDataUrl,
        elo: body.elo,
        rankedGames: body.rankedGames,
      }),
    );
  });

  fastify.get('/api/matchmaking/ranked/status', limit(120), async (request, reply) => {
    const caller = await verifyCallerToken(extractBearerToken(request));
    if (!caller) {
      return reply.code(401).send({ error: 'Phiên đăng nhập không hợp lệ.' });
    }
    if (!caller.isAuthenticated) {
      return reply.code(403).send({
        error: 'Tài khoản khách không thể vào Đấu Xếp Hạng.',
      });
    }

    if (clusterBridge?.isMultiWorkerEnabled) {
      const coordinator = await clusterBridge.getRankedCoordinatorTarget();
      if (coordinator && coordinator.workerId !== clusterBridge.workerId) {
        const forwarded = await forwardInternalJson(
          coordinator,
          `/internal/matchmaking/ranked/status?playerId=${encodeURIComponent(caller.playerId)}`,
          'GET',
          clusterBridge.internalHeaders(),
        );
        return reply.code(forwarded.status).send(forwarded.body);
      }
    }

    return roomManager.pollRankedQueue(caller.playerId);
  });

  fastify.post('/api/matchmaking/ranked/leave', limit(30), async (request, reply) => {
    const caller = await verifyCallerToken(extractBearerToken(request));
    if (!caller) {
      return reply.code(401).send({ error: 'Phiên đăng nhập không hợp lệ.' });
    }

    if (clusterBridge?.isMultiWorkerEnabled) {
      const coordinator = await clusterBridge.getRankedCoordinatorTarget();
      if (coordinator && coordinator.workerId !== clusterBridge.workerId) {
        const forwarded = await forwardInternalJson(
          coordinator,
          '/internal/matchmaking/ranked/leave',
          'POST',
          clusterBridge.internalHeaders(),
          { playerId: caller.playerId },
        );
        return reply.code(forwarded.status).send(forwarded.body);
      }
    }

    roomManager.leaveRankedQueue(caller.playerId);
    return { ok: true };
  });

  if (!isProd) {
    const { default: middie } = await import('@fastify/middie');
    const { createServer: createViteServer } = await import('vite');
    await fastify.register(middie);

    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: { server: fastify.server },
        allowedHosts: true,
      },
      appType: 'spa',
    });

    fastify.use((req, res, next) => {
      if (req.url && (req.url.startsWith('/api/') || req.url.startsWith('/auth/callback'))) {
        next();
        return;
      }
      vite.middlewares(req, res, next);
    });
  } else {
    const { default: fastifyStatic } = await import('@fastify/static');
    const distDir = path.resolve(process.cwd(), 'dist');
    await fastify.register(fastifyStatic, {
      root: distDir,
      wildcard: false,
    });
    fastify.setNotFoundHandler((request, reply) => {
      if (request.url.startsWith('/api/')) {
        return reply.code(404).send({ error: 'Not found' });
      }
      return reply.sendFile('index.html');
    });
  }

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 256 * 1024,
    perMessageDeflate: false,
  });

  fastify.server.on('upgrade', (request, socket, head) => {
    const urlPath = (request.url || '').split('?')[0];
    if (urlPath === '/ws') {
      if (!isAllowedWsOrigin(request)) {
        fastify.log.warn({ origin: request.headers.origin }, 'rejected websocket from foreign origin');
        rejectUpgrade(socket, '403 Forbidden');
        return;
      }
      if (wss.clients.size >= MAX_WS_CONNECTIONS) {
        fastify.log.warn('websocket connection cap reached');
        rejectUpgrade(socket, '503 Service Unavailable');
        return;
      }
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
      return;
    }
    const protocol = request.headers['sec-websocket-protocol'];
    if (protocol === 'vite-hmr' || protocol === 'vite-ping') {
      return;
    }
    socket.destroy();
  });

  const activeProxyUpstreamSockets = new Set<WebSocket>();

  wss.on('connection', (ws: WebSocket) => {
    let authed = false;
    let authenticating = false;
    let peerWs: WebSocket | null = null;
    const allowMessage = createRateLimiter(WS_RATE_PER_SEC, WS_BURST);

    ws.on('error', (err) => {
      fastify.log.warn({ err: err.message }, 'websocket error');
    });

    const authTimeout = setTimeout(() => {
      if (!authed) {
        try {
          ws.close(4001, 'Auth timeout');
        } catch {
          // ignore
        }
      }
    }, 8000);

    ws.on('message', async (data) => {
      try {
        if (!allowMessage()) {
          fastify.log.warn('websocket message rate limit exceeded');
          ws.close(4008, 'Rate limit');
          return;
        }
        const rawText = typeof data === 'string' ? data : data.toString('utf8');
        if (!authed) {
          if (authenticating) {
            ws.close(4002, 'Unexpected message');
            return;
          }
          authenticating = true;

          let parsed: Record<string, unknown>;
          try {
            parsed = JSON.parse(rawText) as Record<string, unknown>;
          } catch {
            ws.close(4002, 'Invalid handshake');
            return;
          }
          if (parsed === null || typeof parsed !== 'object' || parsed.type !== 'auth') {
            ws.close(4002, 'Expected auth message');
            return;
          }

          const caller = await verifyCallerToken(
            typeof parsed.token === 'string' ? parsed.token : undefined,
          );
          if (!caller) {
            fastify.log.warn('websocket auth failed');
            ws.send(JSON.stringify({ type: 'error', error: 'Phiên xác thực không hợp lệ.' }));
            ws.close(4003, 'Unauthorized');
            return;
          }

          const roomCode = typeof parsed.roomCode === 'string' ? parsed.roomCode : '';
          const spectate = parsed.spectate === true;
          const resumeMatchId = typeof parsed.resumeMatchId === 'string' ? parsed.resumeMatchId : undefined;
          const profile = sanitizeProfile(parsed.profile);

          if (
            !roomManager.hasRoom(roomCode) &&
            isValidRoomCodeFormat(roomCode) &&
            clusterBridge?.isMultiWorkerEnabled
          ) {
            const owner = await clusterBridge.lookupRoomOwner(sanitizeRoomCode(roomCode));
            if (owner && owner.workerId !== clusterBridge.workerId) {
              const upstream = new WebSocket(
                `ws://${owner.internalHost}:${owner.internalPort}/internal/ws`,
                { headers: clusterBridge.internalHeaders() },
              );
              activeProxyUpstreamSockets.add(upstream);

              const opened = await new Promise<boolean>((resolve) => {
                const connectTimeout = setTimeout(() => {
                  resolve(false);
                }, 4000);
                upstream.once('open', () => {
                  clearTimeout(connectTimeout);
                  resolve(true);
                });
                upstream.once('error', () => {
                  clearTimeout(connectTimeout);
                  resolve(false);
                });
              });

              if (!opened || ws.readyState !== 1) {
                activeProxyUpstreamSockets.delete(upstream);
                try {
                  upstream.close();
                } catch {
                  // ignore
                }
                if (ws.readyState === 1) {
                  ws.send(
                    JSON.stringify({
                      type: 'error',
                      error: `Không thể kết nối tới phòng #${sanitizeRoomCode(roomCode)}.`,
                    }),
                  );
                  ws.close(4004, 'Room worker unavailable');
                }
                return;
              }

              peerWs = upstream;
              upstream.on('message', (upstreamData) => {
                if (ws.readyState === 1) {
                  ws.send(
                    typeof upstreamData === 'string'
                      ? upstreamData
                      : upstreamData.toString('utf8'),
                  );
                }
              });
              upstream.on('close', (code, reasonBuf) => {
                activeProxyUpstreamSockets.delete(upstream);
                if (ws.readyState === 1 || ws.readyState === 0) {
                  try {
                    ws.close(safeWsCloseCode(code), reasonBuf.toString('utf8'));
                  } catch {
                    // ignore
                  }
                }
              });
              upstream.on('error', () => {
                activeProxyUpstreamSockets.delete(upstream);
                if (ws.readyState === 1) {
                  try {
                    ws.close(1011, 'Upstream error');
                  } catch {
                    // ignore
                  }
                }
              });

              upstream.send(
                JSON.stringify({
                  type: 'internal_auth',
                  playerId: caller.playerId,
                  isAuthenticated: caller.isAuthenticated,
                  roomCode,
                  profile,
                  spectate,
                  resumeMatchId,
                }),
              );
              authed = true;
              clearTimeout(authTimeout);
              return;
            }
          }

          await roomManager.preloadPlayerStats(caller.playerId, !caller.isAuthenticated);
          const attached = roomManager.attachPlayerSocket(
            ws,
            roomCode,
            caller.playerId,
            profile,
            !caller.isAuthenticated,
            { spectate, resumeMatchId },
          );
          if (!attached.ok) {
            ws.send(JSON.stringify({ type: 'error', error: attached.error }));
            ws.close(4004, attached.error);
            return;
          }

          authed = true;
          clearTimeout(authTimeout);
          return;
        }

        if (peerWs) {
          if (peerWs.readyState === 1) {
            peerWs.send(rawText);
          }
          return;
        }

        roomManager.handleSocketMessage(ws, rawText);
      } catch (err) {
        fastify.log.error({ err }, 'websocket message handler failed');
        try {
          ws.close(1011, 'Server error');
        } catch {
          // ignore
        }
      }
    });

    ws.on('close', () => {
      clearTimeout(authTimeout);
      if (peerWs) {
        activeProxyUpstreamSockets.delete(peerWs);
        if (peerWs.readyState === 1 || peerWs.readyState === 0) {
          try {
            peerWs.close(1000, 'Client disconnected');
          } catch {
            // ignore
          }
        }
        peerWs = null;
        return;
      }
      if (authed) {
        roomManager.handleSocketDisconnect(ws);
      }
    });
  });

  // -------------------------------------------------------------------------
  // Internal loopback cluster server (only active in multi-worker / Redis mode)
  // -------------------------------------------------------------------------
  let internalApp: FastifyInstance | null = null;
  let internalWss: WebSocketServer | null = null;
  const needClusterBridge = cluster.isWorker || redisReady;

  if (needClusterBridge) {
    internalApp = Fastify({
      logger: false,
      bodyLimit: 256 * 1024,
      requestTimeout: 10_000,
    });

    internalApp.addHook('onRequest', async (request, reply) => {
      if (!clusterBridge?.verifyInternalHeader(request.headers['x-internal-cluster-token'])) {
        return reply.code(401).send({ error: 'Unauthorized internal request' });
      }
    });

    internalApp.get<{ Params: { hash: string } }>(
      '/internal/avatars/:hash',
      async (request, reply) => {
        const { hash } = request.params;
        if (!isValidAvatarHash(hash)) {
          return reply.code(400).send({ error: 'Invalid avatar hash' });
        }
        const entry = await roomManager.avatarStore.getEntry(hash);
        if (!entry) {
          return reply.code(404).send({ error: 'Avatar not found' });
        }
        return reply
          .code(200)
          .header('Content-Type', entry.mimeType)
          .send(entry.bytes);
      },
    );

    internalApp.post('/internal/rooms/create', async (request, reply) => {
      const payload = (request.body && typeof request.body === 'object'
        ? request.body
        : {}) as {
          playerId?: unknown;
          isAuthenticated?: unknown;
          body?: Record<string, unknown>;
        };
      if (typeof payload.playerId !== 'string' || !payload.playerId) {
        return reply.code(400).send({ error: 'Missing playerId' });
      }
      const isAuth = payload.isAuthenticated === true;
      const body = payload.body && typeof payload.body === 'object' ? payload.body : {};
      if (body.isRanked === true && !isAuth) {
        return reply.code(403).send({
          error: 'Tài khoản khách không thể tạo phòng Đấu Xếp Hạng.',
        });
      }
      if (roomManager.isAtRoomCapacity()) {
        return reply.code(503).send({
          error: 'Máy chủ đang đạt giới hạn số phòng tối đa. Vui lòng thử lại sau ít phút.',
        });
      }
      await roomManager.preloadPlayerStats(payload.playerId, !isAuth);
      const room = roomManager.createRoom(
        payload.playerId,
        sanitizeProfile({
          name: body.name,
          avatarDataUrl: body.avatarDataUrl,
          elo: body.elo,
          rankedGames: body.rankedGames,
        }),
        {
          name: body.roomName,
          isPublic: typeof body.isPublic === 'boolean' ? body.isPublic : true,
          isRanked: body.isRanked === true,
          isGuest: !isAuth,
        },
      );
      return { room };
    });

    internalApp.post<{ Params: { code: string } }>(
      '/internal/rooms/:code/join',
      async (request, reply) => {
        const payload = (request.body && typeof request.body === 'object'
          ? request.body
          : {}) as {
            playerId?: unknown;
            isAuthenticated?: unknown;
            spectate?: unknown;
            allowSpectate?: unknown;
          };
        if (typeof payload.playerId !== 'string' || !payload.playerId) {
          return reply.code(400).send({ error: 'Missing playerId' });
        }
        const isAuth = payload.isAuthenticated === true;
        await roomManager.preloadPlayerStats(payload.playerId, !isAuth);
        const result = roomManager.validateJoinRoom(
          request.params.code,
          payload.playerId,
          !isAuth,
          {
            spectate: payload.spectate === true,
            allowSpectate:
              typeof payload.allowSpectate === 'boolean' ? payload.allowSpectate : undefined,
          },
        );
        if (!result.ok) {
          return reply.code(result.status).send({ error: result.error });
        }
        return { room: result.room, joinedAs: result.joinedAs };
      },
    );

    internalApp.post('/internal/matchmaking/random', async (request, reply) => {
      const payload = (request.body && typeof request.body === 'object'
        ? request.body
        : {}) as {
          playerId?: unknown;
          isAuthenticated?: unknown;
          preferredCode?: unknown;
          body?: Record<string, unknown>;
        };
      if (typeof payload.playerId !== 'string' || !payload.playerId) {
        return reply.code(400).send({ error: 'Missing playerId' });
      }
      const isAuth = payload.isAuthenticated === true;
      const body = payload.body && typeof payload.body === 'object' ? payload.body : {};
      const preferredCode =
        typeof payload.preferredCode === 'string' ? payload.preferredCode : undefined;
      await roomManager.preloadPlayerStats(payload.playerId, !isAuth);
      const result = roomManager.joinOrCreateRandomPublicRoom(
        payload.playerId,
        sanitizeProfile({
          name: body.name,
          avatarDataUrl: body.avatarDataUrl,
          elo: body.elo,
          rankedGames: body.rankedGames,
        }),
        !isAuth,
        preferredCode,
      );
      if (!result.ok) {
        return reply.code(result.status).send({ error: result.error });
      }
      return { room: result.room, joinedExisting: true };
    });

    internalApp.post('/internal/matchmaking/ranked/join', async (request, reply) => {
      const payload = (request.body && typeof request.body === 'object'
        ? request.body
        : {}) as { playerId?: unknown; body?: Record<string, unknown> };
      if (typeof payload.playerId !== 'string' || !payload.playerId) {
        return reply.code(400).send({ error: 'Missing playerId' });
      }
      const body = payload.body && typeof payload.body === 'object' ? payload.body : {};
      await roomManager.preloadPlayerStats(payload.playerId, false);
      return roomManager.joinRankedQueue(
        payload.playerId,
        sanitizeProfile({
          name: body.name,
          avatarDataUrl: body.avatarDataUrl,
          elo: body.elo,
          rankedGames: body.rankedGames,
        }),
      );
    });

    internalApp.get<{ Querystring: { playerId?: string } }>(
      '/internal/matchmaking/ranked/status',
      async (request, reply) => {
        const playerId = request.query?.playerId;
        if (typeof playerId !== 'string' || !playerId) {
          return reply.code(400).send({ error: 'Missing playerId' });
        }
        return roomManager.pollRankedQueue(playerId);
      },
    );

    internalApp.post('/internal/matchmaking/ranked/leave', async (request, reply) => {
      const payload = (request.body && typeof request.body === 'object'
        ? request.body
        : {}) as { playerId?: unknown };
      if (typeof payload.playerId !== 'string' || !payload.playerId) {
        return reply.code(400).send({ error: 'Missing playerId' });
      }
      roomManager.leaveRankedQueue(payload.playerId);
      return { ok: true };
    });

    internalWss = new WebSocketServer({
      noServer: true,
      maxPayload: 256 * 1024,
      perMessageDeflate: false,
    });

    internalApp.server.on('upgrade', (request, socket, head) => {
      const urlPath = (request.url || '').split('?')[0];
      if (
        urlPath === '/internal/ws' &&
        clusterBridge?.verifyInternalHeader(request.headers['x-internal-cluster-token'])
      ) {
        internalWss!.handleUpgrade(request, socket, head, (ws) => {
          internalWss!.emit('connection', ws, request);
        });
        return;
      }
      rejectUpgrade(socket, '401 Unauthorized');
    });

    internalWss.on('connection', (ws: WebSocket) => {
      let authed = false;
      const authTimeout = setTimeout(() => {
        if (!authed) {
          try {
            ws.close(4001, 'Internal auth timeout');
          } catch {
            // ignore
          }
        }
      }, 5000);

      ws.on('message', async (data) => {
        try {
          const rawText = typeof data === 'string' ? data : data.toString('utf8');
          if (!authed) {
            const parsed = JSON.parse(rawText) as {
              type?: unknown;
              playerId?: unknown;
              isAuthenticated?: unknown;
              roomCode?: unknown;
              profile?: unknown;
              spectate?: unknown;
              resumeMatchId?: unknown;
            };
            if (
              parsed?.type !== 'internal_auth' ||
              typeof parsed.playerId !== 'string' ||
              typeof parsed.roomCode !== 'string'
            ) {
              ws.close(4002, 'Invalid internal auth');
              return;
            }
            const isAuth = parsed.isAuthenticated === true;
            await roomManager.preloadPlayerStats(parsed.playerId, !isAuth);
            const attached = roomManager.attachPlayerSocket(
              ws,
              parsed.roomCode,
              parsed.playerId,
              sanitizeProfile(parsed.profile),
              !isAuth,
              {
                spectate: parsed.spectate === true,
                resumeMatchId: typeof parsed.resumeMatchId === 'string' ? parsed.resumeMatchId : undefined,
              },
            );
            if (!attached.ok) {
              ws.send(JSON.stringify({ type: 'error', error: attached.error }));
              ws.close(4004, attached.error);
              return;
            }
            authed = true;
            clearTimeout(authTimeout);
            return;
          }
          roomManager.handleSocketMessage(ws, rawText);
        } catch {
          try {
            ws.close(1011, 'Internal WS error');
          } catch {
            // ignore
          }
        }
      });

      ws.on('close', () => {
        clearTimeout(authTimeout);
        if (authed) {
          roomManager.handleSocketDisconnect(ws);
        }
      });
    });

    await internalApp.ready();
    await new Promise<void>((resolve, reject) => {
      internalApp!.server.once('error', reject);
      internalApp!.server.listen({ port: 0, host: '127.0.0.1', exclusive: true }, () => {
        internalApp!.server.off('error', reject);
        resolve();
      });
    });
    const internalAddr = internalApp.server.address();
    const internalPort =
      internalAddr && typeof internalAddr !== 'string' ? internalAddr.port : 0;

    let shutdownHandler: ((signal: string) => void) | null = null;
    clusterBridge = new ClusterBridge({
      workerId,
      internalHost: '127.0.0.1',
      internalPort,
      internalSecret: INTERNAL_CLUSTER_SECRET,
      maxRoomsPerWorker: MAX_ROOMS_PER_WORKER,
      redisStore,
      getStats: () => ({
        roomCount: roomManager.getRoomCount(),
        wsCount: wss.clients.size,
      }),
      onRemoteCosmeticsApply: (playerId, loadout) => {
        roomManager.updatePlayerCosmetics(playerId, loadout);
      },
      onPrimaryShutdownRequested: () => {
        shutdownHandler?.('IPC_SHUTDOWN');
      },
    });
    await clusterBridge.register();

    const port = Number(process.env.PORT) || 3000;
    await fastify.listen({ port, host: '0.0.0.0' });
    // Seed on one worker only; the shared room directory exposes the rooms to every worker.
    if (!cluster.isWorker || process.env.CLUSTER_WORKER_INDEX === '0') roomManager.startBotRooms(BOT_ROOM_LIMIT);
    console.log(
      `Worker ${workerId} listening on http://0.0.0.0:${port} (internal 127.0.0.1:${internalPort}, maxRooms=${MAX_ROOMS_PER_WORKER})`,
    );

    let shuttingDown = false;
    shutdownHandler = (signal: string) => {
      if (shuttingDown) return;
      shuttingDown = true;
      console.log(`${signal} received on ${workerId}, shutting down`);
      roomManager.dispose();
      for (const client of wss.clients) client.close(1001, 'Server shutting down');
      for (const client of internalWss?.clients ?? []) client.close(1001, 'Server shutting down');
      for (const upstream of activeProxyUpstreamSockets) upstream.close(1001, 'Server shutting down');
      fastify.server.closeIdleConnections?.();
      internalApp?.server.closeIdleConnections?.();
      const force = setTimeout(() => process.exit(1), 5000);
      force.unref();
      Promise.allSettled([
        clusterBridge?.close(),
        fastify.close(),
        internalApp?.close(),
        redisStore.close(),
        roomManager.flushPendingPersistence().finally(() => userRepository.close()),
      ]).finally(() => process.exit(0));
    };
    process.once('SIGTERM', () => shutdownHandler?.('SIGTERM'));
    process.once('SIGINT', () => shutdownHandler?.('SIGINT'));
    return;
  }

  const port = Number(process.env.PORT) || 3000;
  await fastify.listen({ port, host: '0.0.0.0' });
  roomManager.startBotRooms(BOT_ROOM_LIMIT);
  console.log(`Server listening on http://0.0.0.0:${port}`);

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`${signal} received, shutting down`);
    roomManager.dispose();
    for (const client of wss.clients) client.close(1001, 'Server shutting down');
    fastify.server.closeIdleConnections?.();
    const force = setTimeout(() => process.exit(1), 5000);
    force.unref();
    Promise.allSettled([
      fastify.close(),
      redisStore.close(),
      roomManager.flushPendingPersistence().finally(() => userRepository.close()),
    ]).finally(() => process.exit(0));
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
}

if (CLUSTER_WORKER_COUNT > 1 && cluster.isPrimary) {
  runClusterPrimary(CLUSTER_WORKER_COUNT);
} else {
  startServer().catch((err) => {
    console.error('Fatal server error:', err);
    process.exit(1);
  });
}
