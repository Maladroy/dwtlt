import {
  DEFAULT_LOADOUT,
  type CosmeticLoadout,
  type InventoryItem,
} from '../config/cosmetics';
import type { QuestionPackId, QuestionPackOption, RoomConfigOverrides } from '../config/gameConfig';
import { BASELINE_ELO } from '../engine/elo';
import { AnswerChoicePrompt, LobbyChatMessage, MatchState, PlayerSetup, SpectatorSetup } from '../engine/gameTypes';
import { GrabBeatdownInfo } from '../scene/sceneConstants';
import {
  sanitizeAccentColor,
  sanitizeAvatarDataUrl,
  sanitizeRoomCode,
  sanitizeUsername,
} from '../lib/authClient';

export const PLAYER_COLORS = [
  '#ff5fa8',
  '#7a67e8',
  '#38bdf8',
  '#10b981',
  '#f59e0b',
  '#ef4444',
  '#a855f7',
  '#14b8a6',
];

export interface UserProfile extends CosmeticLoadout {
  id: string;
  username: string;
  accentColor: string;
  avatarDataUrl: string | null;
  isAuthenticated: boolean;
  email?: string | null;
  elo: number;
  peakElo: number;
  rankedGames: number;
  rankedWins: number;
  inventoryItems: InventoryItem[];
}

export interface RoomSession {
  code: string;
  name: string;
  hostId: string;
  hostName: string;
  isHost: boolean;
  isPublic: boolean;
  isRanked: boolean;
  isSpectator: boolean;
  autoStarts?: boolean;
  autoStartInMs?: number;
  players: PlayerSetup[];
  spectators: SpectatorSetup[];
  config: RoomConfigOverrides;
}

export interface PublicRoomListing {
  code: string;
  name: string;
  hostName: string;
  maxPlayers: number;
  powerUpsEnabled: boolean;
  questionPacks: QuestionPackId[];
  status: 'waiting' | 'in_progress';
  floor: number;
  isRanked: boolean;
  canJoin: boolean;
  canSpectate?: boolean;
  spectatorCount?: number;
  climbers: PlayerSetup[];
}

export type RankedQueueStatus =
  | {
      status: 'waiting';
      waitedSeconds: number;
      currentTolerance: number | null;
      queueSize: number;
      openRankedRooms: number;
    }
  | {
      status: 'matched';
      room: RoomSession;
      playerId: string;
    }
  | {
      status: 'idle';
    };

export interface ServerSoundCue {
  kind:
    | 'correct'
    | 'wrong'
    | 'burn'
    | 'floor'
    | 'skip'
    | 'inkThrow'
    | 'grabStart'
    | 'grabKnock'
    | 'victory';
  rarity?: number;
}

const LOCAL_PROFILE_STORAGE_KEY = 'tower_of_lang_son_profile_v1';
const ACTIVE_MATCH_STORAGE_KEY = 'tower_of_lang_son_active_match_v1';

export interface ActiveMatchResume {
  code: string;
  playerId: string;
  matchId: string;
}

// A tab only remembers the match reference. The server verifies identity and membership.
export function loadActiveMatchResume(): ActiveMatchResume | null {
  try {
    const raw = window.sessionStorage.getItem(ACTIVE_MATCH_STORAGE_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw) as Partial<ActiveMatchResume> | null;
    if (data && typeof data.code === 'string' && /^[A-Z0-9]{4,6}$/.test(data.code) &&
        typeof data.playerId === 'string' && typeof data.matchId === 'string' && data.matchId.length === 36) {
      return { code: data.code, playerId: data.playerId, matchId: data.matchId };
    }
  } catch {
    // Storage can be unavailable in private or embedded browsers.
  }
  return null;
}

export function saveActiveMatchResume(resume: ActiveMatchResume | null): void {
  try {
    if (resume) window.sessionStorage.setItem(ACTIVE_MATCH_STORAGE_KEY, JSON.stringify(resume));
    else window.sessionStorage.removeItem(ACTIVE_MATCH_STORAGE_KEY);
  } catch {
    // Ignore storage errors; playing the match does not require storage.
  }
}

// In-memory session credentials (never persisted to localStorage/sessionStorage)
let authSessionCache: { playerId: string; token: string } | null = null;
let guestSessionCache: { playerId: string; token: string } | null = null;
let guestSessionPromise: Promise<{ playerId: string; token: string }> | null = null;

export function setAuthenticatedSession(playerId: string, token: string): void {
  authSessionCache = { playerId, token };
}

export function clearAuthenticatedSession(): void {
  authSessionCache = null;
}

export function getAuthenticatedToken(): string | null {
  return authSessionCache?.token ?? null;
}

export async function ensureGuestSession(): Promise<{ playerId: string; token: string }> {
  if (guestSessionCache) return guestSessionCache;
  if (!guestSessionPromise) {
    guestSessionPromise = fetch('/api/session/guest', { method: 'POST', credentials: 'same-origin' })
      .then(async (res) => {
        if (!res.ok) throw new Error('Không thể khởi tạo phiên chơi khách.');
        const data = (await res.json()) as { playerId: string; token: string };
        guestSessionCache = data;
        return data;
      })
      .finally(() => {
        guestSessionPromise = null;
      });
  }
  return guestSessionPromise;
}

export async function resolveAuthSession(): Promise<{ playerId: string; token: string }> {
  if (authSessionCache) {
    return authSessionCache;
  }
  return ensureGuestSession();
}

export function loadCachedGuestProfile(): UserProfile {
  const guestId = guestSessionCache?.playerId ?? 'guest_pending';
  try {
    const raw = localStorage.getItem(LOCAL_PROFILE_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<UserProfile>;
      return {
        id: guestId,
        username: sanitizeUsername(parsed.username || 'Người leo'),
        accentColor: sanitizeAccentColor(parsed.accentColor || PLAYER_COLORS[0]),
        avatarDataUrl: sanitizeAvatarDataUrl(parsed.avatarDataUrl || '') || null,
        isAuthenticated: false,
        email: null,
        elo: BASELINE_ELO,
        peakElo: BASELINE_ELO,
        rankedGames: 0,
        rankedWins: 0,
        ...DEFAULT_LOADOUT,
        inventoryItems: [],
      };
    }
  } catch {
    // ignore storage errors
  }
  return {
    id: guestId,
    username: 'Người leo',
    accentColor: PLAYER_COLORS[0],
    avatarDataUrl: null,
    isAuthenticated: false,
    email: null,
    elo: BASELINE_ELO,
    peakElo: BASELINE_ELO,
    rankedGames: 0,
    rankedWins: 0,
    ...DEFAULT_LOADOUT,
    inventoryItems: [],
  };
}

export function saveCachedGuestProfile(profile: UserProfile): void {
  try {
    localStorage.setItem(
      LOCAL_PROFILE_STORAGE_KEY,
      JSON.stringify({
        username: sanitizeUsername(profile.username),
        accentColor: sanitizeAccentColor(profile.accentColor),
        avatarDataUrl: sanitizeAvatarDataUrl(profile.avatarDataUrl || ''),
      }),
    );
  } catch {
    // ignore storage quota errors
  }
}

interface RawServerRoomSession {
  code: string;
  name: string;
  hostId: string;
  hostName: string;
  isPublic: boolean;
  isRanked?: boolean;
  autoStarts?: boolean;
  autoStartInMs?: number;
  players: PlayerSetup[];
  spectators?: SpectatorSetup[];
  config: RoomConfigOverrides;
}

export function toClientRoomSession(raw: RawServerRoomSession, localPlayerId: string): RoomSession {
  const spectators = Array.isArray(raw.spectators) ? raw.spectators : [];
  const isPlayer = raw.players.some((p) => p.id === localPlayerId);
  const isSpectator = !isPlayer && spectators.some((s) => s.id === localPlayerId);
  return {
    code: raw.code,
    name: raw.name,
    hostId: raw.hostId,
    hostName: raw.hostName,
    isHost: raw.hostId === localPlayerId,
    isPublic: raw.isPublic,
    isRanked: Boolean(raw.isRanked),
    isSpectator,
    autoStarts: raw.autoStarts,
    autoStartInMs: raw.autoStartInMs,
    players: raw.players,
    spectators,
    config: raw.config,
  };
}

export async function listQuestionPacks(signal?: AbortSignal): Promise<QuestionPackOption[]> {
  const res = await fetch('/api/question-packs', { signal });
  if (!res.ok) throw new Error('Could not load the question pack catalog');
  const { packs } = (await res.json()) as { packs?: QuestionPackOption[] };
  if (!Array.isArray(packs)) throw new Error('Invalid question pack catalog');
  return packs;
}

export async function listAvailablePublicRooms(): Promise<PublicRoomListing[]> {
  try {
    const res = await fetch('/api/rooms');
    if (!res.ok) return [];
    const data = (await res.json()) as { rooms?: PublicRoomListing[] };
    return Array.isArray(data.rooms) ? data.rooms : [];
  } catch {
    return [];
  }
}

export async function createHostedRoomSession(
  profile: UserProfile,
  opts?: { isPublic?: boolean },
): Promise<{ session: RoomSession; playerId: string }> {
  const { playerId, token } = await resolveAuthSession();
  const res = await fetch('/api/rooms', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      name: sanitizeUsername(profile.username),
      avatarDataUrl: profile.avatarDataUrl,
      isPublic: opts?.isPublic !== false,
      ...(profile.isAuthenticated
        ? { elo: profile.elo, rankedGames: profile.rankedGames }
        : {}),
    }),
  });
  const data = (await res.json()) as { room?: RawServerRoomSession; error?: string };
  if (!res.ok || !data.room) {
    throw new Error(data.error || 'Không thể tạo phòng.');
  }
  return {
    session: toClientRoomSession(data.room, playerId),
    playerId,
  };
}

export async function joinRandomPublicRoom(
  profile: UserProfile,
): Promise<{ session: RoomSession; playerId: string; joinedExisting: boolean }> {
  const { playerId, token } = await resolveAuthSession();
  const res = await fetch('/api/matchmaking/random', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      name: sanitizeUsername(profile.username),
      avatarDataUrl: profile.avatarDataUrl,
      ...(profile.isAuthenticated
        ? { elo: profile.elo, rankedGames: profile.rankedGames }
        : {}),
    }),
  });
  const data = (await res.json()) as {
    room?: RawServerRoomSession;
    joinedExisting?: boolean;
    error?: string;
  };
  if (!res.ok || !data.room) {
    throw new Error(data.error || 'Không thể tìm phòng ngẫu nhiên.');
  }
  return {
    session: toClientRoomSession(data.room, playerId),
    playerId,
    joinedExisting: Boolean(data.joinedExisting),
  };
}

export async function joinRankedMatchmakingQueue(
  profile: UserProfile,
): Promise<RankedQueueStatus> {
  if (!profile.isAuthenticated) {
    throw new Error('Cần đăng nhập Discord để tham gia Đấu Xếp Hạng.');
  }
  const { playerId, token } = await resolveAuthSession();
  const res = await fetch('/api/matchmaking/ranked/join', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      name: sanitizeUsername(profile.username),
      avatarDataUrl: profile.avatarDataUrl,
      elo: profile.elo,
      rankedGames: profile.rankedGames,
    }),
  });
  const data = (await res.json()) as {
    status?: string;
    waitedSeconds?: number;
    currentTolerance?: number | null;
    queueSize?: number;
    openRankedRooms?: number;
    room?: RawServerRoomSession;
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error || 'Không thể vào hàng chờ Xếp Hạng.');
  }
  if (data.status === 'matched' && data.room) {
    return {
      status: 'matched',
      room: toClientRoomSession(data.room, playerId),
      playerId,
    };
  }
  if (data.status === 'waiting') {
    return {
      status: 'waiting',
      waitedSeconds: data.waitedSeconds ?? 0,
      currentTolerance: data.currentTolerance ?? null,
      queueSize: data.queueSize ?? 1,
      openRankedRooms: data.openRankedRooms ?? 0,
    };
  }
  return { status: 'idle' };
}

export async function pollRankedMatchmakingQueue(): Promise<RankedQueueStatus> {
  const { playerId, token } = await resolveAuthSession();
  const res = await fetch('/api/matchmaking/ranked/status', {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });
  if (!res.ok) return { status: 'idle' };
  const data = (await res.json()) as {
    status?: string;
    waitedSeconds?: number;
    currentTolerance?: number | null;
    queueSize?: number;
    openRankedRooms?: number;
    room?: RawServerRoomSession;
  };
  if (data.status === 'matched' && data.room) {
    return {
      status: 'matched',
      room: toClientRoomSession(data.room, playerId),
      playerId,
    };
  }
  if (data.status === 'waiting') {
    return {
      status: 'waiting',
      waitedSeconds: data.waitedSeconds ?? 0,
      currentTolerance: data.currentTolerance ?? null,
      queueSize: data.queueSize ?? 1,
      openRankedRooms: data.openRankedRooms ?? 0,
    };
  }
  return { status: 'idle' };
}

export async function leaveRankedMatchmakingQueue(): Promise<void> {
  try {
    const { token } = await resolveAuthSession();
    await fetch('/api/matchmaking/ranked/leave', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
  } catch {
    // ignore cleanup errors
  }
}

export async function joinRoomWithCode(
  rawCode: string,
  opts?: { spectate?: boolean; allowSpectate?: boolean },
): Promise<{
  session?: RoomSession;
  playerId?: string;
  joinedAs?: 'player' | 'spectator';
  error?: string;
}> {
  const trimmed = rawCode.trim().toUpperCase();
  if (/[^A-Z0-9]/.test(trimmed)) {
    return { error: 'Mã phòng không được chứa ký tự đặc biệt.' };
  }
  const code = sanitizeRoomCode(trimmed);
  if (code.length < 4 || code.length > 6) {
    return { error: 'Mã phòng cần từ 4–6 ký tự chữ hoặc số.' };
  }
  try {
    const { playerId, token } = await resolveAuthSession();
    const hasBody =
      opts?.spectate !== undefined || opts?.allowSpectate !== undefined;
    const res = await fetch(`/api/rooms/${encodeURIComponent(code)}/join`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(hasBody
        ? {
            body: JSON.stringify({
              ...(opts?.spectate !== undefined ? { spectate: opts.spectate } : {}),
              ...(opts?.allowSpectate !== undefined
                ? { allowSpectate: opts.allowSpectate }
                : {}),
            }),
          }
        : {}),
    });
    const data = (await res.json()) as {
      room?: RawServerRoomSession;
      joinedAs?: 'player' | 'spectator';
      error?: string;
    };
    if (!res.ok || !data.room) {
      return { error: data.error || 'Không thể tham gia phòng.' };
    }
    const session = toClientRoomSession(data.room, playerId);
    return {
      session,
      playerId,
      joinedAs: data.joinedAs ?? (session.isSpectator ? 'spectator' : 'player'),
    };
  } catch {
    return { error: 'Không thể kết nối máy chủ.' };
  }
}

export interface RoomSyncPayload {
  room: RawServerRoomSession;
  matchId?: string;
  answerChoice?: AnswerChoicePrompt;
  lobbyChat?: LobbyChatMessage[];
  matchState: MatchState;
  grabTargetingActorId: string | null;
  grabBeatdown: GrabBeatdownInfo | null;
  messages?: string[];
  sounds?: ServerSoundCue[];
}

export interface RoomSocketCallbacks {
  onSync: (payload: RoomSyncPayload, localPlayerId: string) => void;
  onLobbyChat?: (message: LobbyChatMessage) => void;
  onChatHistory?: (messages: LobbyChatMessage[]) => void;
  onTyping: (playerId: string, text: string) => void;
  onToasts: (messages: string[]) => void;
  onError: (message: string) => void;
}

export class RoomSocketClient {
  private ws: WebSocket | null = null;
  private closedExplicitly = false;
  private reconnectAttempt = 0;
  private reconnectTimer: number | null = null;
  private replayOnReconnect = false;
  private receivedRoomSync = false;
  private pingTimer: number | null = null;
  private avatarCache = new Map<string, string>();
  private localPlayerId = '';
  private roomCode: string;
  private profile: {
    name: string;
    avatarDataUrl: string | null;
    elo?: number;
    rankedGames?: number;
  };
  private spectate: boolean;
  private resumeMatchId: string | undefined;
  private callbacks: RoomSocketCallbacks;

  constructor(
    roomCode: string,
    profile: {
      name: string;
      avatarDataUrl: string | null;
      elo?: number;
      rankedGames?: number;
    },
    callbacks: RoomSocketCallbacks,
    opts?: { spectate?: boolean; resumeMatchId?: string },
  ) {
    this.roomCode = roomCode;
    this.profile = profile;
    this.spectate = Boolean(opts?.spectate);
    this.resumeMatchId = opts?.resumeMatchId;
    this.callbacks = callbacks;
    this.connect();
  }

  private hydratePlayerAvatar<T extends { skinCensored?: boolean; avatarDataUrl?: string | null; avatarHash?: string | null }>(
    player: T,
  ): T {
    if (player.skinCensored) {
      return { ...player, avatarDataUrl: null, avatarHash: null };
    }
    if (typeof player.avatarDataUrl === 'string' && player.avatarDataUrl.startsWith('data:')) {
      return player;
    }
    const hash = typeof player.avatarHash === 'string' ? player.avatarHash : null;
    if (!hash) {
      return { ...player, avatarDataUrl: player.avatarDataUrl ?? null };
    }
    const cached = this.avatarCache.get(hash);
    return {
      ...player,
      avatarDataUrl: cached ?? `/api/avatars/${hash}`,
    };
  }

  private hydrateSyncPayload(payload: RoomSyncPayload): RoomSyncPayload {
    return {
      ...payload,
      room: {
        ...payload.room,
        players: payload.room.players.map((p) => this.hydratePlayerAvatar(p)),
        spectators: payload.room.spectators ?? [],
      },
      matchState: {
        ...payload.matchState,
        players: payload.matchState.players.map((p) => this.hydratePlayerAvatar(p)),
      },
    };
  }

  private async connect(): Promise<void> {
    if (this.closedExplicitly) return;
    try {
      const { playerId, token } = await resolveAuthSession();
      if (this.closedExplicitly) return;
      this.localPlayerId = playerId;

      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
      this.ws = ws;
      this.receivedRoomSync = false;

      ws.onopen = () => {
        if (this.closedExplicitly || this.ws !== ws) return;
        this.reconnectAttempt = 0;
        ws.send(
          JSON.stringify({
            type: 'auth',
            token,
            roomCode: this.roomCode,
            spectate: this.spectate,
            resumeMatchId: this.resumeMatchId,
            profile: {
              name: sanitizeUsername(this.profile.name),
              avatarDataUrl: this.profile.avatarDataUrl,
              ...(this.profile.elo !== undefined ? { elo: this.profile.elo } : {}),
              ...(this.profile.rankedGames !== undefined
                ? { rankedGames: this.profile.rankedGames }
                : {}),
            },
          }),
        );
        if (this.pingTimer !== null) window.clearInterval(this.pingTimer);
        this.pingTimer = window.setInterval(() => {
          if (this.ws?.readyState === WebSocket.OPEN) {
            this.ws.send(JSON.stringify({ type: 'ping' }));
          }
        }, 15000);
      };

      ws.onmessage = (evt) => {
        if (this.closedExplicitly || this.ws !== ws || typeof evt.data !== 'string') return;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(evt.data) as Record<string, unknown>;
        } catch {
          return;
        }
        if (msg.type === 'room:avatars') {
          if (msg.avatars && typeof msg.avatars === 'object') {
            for (const [hash, url] of Object.entries(msg.avatars as Record<string, unknown>)) {
              if (typeof hash === 'string' && typeof url === 'string' && url.startsWith('data:image/')) {
                this.avatarCache.set(hash, url);
              }
            }
          }
        } else if (msg.type === 'sync') {
          const payload = this.hydrateSyncPayload(msg as unknown as RoomSyncPayload);
          this.receivedRoomSync = true;
          this.resumeMatchId = undefined;
          this.callbacks.onSync(payload, this.localPlayerId);
          if (this.replayOnReconnect) {
            this.replayOnReconnect = false;
            if (payload.matchState.phase === 'victory') this.playAgain();
          }
        } else if (msg.type === 'room:chat_history' && Array.isArray(msg.messages)) {
          this.callbacks.onChatHistory?.(msg.messages as LobbyChatMessage[]);
        } else if (msg.type === 'lobby:chat') {
          if (msg.message && typeof msg.message === 'object') {
            this.callbacks.onLobbyChat?.(msg.message as LobbyChatMessage);
          }
        } else if (msg.type === 'typing') {
          if (typeof msg.playerId === 'string' && typeof msg.text === 'string') {
            this.callbacks.onTyping(msg.playerId, msg.text);
          }
        } else if (msg.type === 'toast' && Array.isArray(msg.messages)) {
          this.callbacks.onToasts(msg.messages.filter((m): m is string => typeof m === 'string'));
        } else if (msg.type === 'error' && typeof msg.error === 'string') {
          this.callbacks.onError(msg.error);
        }
      };

      ws.onclose = (evt) => {
        if (this.closedExplicitly || this.ws !== ws) return;
        if (this.pingTimer !== null) {
          window.clearInterval(this.pingTimer);
          this.pingTimer = null;
        }
        this.ws = null;
        if (evt.code === 4003 || evt.code === 4004 || evt.code === 4009) {
          this.callbacks.onError(evt.reason || 'Mất kết nối khỏi phòng.');
          return;
        }
        const delay = Math.min(5000, 450 * Math.pow(1.6, this.reconnectAttempt));
        this.reconnectAttempt += 1;
        this.reconnectTimer = window.setTimeout(() => {
          this.connect();
        }, delay);
      };
    } catch {
      if (!this.closedExplicitly) {
        this.reconnectTimer = window.setTimeout(() => this.connect(), 1500);
      }
    }
  }

  private send(payload: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  updateProfile(patch: { name?: string; avatarDataUrl?: string | null }): void {
    this.profile = {
      ...this.profile,
      name: patch.name !== undefined ? patch.name : this.profile.name,
      avatarDataUrl:
        patch.avatarDataUrl !== undefined ? patch.avatarDataUrl : this.profile.avatarDataUrl,
    };
    this.send({ type: 'room:update_profile', ...patch });
  }

  renameRoom(name: string): void {
    this.send({ type: 'room:rename', name });
  }

  updateConfig(
    cfg: Partial<RoomConfigOverrides> & {
      isPublic?: boolean;
    },
  ): void {
    this.send({ type: 'room:update_config', ...cfg });
  }

  sendLobbyChat(text: string): void {
    this.send({ type: 'lobby:chat', text });
  }

  toggleMutePlayer(targetId: string, muted?: boolean): void {
    this.send({
      type: 'room:toggle_mute',
      targetId,
      ...(muted !== undefined ? { muted } : {}),
    });
  }

  toggleCensorSkin(targetId: string, censored?: boolean): void {
    this.send({
      type: 'room:toggle_censor_skin',
      targetId,
      ...(censored !== undefined ? { censored } : {}),
    });
  }

  kickPlayer(targetId: string): void {
    this.send({ type: 'room:kick_player', targetId });
  }

  joinAsPlayer(): void {
    this.spectate = false;
    this.send({ type: 'room:join_as_player' });
  }

  startMatch(): void {
    this.send({ type: 'match:start' });
  }

  playAgain(): void {
    if (this.receivedRoomSync && this.ws?.readyState === WebSocket.OPEN) {
      this.send({ type: 'match:play_again' });
    } else if (!this.closedExplicitly) {
      this.replayOnReconnect = true;
    }
  }

  backToLobby(): void {
    this.send({ type: 'match:back_to_lobby' });
  }

  sendTyping(text: string): void {
    this.send({ type: 'match:typing', text });
  }

  submitAnswer(answer: string): void {
    this.send({ type: 'match:submit_answer', answer });
  }

  chooseAnswer(promptId: string, option: number): void {
    this.send({ type: 'match:choose_answer', promptId, option });
  }

  skipTurn(): void {
    this.send({ type: 'match:skip_turn' });
  }

  useInk(targetId: string): void {
    this.send({ type: 'match:use_ink', targetId });
  }

  activateGrab(): void {
    this.send({ type: 'match:activate_grab' });
  }

  cancelGrab(): void {
    this.send({ type: 'match:cancel_grab' });
  }

  selectGrabTarget(targetId: string): void {
    this.send({ type: 'match:select_grab_target', targetId });
  }

  reportEarlyTypePenalty(): void {
    this.send({ type: 'match:early_type_penalty' });
  }

  leave(): void {
    this.disconnect(true);
  }

  disconnect(leaveRoom = false): void {
    if (this.closedExplicitly) return;
    this.closedExplicitly = true;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (leaveRoom) this.send({ type: 'room:leave' });
    try {
      this.ws?.close(1000, leaveRoom ? 'Left room' : 'Disconnected');
    } catch {
      // ignore
    }
    this.ws = null;
  }
}
