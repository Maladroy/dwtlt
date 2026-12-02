import { getCosmeticById, resolveOwnedLoadout, type AchievementProgress, type CosmeticItemId, type CosmeticLoadout, type InventorySnapshot } from '../config/cosmetics';

export function sanitizeUsername(raw: string): string {
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  return (trimmed || 'Người leo').slice(0, 24);
}

export function sanitizeAccentColor(raw: string): string {
  return /^#[0-9a-fA-F]{6}$/.test(raw) ? raw : '#ff5fa8';
}

export function sanitizeAvatarDataUrl(raw: string | null | undefined): string {
  if (!raw || typeof raw !== 'string') return '';
  if (raw.length > 120000) return '';
  if (!/^data:image\/(png|webp|jpeg);base64,[A-Za-z0-9+/=]+$/.test(raw)) return '';
  return raw;
}

export function sanitizeRoomCode(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 6);
}

export interface ServerProfileDTO extends CosmeticLoadout {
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

export interface ServerSession {
  token: string;
  profile: ServerProfileDTO;
}

export async function restoreSession(): Promise<ServerSession | null> {
  try {
    const res = await fetch('/api/auth/session', {
      method: 'POST',
      credentials: 'same-origin',
    });
    if (!res.ok) return null;
    const data = (await res.json()) as Partial<ServerSession>;
    return data.token && data.profile ? { token: data.token, profile: data.profile } : null;
  } catch {
    return null;
  }
}

// The popup can report "closed" a moment before the cookie is readable, so retry briefly.
async function restoreSessionWithRetry(attempts = 4, delayMs = 300): Promise<ServerSession | null> {
  for (let i = 0; i < attempts; i++) {
    const session = await restoreSession();
    if (session) return session;
    await new Promise((r) => setTimeout(r, delayMs));
  }
  return null;
}

export async function startDiscordOAuthPopup(): Promise<{
  token: string;
  profile: ServerProfileDTO;
}> {
  const urlRes = await fetch(
    `/api/auth/discord/url?redirectOrigin=${encodeURIComponent(window.location.origin)}`,
  );
  const urlBody = (await urlRes.json()) as { url?: string; error?: string };
  if (!urlRes.ok || !urlBody.url) {
    throw new Error(urlBody.error || 'Đăng nhập Discord chưa được cấu hình trên máy chủ.');
  }

  const popupWidth = 500;
  const popupHeight = 680;
  const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - popupWidth) / 2));
  const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - popupHeight) / 2));

  const popup = window.open(
    urlBody.url,
    'discord_oauth_login',
    `width=${popupWidth},height=${popupHeight},left=${left},top=${top},resizable=yes,scrollbars=yes`,
  );

  if (!popup) {
    throw new Error('Trình duyệt đã chặn cửa sổ bật lên Discord. Vui lòng cho phép popup.');
  }

  const exchangeCode = await new Promise<string | null>((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      window.removeEventListener('message', onMessage);
      window.clearInterval(closedPoll);
      window.clearTimeout(timeoutTimer);
    };

    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const data = event.data as { type?: string; exchangeCode?: string; error?: string } | null;
      if (!data || typeof data !== 'object') return;
      if (data.type === 'DISCORD_OAUTH_SUCCESS' && typeof data.exchangeCode === 'string') {
        settled = true;
        cleanup();
        resolve(data.exchangeCode);
      } else if (data.type === 'DISCORD_OAUTH_ERROR') {
        settled = true;
        cleanup();
        reject(new Error(data.error || 'Đăng nhập Discord thất bại.'));
      }
    };

    window.addEventListener('message', onMessage);

    const closedPoll = window.setInterval(() => {
      if (popup.closed && !settled) {
        settled = true;
        cleanup();
        resolve(null); // was: reject(new Error('popup-closed-by-user'))
      }
    }, 350);

    const timeoutTimer = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        cleanup();
        try {
          popup.close();
        } catch {
          // ignore
        }
        reject(new Error('Hết thời gian chờ đăng nhập Discord.'));
      }
    }, 180_000);
  });

  if (exchangeCode === null) {
    const restored = await restoreSessionWithRetry();
    if (restored) return restored;
    throw new Error('popup-closed-by-user'); // user really closed it
  }

  const exRes = await fetch('/api/auth/discord/exchange', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ exchangeCode }),
  });
  const exBody = (await exRes.json()) as {
    token?: string;
    profile?: ServerProfileDTO;
    error?: string;
  };
  if (!exRes.ok || !exBody.token || !exBody.profile) {
    throw new Error(exBody.error || 'Không thể hoàn tất phiên đăng nhập Discord.');
  }
  return { token: exBody.token, profile: exBody.profile };
}

export async function fetchAuthenticatedProfile(token: string): Promise<ServerProfileDTO> {
  const res = await fetch('/api/profile', {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = (await res.json()) as { profile?: ServerProfileDTO; error?: string };
  if (!res.ok || !data.profile) {
    throw new Error(data.error || 'Không thể tải hồ sơ người chơi.');
  }
  return data.profile;
}



export async function saveAuthenticatedProfile(
  token: string,
  patch: { username?: string; accentColor?: string; avatarDataUrl?: string | null },
): Promise<ServerProfileDTO> {
  const res = await fetch('/api/profile', {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(patch),
  });
  const data = (await res.json()) as { profile?: ServerProfileDTO; error?: string };
  if (!res.ok || !data.profile) {
    throw new Error(data.error || 'Không thể lưu hồ sơ.');
  }
  return data.profile;
}

async function readInventoryResponse(res: Response, fallback: string): Promise<InventorySnapshot> {
  const data = await res.json() as (Partial<Record<keyof InventorySnapshot | 'error', unknown>>) | null;
  if (!res.ok || !data || !Array.isArray(data.items)) {
    throw new Error(typeof data?.error === 'string' ? data.error : fallback);
  }
  const ids = new Set<CosmeticItemId>();
  for (const entry of data.items) {
    if (!entry || typeof entry !== 'object' || !Object.hasOwn(entry, 'id')) continue;
    const item = getCosmeticById(entry.id);
    if (item) ids.add(item.id);
  }
  const items = [...ids].map((id) => ({ id }));
  const inventory: InventorySnapshot = { items, ...resolveOwnedLoadout(data, items) };
  if (Array.isArray(data.achievements)) {
    inventory.achievements = data.achievements.flatMap((row: Partial<AchievementProgress> | null) => {
      const reward = getCosmeticById(row?.rewardItemId);
      if (!row || !reward || typeof row.id !== 'string' || typeof row.name !== 'string' ||
        typeof row.description !== 'string' || typeof row.goal !== 'number' || !Number.isSafeInteger(row.goal) || row.goal < 1 ||
        typeof row.progress !== 'number' || !Number.isSafeInteger(row.progress) || typeof row.unlocked !== 'boolean') return [];
      return [{ id: row.id, name: row.name, description: row.description, rewardItemId: reward.id,
        goal: row.goal, progress: Math.max(0, Math.min(row.goal, row.progress)), unlocked: row.unlocked }];
    });
  }
  return inventory;
}

export async function fetchAuthenticatedInventory(token: string): Promise<InventorySnapshot> {
  const res = await fetch('/api/inventory', {
    method: 'GET',
    credentials: 'omit',
    headers: { Authorization: `Bearer ${token}` },
  });
  return readInventoryResponse(res, 'Không thể tải kho đồ người chơi.');
}

export async function equipAuthenticatedItem(
  token: string,
  itemId: CosmeticItemId,
): Promise<InventorySnapshot> {
  const res = await fetch('/api/inventory/equip', {
    method: 'POST',
    credentials: 'omit',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ itemId }),
  });
  return readInventoryResponse(res, 'Không thể trang bị vật phẩm.');
}

export async function logoutDiscordSession(token: string | null): Promise<void> {
  await fetch('/api/auth/logout', {
    method: 'POST',
    credentials: 'same-origin',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  }).catch(() => undefined);
}