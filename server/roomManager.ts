import crypto from 'node:crypto';
import type { WebSocket } from 'ws';
import {
  DEFAULT_INK_STYLE_ID,
  DEFAULT_LOADOUT,
  getEquippedGrabStyle,
  sanitizeLoadout,
  type CosmeticLoadout,
  type GrabStyleId,
} from '../src/config/cosmetics.ts';
import {
  DEFAULT_GAME_CONFIG,
  DEFAULT_ROOM_OVERRIDES,
  MAX_ROOM_NAME_LENGTH,
  resolveGameConfig,
  type QuestionPackId,
  type ResolvedConfig,
  type RoomConfigOverrides,
} from '../src/config/gameConfig.ts';
import {
  BASELINE_ELO,
  calculateRankedMatchElo,
  clampElo,
  type EloChangeResult,
} from '../src/engine/elo.ts';
import type {
  AnswerChoicePrompt,
  LobbyChatMessage,
  MatchState,
  PlayerSetup,
  QuestionAnswer,
  QuestionEntry,
  SpectatorSetup,
} from '../src/engine/gameTypes.ts';
import { getRarityStyle, isValidGrabTarget } from '../src/engine/gameLogic.ts';
import { AchievementBuffer, answerAchievementUpdates } from './achievements.ts';
import { BOT_PROFILES, BotMatchController, type BotAction, type BotProfile } from './bots.ts';
import {
  activateGrabAbility,
  addLateJoinerAtFloorOne,
  advanceToNextFloor,
  completeGrabBeatdown,
  computeTurnDuration,
  createInitialMatch,
  eliminateDisconnectedPlayer,
  enterFloorEnd,
  finishBurnAndPassPot,
  finishPotPass,
  sanitizeMatchStateForClient,
  submitAnswerAction,
  triggerTimeoutBurn,
  useInkAbility,
  useSkipTurnAbility,
} from './gameEngine.ts';
import { sanitizeAvatarDataUrl as validateAvatarDataUrl } from './lib/avatar.ts';
import { AvatarStore } from './lib/avatarStore.ts';
import { cleanDisplayName } from './lib/textSafety.ts';
import { SERVER_QUESTION_PACK_IDS } from './questionBank.ts';
import {
  InMemoryUserRepository,
  type RankedMatchOutcomeParticipant,
  type UserRepository,
} from './db/userRepository.ts';
import { createRedisStore, type RedisStore } from './redis.ts';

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

export const MAX_SPECTATORS_PER_ROOM = 24;
export const REPLAY_HOST_GRACE_MS = 12_000;
const BOT_LOBBY_TICK_MS = 4_000;
const BOT_LOBBY_LIFETIME_MS = 60_000;
const BOT_AUTO_START_MS = 12_000;

const POOL = {
  vnFirst: ['minh', 'nam', 'huy', 'linh', 'vy', 'khanh', 'dat', 'long', 'nhi', 'duy', 'tuan', 'trinh', 'phuc', 'an'],
  vnLast: ['nguyen', 'tran', 'le', 'pham', 'hoang', 'vu', 'dang', 'bui', 'do'],
  enNames: ['alex', 'leo', 'lucas', 'mia', 'chloe', 'ryan', 'kevin', 'ethan', 'jenny', 'sam', 'david', 'luna'],
  gamerTags: ['shadow', 'rex', 'ace', 'kuro', 'zero', 'nova', 'fox', 'ghost', 'zen', 'kai', 'milo', 'sky'],
  prefixes: ['it_', 'im', 'not', 'real_', 'just', 'mr', 'dz_', 'be_'],
  suffixes: ['98', '99', '2k', '2k2', '2k4', '2k5', '_vn', 'dz', 'cute', 'pro', '_01', 'ne', 'x'],
  separators: ['', '', '_', '.'], // weighted toward no separator

  roomIntents: [
    'vào lẹ ae', '1 ván nghỉ', 'solo vui vẻ', 'ai chơi ko', 'vào đi thiếu 1',
    'test game tí', 'người mới tập chơi', 'nhanh gọn lẹ', 'chơi giải trí',
    'làm vài ván', 'rảnh vào chơi', 'ai rảnh ko', 'vào luôn khỏi chờ',
    'chơi tới sáng', 'giải trí cuối ngày', 'vào giao lưu', 'ai solo ko',
    'thiếu người nè', '1 slot cuối', 'vào lẹ kẻo full', 'tìm đối thủ',
    'chơi nhẹ nhàng', 'vui là chính', 'ai onl vào lẹ', 'tập sự thôi nha',
    'mới tải game', 'thử sức tí', 'vào chiến đi ae', 'còn slot nè',
    'đang rảnh', 'kiếm kèo thơm', 'giao hữu nhẹ', '1 trận thôi',

    'kéo rank', 'try hard', 'cấm afk', 'biết chơi hãy vào', 'leo tháp tốc độ',
    'win streak', 'cao thủ vào đây', 'ko nhận gà', 'đánh nhanh thắng nhanh',
    'full tốc lực', 'gặp là chiến', 'ai tự tin vào',

    'join fast', '1v1 chill', 'anyone?', 'quick match', 'newbie here',
    'for fun', 'fast game', 'ez game', 'noobs welcome', 'just chilling',
    'come play', 'need 1 more', 'lets go', 'practice room', 'speedrun',
    'casual play', 'tryhard only', 'chill vibe', 'go go go', 'test room'
  ],
  roomPrefixes: ['', '', '', '[VN] ', 'chill - ', '24/7 ', 'auto start '],
  roomSuffixes: ['', '', '', '!!', ' :))', ' pls', ' (no afk)', ' nhe']
};

const pick = (arr: typeof POOL[keyof typeof POOL]) => arr[Math.floor(Math.random() * arr.length)];
const chance = (prob: number) => Math.random() < prob;
const capitalize = (str: string) => str.charAt(0).toUpperCase() + str.slice(1);

function generateBotName() {
  const style = Math.random();
  const sep = pick(POOL.separators);
  let name = '';

  if (style < 0.40) {
    // 1. Vietnamese casual (e.g., "minhanh99", "Hoàng Nam", "tuan_le")
    const first = pick(POOL.vnFirst);
    const second = chance(0.5) ? pick(POOL.vnFirst) : pick(POOL.vnLast);

    if (chance(0.35)) {
      // Looks like a real display name: "Hoàng Nam"
      return `${capitalize(second)} ${capitalize(first)}`;
    }
    name = `${first}${sep}${second}`;
  } else if (style < 0.70) {
    // 2. Pure English or Gamer Tag (e.g., "alex_01", "Kuro", "justmia")
    const base = chance(0.6) ? pick(POOL.enNames) : pick(POOL.gamerTags);
    name = chance(0.25) ? `${pick(POOL.prefixes)}${base}` : base;
  } else {
    // 3. Mixed VN + EN (very common in VN gaming, e.g., "kevin.nguyen", "Minh Leo")
    const en = pick(POOL.enNames);
    const vn = chance(0.5) ? pick(POOL.vnLast) : pick(POOL.vnFirst);

    if (chance(0.3)) {
      return `${capitalize(en)} ${capitalize(vn)}`;
    }
    name = chance(0.5) ? `${en}${sep}${vn}` : `${vn}${sep}${en}`;
  }

  // Add realistic suffix (birth year, _vn, etc.) 55% of the time
  if (chance(0.55)) {
    name += pick(POOL.suffixes);
  }

  // Randomize casing to mimic lazy mobile typing vs proper capitalization
  if (chance(0.35)) name = capitalize(name);

  return name;
}

function generateRoomName(hostName = '') {
  // 20% chance to use default "Phòng của [Host]" pattern
  if (hostName && chance(0.20)) {
    const templates = [`Phòng của ${hostName}`, `${hostName}'s room`, `team ${hostName}`];
    return pick(templates);
  }

  const core = pick(POOL.roomIntents);
  const prefix = pick(POOL.roomPrefixes);
  const suffix = pick(POOL.roomSuffixes);

  let room = `${prefix}${core}${suffix}`;
  return chance(0.25) ? capitalize(room) : room;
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
  canSpectate: boolean;
  spectatorCount: number;
  climbers: PlayerSetup[];
}

export interface RoomSessionState {
  code: string;
  name: string;
  hostId: string;
  hostName: string;
  isPublic: boolean;
  isRanked: boolean;
  autoStarts?: boolean;
  autoStartInMs?: number;
  players: PlayerSetup[];
  spectators: SpectatorSetup[];
  config: RoomConfigOverrides;
}

export interface ServerSoundCue {
  kind: 'correct' | 'wrong' | 'burn' | 'floor' | 'skip' | 'inkThrow' | 'grabStart' | 'grabKnock' | 'victory';
  rarity?: number;
}

interface ServerRoomPlayer extends CosmeticLoadout {
  id: string;
  name: string;
  color: string;
  avatarDataUrl: string | null;
  avatarHash: string | null;
  muted: boolean;
  skinCensored: boolean;
  isGuest: boolean;
  botProfile?: BotProfile;
  elo?: number;
  rankedGames?: number;
  connected: boolean;
  pendingJoin?: boolean;
  socket: WebSocket | null;
  disconnectTimer: NodeJS.Timeout | null;
  lastTypingAt: number;
  lastAnswerAt: number;
  lastChatAt: number;
}

interface ServerRoomSpectator {
  id: string;
  name: string;
  isGuest: boolean;
  connected: boolean;
  pendingJoin?: boolean;
  socket: WebSocket | null;
  disconnectTimer: NodeJS.Timeout | null;
  lastChatAt: number;
}

interface ServerGrabBeatdown {
  actorId: string;
  targetId: string;
  expiresAt: number;
  styleId: GrabStyleId;
}

interface PendingAnswerChoice {
  id: string;
  playerId: string;
  question: QuestionEntry;
  rawInput: string;
  answers: QuestionAnswer[];
  confidence: number;
}

const answerLabelOrder = new Intl.Collator('vi');

interface BotRoomState {
  controller: BotMatchController;
  expiresAt: number | null;
  nextProfile: number;
  startAt: number | null;
  startTimer: NodeJS.Timeout | null;
}

interface ServerRoom {
  code: string;
  name: string;
  hostId: string;
  hostName: string;
  isPublic: boolean;
  isRanked: boolean;
  eloAppliedForMatch: boolean;
  disconnectedEarlyIds: Set<string>;
  config: RoomConfigOverrides;
  players: Map<string, ServerRoomPlayer>;
  spectators: Map<string, ServerRoomSpectator>;
  kickedPlayerIds: Set<string>;
  lobbyChat: LobbyChatMessage[];
  earlyTypingPlayers: Set<string>;
  matchId: string | null;
  matchState: MatchState;
  pendingAnswerChoice: PendingAnswerChoice | null;
  pendingResults: Map<string, MatchState>;
  waitingForNextLobby: Set<string>;
  hostReturnTimer: NodeJS.Timeout | null;
  grabTargetingActorId: string | null;
  grabTargetingExpiresAt: number | null;
  grabBeatdown: ServerGrabBeatdown | null;
  lastSimAt: number;
  lastTickBroadcastAt: number;
  emptyCleanupTimer: NodeJS.Timeout | null;
  bots?: BotRoomState;
}

interface RankedQueueEntry {
  playerId: string;
  name: string;
  avatarDataUrl: string | null;
  elo: number;
  rankedGames: number;
  enqueuedAt: number;
  lastPolledAt: number;
  matchedRoomCode: string | null;
}

export type RankedQueuePollResult =
  | {
    status: 'waiting';
    waitedSeconds: number;
    currentTolerance: number | null;
    queueSize: number;
    openRankedRooms: number;
  }
  | {
    status: 'matched';
    room: RoomSessionState;
  }
  | {
    status: 'idle';
  };

export function sanitizeUsername(raw: unknown): string {
  return cleanDisplayName(raw, 24) ?? 'Người leo';
}

export function sanitizeAvatarDataUrl(raw: unknown): string | null {
  const safe = validateAvatarDataUrl(raw);
  return safe || null;
}

export function sanitizeRoomCode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 6);
}

export function isValidRoomCodeFormat(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim().toUpperCase();
  return /^[A-Z0-9]{4,6}$/.test(trimmed);
}

function createLobbyStageState(isRanked = false): MatchState {
  return {
    phase: 'lobby',
    floor: 1,
    cutStep: 0,
    players: [],
    activePlayerIndex: 0,
    previousHolderIndex: null,
    currentQuestion: null,
    usedQuestionIds: [],
    claimedAnswers: [],
    floorDuration: 45,
    floorTimeRemaining: 45,
    requiredAnswers: 5,
    floorBaseTurnTimer: 15,
    accumulatedTurnReduction: 0,
    turnDuration: 15,
    turnTimeRemaining: 15,
    earlyTypePenalized: false,
    phaseDelayRemainingMs: 0,
    playersLostHealthThisFloor: [],
    rushedArmed: false,
    rushedOverload: false,
    isRanked,
    lastFloorEndReason: null,
    lastResolutionBanner: null,
    winnerId: null,
    lastEffect: null,
    lastAnswerSpeech: null,
  };
}

function pickUnusedColor(players: Map<string, ServerRoomPlayer>, fallbackIdx: number): string {
  const used = new Set<string>();
  for (const p of players.values()) {
    used.add(p.color.toLowerCase());
  }
  for (const c of PLAYER_COLORS) {
    if (!used.has(c.toLowerCase())) return c;
  }
  return PLAYER_COLORS[fallbackIdx % PLAYER_COLORS.length];
}

function generateRoomCode(existing: Map<string, ServerRoom>): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let attempt = 0; attempt < 24; attempt++) {
    let out = '';
    const bytes = crypto.randomBytes(6);
    for (let i = 0; i < 6; i++) {
      out += chars[bytes[i] % chars.length];
    }
    if (!existing.has(out)) return out;
  }
  return crypto.randomBytes(3).toString('hex').toUpperCase();
}

function serializeRoomSession(room: ServerRoom, opts?: { slimAvatars?: boolean }): RoomSessionState {
  const players: PlayerSetup[] = [];
  for (const p of room.players.values()) {
    const slimAvatarUrl =
      p.skinCensored || !p.avatarHash ? null : `/api/avatars/${p.avatarHash}`;
    players.push({
      id: p.id,
      name: p.name,
      color: p.color,
      isGuest: p.isGuest,
      elo: p.elo,
      rankedGames: p.rankedGames,
      avatarDataUrl: p.skinCensored
        ? null
        : opts?.slimAvatars
          ? slimAvatarUrl
          : p.avatarDataUrl,
      avatarHash: p.skinCensored ? null : p.avatarHash,
      muted: p.muted,
      skinCensored: p.skinCensored,
      connected: p.connected,
      awaitingReplay: room.pendingResults.has(p.id),
      waitingForNextMatch: room.waitingForNextLobby.has(p.id),
      equippedTorsoId: p.equippedTorsoId,
      equippedHeadId: p.equippedHeadId,
    });
  }
  const spectators: SpectatorSetup[] = [];
  for (const s of room.spectators.values()) {
    spectators.push({
      id: s.id,
      name: s.name,
      isGuest: s.isGuest,
    });
  }
  return {
    code: room.code,
    name: room.name,
    hostId: room.hostId,
    hostName: room.hostName,
    isPublic: room.isPublic,
    isRanked: room.isRanked,
    ...(room.bots ? { autoStarts: true } : {}),
    ...(room.matchState.phase === 'lobby' && room.bots?.startAt != null
      ? { autoStartInMs: Math.max(0, room.bots.startAt - Date.now()) }
      : {}),
    players,
    spectators,
    config: {
      ...room.config,
      abilityCosts: { ...room.config.abilityCosts },
      questionPacks: [...room.config.questionPacks],
    },
  };
}

function isLiveMatch({ phase }: MatchState): boolean {
  return phase !== 'home' && phase !== 'lobby' && phase !== 'victory';
}

function hasHumanPlayer(room: ServerRoom, connectedOnly = false): boolean {
  for (const player of room.players.values()) {
    if (!player.botProfile && (!connectedOnly || player.connected)) return true;
  }
  return false;
}

function isPubliclyListed(room: ServerRoom): boolean {
  return room.isPublic && !room.isRanked && room.players.size > 0 && room.matchState.phase !== 'victory';
}

function isPublicRoomJoinable(room: ServerRoom): boolean {
  if (room.players.size >= room.config.maxPlayers) return false;
  if (room.matchState.phase === 'lobby') return true;
  // Recently begun public unranked rooms at Floor/Round 1 allow late joins!
  return (
    room.isPublic &&
    !room.isRanked &&
    room.matchState.floor === 1 &&
    room.matchState.phase !== 'victory' &&
    room.matchState.phase !== 'home'
  );
}

function serializePublicListing(room: ServerRoom): PublicRoomListing {
  const climbers: PlayerSetup[] = [];
  for (const p of room.players.values()) {
    const slimAvatarUrl =
      p.skinCensored || !p.avatarHash ? null : `/api/avatars/${p.avatarHash}`;
    climbers.push({
      id: p.id,
      name: p.name,
      color: p.color,
      isGuest: p.isGuest,
      elo: p.elo,
      avatarDataUrl: slimAvatarUrl,
      avatarHash: p.skinCensored ? null : p.avatarHash,
      muted: p.muted,
      skinCensored: p.skinCensored,
      equippedTorsoId: p.equippedTorsoId,
      equippedHeadId: p.equippedHeadId,
    });
  }
  return {
    code: room.code,
    name: room.name,
    hostName: room.hostName,
    maxPlayers: room.config.maxPlayers,
    powerUpsEnabled: room.config.powerUpsEnabled,
    questionPacks: [...room.config.questionPacks],
    status: room.matchState.phase === 'lobby' ? 'waiting' : 'in_progress',
    floor: room.matchState.floor,
    isRanked: room.isRanked,
    canJoin: isPublicRoomJoinable(room),
    canSpectate: !room.isRanked && room.players.size > 0 && room.spectators.size < MAX_SPECTATORS_PER_ROOM,
    spectatorCount: room.spectators.size,
    climbers,
  };
}

function getRankedEloWindow(waitedSeconds: number): number {
  if (waitedSeconds < 6) return 300;
  if (waitedSeconds < 14) return 600;
  if (waitedSeconds < 22) return 1200;
  return Number.POSITIVE_INFINITY;
}

export interface RoomDirectorySnapshot {
  code: string;
  isPublic: boolean;
  isRanked: boolean;
  canJoin: boolean;
  playerCount: number;
  maxPlayers: number;
  listing: PublicRoomListing | null;
}

export interface RoomManagerDeps {
  userRepository?: UserRepository;
  redisStore?: RedisStore;
  avatarStore?: AvatarStore;
  maxRooms?: number;
  onRoomUpsert?: (snapshot: RoomDirectorySnapshot) => void;
  onRoomDelete?: (code: string) => void;
}

export class RoomManager {
  private rooms = new Map<string, ServerRoom>();
  private socketIndex = new Map<WebSocket, { roomCode: string; playerId: string }>();
  private userEloStore = new Map<string, { elo: number; rankedGames: number }>();
  private userCosmeticStore = new Map<string, CosmeticLoadout>();
  private rankedQueue = new Map<string, RankedQueueEntry>();
  private rankedMatchTimer: NodeJS.Timeout | null = null;
  private activeSimCodes = new Set<string>();
  private simTickTimer: NodeJS.Timeout | null = null;
  private botLobbyTimer: NodeJS.Timeout | null = null;
  private botRooms = new Set<ServerRoom>();
  private userRepository: UserRepository;
  private redisStore: RedisStore;
  readonly avatarStore: AvatarStore;
  readonly maxRooms: number;
  private onRoomUpsert?: (snapshot: RoomDirectorySnapshot) => void;
  private onRoomDelete?: (code: string) => void;
  private pendingPersistence = new Set<Promise<void>>();
  private achievementBuffer: AchievementBuffer;

  constructor(deps?: RoomManagerDeps) {
    this.userRepository = deps?.userRepository ?? new InMemoryUserRepository();
    this.achievementBuffer = new AchievementBuffer((updates) => this.userRepository.recordAchievementProgress(updates));
    this.redisStore = deps?.redisStore ?? createRedisStore();
    this.avatarStore = deps?.avatarStore ?? new AvatarStore({ redisStore: this.redisStore });
    const envMaxRooms = Number(process.env.MAX_ROOMS_PER_WORKER);
    this.maxRooms =
      typeof deps?.maxRooms === 'number' && deps.maxRooms > 0
        ? deps.maxRooms
        : Number.isInteger(envMaxRooms) && envMaxRooms > 0
          ? envMaxRooms
          : 500;
    this.onRoomUpsert = deps?.onRoomUpsert;
    this.onRoomDelete = deps?.onRoomDelete;
    this.rankedMatchTimer = setInterval(() => {
      this.processRankedQueue();
    }, 1000);
    this.rankedMatchTimer.unref?.();
  }

  hasRoom(rawCode: string): boolean {
    return this.rooms.has(sanitizeRoomCode(rawCode));
  }

  getRoomCount(): number {
    return this.rooms.size;
  }

  isAtRoomCapacity(): boolean {
    return this.rooms.size >= this.maxRooms;
  }

  listRoomSnapshots(): RoomDirectorySnapshot[] {
    const out: RoomDirectorySnapshot[] = [];
    for (const room of this.rooms.values()) {
      out.push(this.buildRoomSnapshot(room));
    }
    return out;
  }

  private buildRoomSnapshot(room: ServerRoom): RoomDirectorySnapshot {
    const canJoin = isPublicRoomJoinable(room);
    return {
      code: room.code,
      isPublic: room.isPublic,
      isRanked: room.isRanked,
      canJoin,
      playerCount: room.players.size,
      maxPlayers: room.config.maxPlayers,
      listing: isPubliclyListed(room) ? serializePublicListing(room) : null,
    };
  }

  private notifyRoomDirectory(room: ServerRoom): void {
    this.onRoomUpsert?.(this.buildRoomSnapshot(room));
  }

  private registerPlayerAvatar(raw: unknown): { avatarDataUrl: string | null; avatarHash: string | null } {
    const safeUrl = sanitizeAvatarDataUrl(raw);
    if (!safeUrl) return { avatarDataUrl: null, avatarHash: null };
    const registered = this.avatarStore.register(safeUrl);
    if (!registered) return { avatarDataUrl: null, avatarHash: null };
    return { avatarDataUrl: registered.dataUrl, avatarHash: registered.hash };
  }

  async preloadPlayerStats(playerId: string, isGuest: boolean): Promise<void> {
    if (isGuest) return;
    const authStats = await this.userRepository.getAuthoritativeStats(playerId);
    this.userCosmeticStore.set(playerId, sanitizeLoadout(authStats));
    const cached = await this.redisStore.getCachedElo(playerId);
    if (cached) {
      this.userEloStore.set(playerId, cached);
      return;
    }
    const eloStats = { elo: authStats.elo, rankedGames: authStats.rankedGames };
    this.userEloStore.set(playerId, eloStats);
    await this.redisStore.setCachedElo(playerId, eloStats);
  }

  // Only called with a repository result or from the private worker IPC channel.
  updatePlayerCosmetics(playerId: string, loadout: Record<keyof CosmeticLoadout, unknown>): void {
    const safeLoadout = sanitizeLoadout(loadout);
    this.userCosmeticStore.set(playerId, safeLoadout);
    for (const room of this.rooms.values()) {
      const rp = room.players.get(playerId);
      if (!rp || rp.isGuest) continue;
      Object.assign(rp, safeLoadout);
      const live = room.matchState.players.find((p) => p.id === playerId);
      if (live) Object.assign(live, safeLoadout);
      this.notifyRoomDirectory(room);
      this.broadcastSync(room);
    }
  }

  private resolveCosmetics(
    playerId: string,
    isGuest: boolean,
  ): Readonly<CosmeticLoadout> {
    return (isGuest ? undefined : this.userCosmeticStore.get(playerId)) ?? DEFAULT_LOADOUT;
  }

  async flushPendingPersistence(): Promise<void> {
    await Promise.allSettled([...this.pendingPersistence, this.achievementBuffer.flush()]);
  }

  dispose(): void {
    if (this.botLobbyTimer) {
      clearInterval(this.botLobbyTimer);
      this.botLobbyTimer = null;
    }
    if (this.rankedMatchTimer) {
      clearInterval(this.rankedMatchTimer);
      this.rankedMatchTimer = null;
    }
    if (this.simTickTimer) {
      clearInterval(this.simTickTimer);
      this.simTickTimer = null;
    }
    this.activeSimCodes.clear();
    for (const room of this.rooms.values()) {
      this.clearBotAutoStart(room);
      this.clearHostReturnTimer(room);
      if (room.emptyCleanupTimer) {
        clearTimeout(room.emptyCleanupTimer);
        room.emptyCleanupTimer = null;
      }
      for (const p of room.players.values()) {
        if (p.disconnectTimer) {
          clearTimeout(p.disconnectTimer);
          p.disconnectTimer = null;
        }
      }
      for (const s of room.spectators.values()) {
        if (s.disconnectTimer) {
          clearTimeout(s.disconnectTimer);
          s.disconnectTimer = null;
        }
      }
    }
  }

  private resolveRankedStats(
    playerId: string,
    isGuest: boolean,
  ): { elo?: number; rankedGames?: number } {
    if (isGuest) return {};
    const existing = this.userEloStore.get(playerId);
    if (existing) {
      return { elo: existing.elo, rankedGames: existing.rankedGames };
    }
    const seeded = {
      elo: BASELINE_ELO,
      rankedGames: 0,
    };
    this.userEloStore.set(playerId, seeded);
    return seeded;
  }

  private getRoomAvgElo(room: ServerRoom): number {
    let sum = 0;
    let count = 0;
    for (const p of room.players.values()) {
      if (!p.isGuest) {
        sum += clampElo(p.elo ?? BASELINE_ELO);
        count += 1;
      }
    }
    return count > 0 ? Math.round(sum / count) : BASELINE_ELO;
  }

  listPublicRooms(): PublicRoomListing[] {
    const out: PublicRoomListing[] = [];
    for (const room of this.rooms.values()) {
      if (!isPubliclyListed(room)) continue;
      out.push(serializePublicListing(room));
    }
    return out;
  }

  createRoom(
    hostId: string,
    profile: { name?: unknown; avatarDataUrl?: unknown; elo?: unknown; rankedGames?: unknown },
    opts?: { name?: unknown; isPublic?: unknown; isRanked?: unknown; isGuest?: boolean },
  ): RoomSessionState {
    const room = this.buildRoom(hostId, profile, opts);
    // Expire unjoined rooms after 45s if host never opens WebSocket.
    room.emptyCleanupTimer = setTimeout(() => {
      if (this.rooms.get(room.code) === room && this.countConnected(room) === 0) {
        this.destroyRoom(room);
      }
    }, 45000);
    room.emptyCleanupTimer.unref?.();
    this.rooms.set(room.code, room);
    this.notifyRoomDirectory(room);
    return serializeRoomSession(room);
  }

  private buildRoom(
    hostId: string,
    profile: { name?: unknown; avatarDataUrl?: unknown },
    opts?: { name?: unknown; isPublic?: unknown; isRanked?: unknown; isGuest?: boolean },
  ): ServerRoom {
    if (this.rooms.size >= this.maxRooms) {
      throw new Error(`Worker room capacity reached (${this.maxRooms}).`);
    }
    const isGuest = Boolean(opts?.isGuest);
    const isRanked = Boolean(opts?.isRanked) && !isGuest;
    const code = generateRoomCode(this.rooms);
    const hostName = sanitizeUsername(profile.name);
    const hostColor = PLAYER_COLORS[code.charCodeAt(0) % PLAYER_COLORS.length];
    const { avatarDataUrl, avatarHash } = this.registerPlayerAvatar(profile.avatarDataUrl);
    const roomName =
      cleanDisplayName(opts?.name, MAX_ROOM_NAME_LENGTH) ??
      (isRanked ? `Xếp Hạng #${code}` : `Phòng của ${hostName}`);

    const rankedStats = this.resolveRankedStats(hostId, isGuest);
    const cosmetics = this.resolveCosmetics(hostId, isGuest);

    const players = new Map<string, ServerRoomPlayer>();
    players.set(hostId, {
      id: hostId,
      name: hostName,
      color: hostColor,
      avatarDataUrl,
      avatarHash,
      muted: false,
      skinCensored: false,
      ...cosmetics,
      isGuest,
      elo: rankedStats.elo,
      rankedGames: rankedStats.rankedGames,
      connected: false,
      pendingJoin: false,
      socket: null,
      disconnectTimer: null,
      lastTypingAt: 0,
      lastAnswerAt: 0,
      lastChatAt: 0,
    });

    return {
      code,
      name: roomName,
      hostId,
      hostName,
      isPublic: isRanked ? false : opts?.isPublic !== false,
      isRanked,
      eloAppliedForMatch: false,
      disconnectedEarlyIds: new Set(),
      config: {
        ...DEFAULT_ROOM_OVERRIDES,
        abilityCosts: { ...DEFAULT_ROOM_OVERRIDES.abilityCosts },
        questionPacks: [...SERVER_QUESTION_PACK_IDS],
      },
      players,
      spectators: new Map(),
      kickedPlayerIds: new Set(),
      lobbyChat: [],
      earlyTypingPlayers: new Set(),
      matchId: null,
      matchState: createLobbyStageState(isRanked),
      pendingAnswerChoice: null,
      pendingResults: new Map(),
      waitingForNextLobby: new Set(),
      hostReturnTimer: null,
      grabTargetingActorId: null,
      grabTargetingExpiresAt: null,
      grabBeatdown: null,
      lastSimAt: Date.now(),
      lastTickBroadcastAt: 0,
      emptyCleanupTimer: null,
    };
  }

  startBotRooms(limit: number): void {
    if (!Number.isInteger(limit) || limit <= 0 || this.botLobbyTimer) return;
    this.maintainBotRooms(limit);
    this.botLobbyTimer = setInterval(() => this.maintainBotRooms(limit), BOT_LOBBY_TICK_MS);
    this.botLobbyTimer.unref?.();
  }

  private maintainBotRooms(limit: number, now = Date.now()): void {
    for (const room of this.botRooms) {
      const bots = room.bots!;
      // An HTTP seat reservation gets a short window to open its WebSocket, but cannot keep a room alive indefinitely.
      if (bots.expiresAt !== null && now >= bots.expiresAt &&
        (now >= bots.expiresAt + 15_000 || !hasHumanPlayer(room))) {
        this.destroyRoom(room, `Phòng #${room.code} đã hết thời gian chờ.`);
        continue;
      }
      // Leave one seat open for a human until someone claims the room.
      const seats = room.config.maxPlayers - (bots.expiresAt === null ? 0 : 1);
      if (bots.nextProfile < BOT_PROFILES.length && room.matchState.phase === 'lobby' && room.players.size < seats) {
        this.addBot(room);
        this.updateBotAutoStart(room);
        this.notifyRoomDirectory(room);
        this.broadcastSync(room);
      }
    }

    // Create at most one per pass and keep room capacity available for regular rooms.
    if (this.botRooms.size >= limit || this.rooms.size >= this.maxRooms - 1) return;

    const hostId = `bot_${crypto.randomUUID()}`;
    const hostName = this.pickUniqueBotName();
    const roomName = this.pickUniqueRoomName(hostName);

    const room = this.buildRoom(hostId, { name: hostName }, { name: roomName, isGuest: true });
    const host = room.players.get(hostId)!;
    host.connected = true;
    host.botProfile = BOT_PROFILES[0];

    room.bots = {
      controller: new BotMatchController(),
      expiresAt: now + BOT_LOBBY_LIFETIME_MS,
      nextProfile: 1,
      startAt: null,
      startTimer: null,
    };

    this.rooms.set(room.code, room);
    this.botRooms.add(room);
    this.notifyRoomDirectory(room);
  }

  private addBot(room: ServerRoom): void {
    const bots = room.bots!;
    const index = bots.nextProfile++;
    const id = `bot_${crypto.randomUUID()}`;

    const player: ServerRoomPlayer = {
      ...DEFAULT_LOADOUT,
      id,
      name: this.pickUniqueBotName(room),
      color: pickUnusedColor(room.players, room.players.size),
      avatarDataUrl: null,
      avatarHash: null,
      muted: false,
      skinCensored: false,
      isGuest: true,
      botProfile: BOT_PROFILES[index],
      connected: true,
      socket: null,
      disconnectTimer: null,
      lastTypingAt: 0,
      lastAnswerAt: 0,
      lastChatAt: 0,
    };
    room.players.set(id, player);
  }

  /** Ensures no duplicate bot names exist in the same room (or across active bot rooms). */
  private pickUniqueBotName(room?: ServerRoom): string {
    const usedNames = new Set<string>();
    if (room) {
      for (const p of room.players.values()) usedNames.add(p.name.toLowerCase());
    } else {
      for (const r of this.botRooms) {
        for (const p of r.players.values()) usedNames.add(p.name.toLowerCase());
      }
    }

    let name = generateBotName();
    let attempts = 0;
    while (usedNames.has(name.toLowerCase()) && attempts < 15) {
      name = generateBotName();
      attempts++;
    }
    return name;
  }

  /** Prevents two active bot rooms from displaying the exact same title in the lobby list. */
  private pickUniqueRoomName(hostName: string): string {
    const activeTitles = new Set<string>();
    for (const r of this.botRooms) {
      activeTitles.add(r.name.toLowerCase());
    }

    for (let attempt = 0; attempt < 16; attempt++) {
      const roomName = cleanDisplayName(generateRoomName(hostName), MAX_ROOM_NAME_LENGTH);
      if (roomName && !activeTitles.has(roomName.toLowerCase())) return roomName;
    }

    const defaultName = `Phòng của ${hostName}`;
    let roomName = defaultName;
    for (let suffix = 2; activeTitles.has(roomName.toLowerCase()); suffix++) {
      roomName = `${defaultName} (${suffix})`;
    }
    return roomName;
  }

  private getReadyPlayers(room: ServerRoom): ServerRoomPlayer[] {
    return [...room.players.values()].filter((p) => p.connected && !room.pendingResults.has(p.id) && !room.waitingForNextLobby.has(p.id));
  }

  private getAutoStartPlayers(room: ServerRoom): ServerRoomPlayer[] | null {
    if (room.matchState.phase !== 'lobby') return null;
    const ready = this.getReadyPlayers(room);
    const minimum = Math.max(DEFAULT_GAME_CONFIG.minPlayers, room.config.maxPlayers - 1);
    return ready.length >= minimum && ready.some((p) => !p.botProfile) ? ready : null;
  }

  private clearBotAutoStart(room: ServerRoom): void {
    if (!room.bots) return;
    if (room.bots.startTimer) clearTimeout(room.bots.startTimer);
    room.bots.startTimer = null;
    room.bots.startAt = null;
  }

  private updateBotAutoStart(room: ServerRoom): void {
    const bots = room.bots;
    if (!bots) return;
    if (!this.getAutoStartPlayers(room)) {
      this.clearBotAutoStart(room);
      return;
    }
    if (bots.startTimer) return;

    bots.startAt = Date.now() + BOT_AUTO_START_MS;
    bots.startTimer = setTimeout(() => {
      this.clearBotAutoStart(room);
      const ready = this.getAutoStartPlayers(room);
      if (ready) this.startMatch(room, ready);
      else this.broadcastSync(room);
    }, BOT_AUTO_START_MS);
    bots.startTimer.unref?.();
  }

  private reservePendingSlot(
    room: ServerRoom,
    playerId: string,
    profile: { name?: unknown; avatarDataUrl?: unknown },
    isGuest: boolean,
  ): void {
    if (room.players.has(playerId)) return;
    const rankedStats = this.resolveRankedStats(playerId, isGuest);
    const cosmetics = this.resolveCosmetics(playerId, isGuest);
    const { avatarDataUrl, avatarHash } = this.registerPlayerAvatar(profile.avatarDataUrl);
    const player: ServerRoomPlayer = {
      id: playerId,
      name: sanitizeUsername(profile.name),
      color: pickUnusedColor(room.players, room.players.size),
      avatarDataUrl,
      avatarHash,
      muted: false,
      skinCensored: false,
      ...cosmetics,
      isGuest,
      elo: rankedStats.elo,
      rankedGames: rankedStats.rankedGames,
      connected: false,
      pendingJoin: true,
      socket: null,
      disconnectTimer: setTimeout(() => {
        if (!player.connected) {
          this.evictPlayer(room, player.id);
        }
      }, 15000),
      lastTypingAt: 0,
      lastAnswerAt: 0,
      lastChatAt: 0,
    };
    player.disconnectTimer?.unref?.();
    room.players.set(playerId, player);
    this.notifyRoomDirectory(room);
  }

  private reservePendingSpectator(
    room: ServerRoom,
    playerId: string,
    profile: { name?: unknown },
    isGuest: boolean,
  ): void {
    if (room.players.has(playerId) || room.spectators.has(playerId)) return;
    const spectator: ServerRoomSpectator = {
      id: playerId,
      name: sanitizeUsername(profile.name),
      isGuest,
      connected: false,
      pendingJoin: true,
      socket: null,
      disconnectTimer: setTimeout(() => {
        if (!spectator.connected) {
          this.evictSpectator(room, spectator.id);
        }
      }, 15000),
      lastChatAt: 0,
    };
    spectator.disconnectTimer?.unref?.();
    room.spectators.set(playerId, spectator);
    this.notifyRoomDirectory(room);
  }

  joinOrCreateRandomPublicRoom(
    playerId: string,
    profile: { name?: unknown; avatarDataUrl?: unknown; elo?: unknown; rankedGames?: unknown },
    isGuest: boolean,
    preferredCode?: string,
  ):
    | { ok: true; room: RoomSessionState; joinedExisting: true }
    | { ok: false; joinedExisting: false; status: number; error: string } {
    const candidates: ServerRoom[] = [];
    let hasOtherPublicRooms = false;
    const normalizedPref = preferredCode ? sanitizeRoomCode(preferredCode) : '';
    for (const room of this.rooms.values()) {
      if (!room.isPublic || room.isRanked) continue;
      if (room.players.has(playerId)) continue;
      if (room.kickedPlayerIds.has(playerId)) continue;
      if (room.players.size > 0) hasOtherPublicRooms = true;
      if (!isPublicRoomJoinable(room)) continue;
      if (normalizedPref && room.code === normalizedPref) {
        this.reservePendingSlot(room, playerId, profile, isGuest);
        return {
          ok: true,
          room: serializeRoomSession(room),
          joinedExisting: true,
        };
      }
      candidates.push(room);
    }

    if (candidates.length > 0) {
      const picked = candidates[Math.floor(Math.random() * candidates.length)];
      this.reservePendingSlot(picked, playerId, profile, isGuest);
      return {
        ok: true,
        room: serializeRoomSession(picked),
        joinedExisting: true,
      };
    }

    return {
      ok: false,
      joinedExisting: false,
      status: 404,
      error: hasOtherPublicRooms
        ? 'Các phòng công khai hiện đều đã đầy hoặc đang thi đấu ở tầng cao. Hãy bấm Xem trận hoặc Tạo Phòng mới!'
        : 'Hiện chưa có phòng công khai nào đang mở. Hãy thử làm mới hoặc bấm Tạo Phòng!',
    };
  }

  joinRankedQueue(
    playerId: string,
    profile: { name?: unknown; avatarDataUrl?: unknown; elo?: unknown; rankedGames?: unknown },
  ): RankedQueuePollResult {
    const stats = this.resolveRankedStats(playerId, false);
    const now = Date.now();
    const existing = this.rankedQueue.get(playerId);
    if (existing) {
      existing.name = sanitizeUsername(profile.name);
      existing.avatarDataUrl = sanitizeAvatarDataUrl(profile.avatarDataUrl);
      existing.elo = stats.elo ?? BASELINE_ELO;
      existing.rankedGames = stats.rankedGames ?? 0;
      existing.lastPolledAt = now;
    } else {
      const persisted = {
        playerId,
        name: sanitizeUsername(profile.name),
        avatarDataUrl: sanitizeAvatarDataUrl(profile.avatarDataUrl),
        elo: stats.elo ?? BASELINE_ELO,
        rankedGames: stats.rankedGames ?? 0,
        enqueuedAt: now,
        lastPolledAt: now,
        matchedRoomCode: null,
      };
      this.rankedQueue.set(playerId, persisted);
      void this.redisStore
        .syncRankedQueueEntry({
          playerId: persisted.playerId,
          name: persisted.name,
          elo: persisted.elo,
          rankedGames: persisted.rankedGames,
          enqueuedAt: persisted.enqueuedAt,
          lastPolledAt: persisted.lastPolledAt,
          matchedRoomCode: persisted.matchedRoomCode,
        })
        .catch(() => undefined);
    }

    this.processRankedQueue();
    return this.pollRankedQueue(playerId);
  }

  pollRankedQueue(playerId: string): RankedQueuePollResult {
    const entry = this.rankedQueue.get(playerId);
    if (!entry) return { status: 'idle' };

    entry.lastPolledAt = Date.now();
    this.processRankedQueue();

    const updated = this.rankedQueue.get(playerId);
    if (!updated) return { status: 'idle' };

    if (updated.matchedRoomCode) {
      const room = this.rooms.get(updated.matchedRoomCode);
      this.rankedQueue.delete(playerId);
      void this.redisStore.removeRankedQueueEntry(playerId).catch(() => undefined);
      if (room) {
        return {
          status: 'matched',
          room: serializeRoomSession(room),
        };
      }
      return { status: 'idle' };
    }

    const waitedSeconds = Math.max(0, Math.round((Date.now() - updated.enqueuedAt) / 1000));
    const tol = getRankedEloWindow(waitedSeconds);
    let openRankedRooms = 0;
    for (const room of this.rooms.values()) {
      if (room.isRanked && room.matchState.phase === 'lobby' && room.players.size < room.config.maxPlayers) {
        openRankedRooms += 1;
      }
    }

    return {
      status: 'waiting',
      waitedSeconds,
      currentTolerance: Number.isFinite(tol) ? tol : null,
      queueSize: this.rankedQueue.size,
      openRankedRooms,
    };
  }

  leaveRankedQueue(playerId: string): void {
    this.rankedQueue.delete(playerId);
    void this.redisStore.removeRankedQueueEntry(playerId).catch(() => undefined);
  }

  private processRankedQueue(): void {
    const now = Date.now();
    // Prune stale queue entries
    for (const [pid, entry] of this.rankedQueue.entries()) {
      if (!entry.matchedRoomCode && now - entry.lastPolledAt > 15000) {
        this.rankedQueue.delete(pid);
        void this.redisStore.removeRankedQueueEntry(pid).catch(() => undefined);
      }
    }

    const waitingEntries = Array.from(this.rankedQueue.values())
      .filter((e) => !e.matchedRoomCode)
      .sort((a, b) => a.enqueuedAt - b.enqueuedAt);

    if (waitingEntries.length === 0) return;

    const getOpenRankedRooms = () =>
      Array.from(this.rooms.values()).filter(
        (r) =>
          r.isRanked &&
          r.matchState.phase === 'lobby' &&
          r.players.size < r.config.maxPlayers,
      );

    // 1. Try matching waiting players into open Ranked lobbies (300-600 widening, never hang if ranked rooms exist)
    for (const entry of waitingEntries) {
      if (entry.matchedRoomCode) continue;
      const openRooms = getOpenRankedRooms().filter((r) => !r.players.has(entry.playerId));
      if (openRooms.length === 0) continue;

      const waitedSec = (now - entry.enqueuedAt) / 1000;
      const tolerance = getRankedEloWindow(waitedSec);

      let bestRoom: ServerRoom | null = null;
      let bestDiff = Number.POSITIVE_INFINITY;
      for (const room of openRooms) {
        const diff = Math.abs(this.getRoomAvgElo(room) - entry.elo);
        if (diff < bestDiff) {
          bestDiff = diff;
          bestRoom = room;
        }
      }

      // Match within ELO window OR fallback after 6s whenever ranked rooms exist so nobody is left hanging
      if (bestRoom && (bestDiff <= tolerance || waitedSec >= 6)) {
        this.reserveRankedSlot(bestRoom, entry);
        entry.matchedRoomCode = bestRoom.code;
      }
    }

    // 2. Pair remaining solo queued players with each other
    const remaining = waitingEntries.filter((e) => !e.matchedRoomCode);
    const pairedIds = new Set<string>();

    for (let i = 0; i < remaining.length; i++) {
      const a = remaining[i];
      if (pairedIds.has(a.playerId) || a.matchedRoomCode) continue;

      const waitA = (now - a.enqueuedAt) / 1000;
      const tolA = getRankedEloWindow(waitA);

      let partner: RankedQueueEntry | null = null;
      let bestDiff = Number.POSITIVE_INFINITY;

      for (let j = i + 1; j < remaining.length; j++) {
        const b = remaining[j];
        if (pairedIds.has(b.playerId) || b.matchedRoomCode) continue;
        const waitB = (now - b.enqueuedAt) / 1000;
        const allowedDiff = Math.max(tolA, getRankedEloWindow(waitB));
        const diff = Math.abs(a.elo - b.elo);

        // Widen beyond strict 300-600 if either waited >= 8s so players don't hang
        if (diff <= allowedDiff || waitA >= 8 || waitB >= 8) {
          if (diff < bestDiff) {
            bestDiff = diff;
            partner = b;
          }
        }
      }

      if (partner) {
        const created = this.createRoom(
          a.playerId,
          {
            name: a.name,
            avatarDataUrl: a.avatarDataUrl,
            elo: a.elo,
            rankedGames: a.rankedGames,
          },
          { isRanked: true, isPublic: false, isGuest: false },
        );
        const room = this.rooms.get(created.code);
        if (room) {
          this.reserveRankedSlot(room, partner);
          a.matchedRoomCode = room.code;
          partner.matchedRoomCode = room.code;
          pairedIds.add(a.playerId);
          pairedIds.add(partner.playerId);
        }
      }
    }

    // 3. If a solo player waited >= 6s and still has no open room/partner, open a waiting Ranked room for them
    for (const entry of waitingEntries) {
      if (entry.matchedRoomCode || pairedIds.has(entry.playerId)) continue;
      const waitedSec = (now - entry.enqueuedAt) / 1000;
      if (waitedSec >= 6) {
        const created = this.createRoom(
          entry.playerId,
          {
            name: entry.name,
            avatarDataUrl: entry.avatarDataUrl,
            elo: entry.elo,
            rankedGames: entry.rankedGames,
          },
          { isRanked: true, isPublic: false, isGuest: false },
        );
        entry.matchedRoomCode = created.code;
      }
    }
  }

  private reserveRankedSlot(room: ServerRoom, entry: RankedQueueEntry): void {
    if (room.players.has(entry.playerId)) return;
    const cosmetics = this.resolveCosmetics(entry.playerId, false);
    const { avatarDataUrl, avatarHash } = this.registerPlayerAvatar(entry.avatarDataUrl);
    const player: ServerRoomPlayer = {
      id: entry.playerId,
      name: entry.name,
      color: pickUnusedColor(room.players, room.players.size),
      avatarDataUrl,
      avatarHash,
      muted: false,
      skinCensored: false,
      ...cosmetics,
      isGuest: false,
      elo: entry.elo,
      rankedGames: entry.rankedGames,
      connected: false,
      pendingJoin: true,
      socket: null,
      disconnectTimer: setTimeout(() => {
        if (!player.connected) {
          this.evictPlayer(room, player.id);
        }
      }, 20000),
      lastTypingAt: 0,
      lastAnswerAt: 0,
      lastChatAt: 0,
    };
    player.disconnectTimer?.unref?.();
    room.players.set(entry.playerId, player);
    this.notifyRoomDirectory(room);
  }

  validateJoinRoom(
    rawCode: string,
    playerId: string,
    isGuest = false,
    opts?: { allowSpectate?: boolean; spectate?: boolean },
  ):
    | { ok: true; room: RoomSessionState; joinedAs: 'player' | 'spectator' }
    | { ok: false; status: number; error: string } {
    const trimmed = typeof rawCode === 'string' ? rawCode.trim().toUpperCase() : '';
    if (/[^A-Z0-9]/.test(trimmed)) {
      return { ok: false, status: 400, error: 'Mã phòng không được chứa ký tự đặc biệt.' };
    }
    if (trimmed.length < 4 || trimmed.length > 6) {
      return { ok: false, status: 400, error: 'Mã phòng cần từ 4–6 ký tự chữ hoặc số.' };
    }
    const code = sanitizeRoomCode(trimmed);
    const room = this.rooms.get(code);
    if (!room) {
      return { ok: false, status: 404, error: `Không tìm thấy phòng #${code}.` };
    }
    if (room.kickedPlayerIds.has(playerId)) {
      return { ok: false, status: 403, error: `Bạn đã bị chủ phòng mời ra khỏi phòng #${code}.` };
    }
    if (room.players.get(playerId)?.botProfile) {
      return { ok: false, status: 403, error: 'Không thể vào vị trí của bot.' };
    }
    if (room.isRanked && isGuest) {
      return {
        ok: false,
        status: 403,
        error: 'Tài khoản khách không thể tham gia phòng Đấu Xếp Hạng.',
      };
    }
    if (room.isRanked && !room.players.has(playerId)) {
      return {
        ok: false,
        status: 403,
        error: 'Phòng Đấu Xếp Hạng chỉ nhận người chơi được ghép qua hàng chờ.',
      };
    }
    if (room.players.has(playerId)) {
      return { ok: true, room: serializeRoomSession(room), joinedAs: 'player' };
    }
    if (room.spectators.has(playerId)) {
      return { ok: true, room: serializeRoomSession(room), joinedAs: 'spectator' };
    }

    const canJoinAsPlayer =
      room.players.size < room.config.maxPlayers &&
      (room.matchState.phase === 'lobby' || isPublicRoomJoinable(room));

    const wantsSpectate = opts?.spectate === true || !canJoinAsPlayer;
    if (wantsSpectate) {
      if (opts?.allowSpectate === false) {
        if (room.players.size >= room.config.maxPlayers) {
          return { ok: false, status: 409, error: `Phòng #${code} đã đủ ${room.config.maxPlayers} người.` };
        }
        return { ok: false, status: 409, error: `Phòng #${code} đã bắt đầu trận đấu.` };
      }
      if (room.spectators.size >= MAX_SPECTATORS_PER_ROOM) {
        return {
          ok: false,
          status: 409,
          error: `Phòng #${code} đã đạt giới hạn ${MAX_SPECTATORS_PER_ROOM} khán giả.`,
        };
      }
      this.reservePendingSpectator(room, playerId, {}, isGuest);
      return { ok: true, room: serializeRoomSession(room), joinedAs: 'spectator' };
    }

    this.reservePendingSlot(room, playerId, {}, isGuest);
    return { ok: true, room: serializeRoomSession(room), joinedAs: 'player' };
  }

  attachPlayerSocket(
    ws: WebSocket,
    rawCode: string,
    playerId: string,
    profile: { name?: unknown; avatarDataUrl?: unknown; elo?: unknown; rankedGames?: unknown },
    isGuest = false,
    opts?: { spectate?: boolean; resumeMatchId?: string },
  ): { ok: true; joinedAs: 'player' | 'spectator' } | { ok: false; error: string } {
    if (!isValidRoomCodeFormat(rawCode)) {
      return { ok: false, error: 'Mã phòng không hợp lệ (tối đa 6 ký tự chữ hoặc số).' };
    }
    const code = sanitizeRoomCode(rawCode);
    const room = this.rooms.get(code);
    if (!room) {
      return { ok: false, error: `Phòng #${code} không tồn tại hoặc đã đóng.` };
    }
    if (opts?.resumeMatchId !== undefined && (
      room.matchId !== opts.resumeMatchId || !isLiveMatch(room.matchState) ||
      !room.players.has(playerId) || !room.matchState.players.some((p) => p.id === playerId) ||
      room.pendingResults.has(playerId) || room.waitingForNextLobby.has(playerId)
    )) {
      return { ok: false, error: 'Trận đấu này không còn để tham gia lại.' };
    }
    if (room.kickedPlayerIds.has(playerId)) {
      return { ok: false, error: `Bạn đã bị chủ phòng mời ra khỏi phòng #${code}.` };
    }
    if (room.players.get(playerId)?.botProfile) {
      return { ok: false, error: 'Không thể vào vị trí của bot.' };
    }
    if (room.isRanked && isGuest) {
      return { ok: false, error: 'Tài khoản khách không thể vào phòng Đấu Xếp Hạng.' };
    }
    if (room.isRanked && !room.players.has(playerId)) {
      return { ok: false, error: 'Phòng Đấu Xếp Hạng chỉ nhận người chơi được ghép qua hàng chờ.' };
    }

    if (room.emptyCleanupTimer) {
      clearTimeout(room.emptyCleanupTimer);
      room.emptyCleanupTimer = null;
    }

    const cleanName = sanitizeUsername(profile.name);
    const canJoinFloor1 =
      room.isPublic &&
      !room.isRanked &&
      room.matchState.floor === 1 &&
      room.matchState.phase !== 'lobby' &&
      room.matchState.phase !== 'victory' &&
      room.matchState.phase !== 'home';

    const existingPlayer = room.players.get(playerId);
    const existingSpectator = room.spectators.get(playerId);
    const canJoinNewAsPlayer =
      !opts?.spectate &&
      room.players.size < room.config.maxPlayers &&
      (room.matchState.phase === 'lobby' || canJoinFloor1);

    if (
      existingSpectator ||
      (!existingPlayer && !room.isRanked && (!canJoinNewAsPlayer || opts?.spectate === true))
    ) {
      let spectator = existingSpectator;
      let isNewSpectator = false;
      if (!spectator) {
        if (room.spectators.size >= MAX_SPECTATORS_PER_ROOM) {
          return { ok: false, error: `Phòng #${code} đã đạt giới hạn khán giả.` };
        }
        spectator = {
          id: playerId,
          name: cleanName,
          isGuest,
          connected: true,
          pendingJoin: false,
          socket: ws,
          disconnectTimer: null,
          lastChatAt: 0,
        };
        room.spectators.set(playerId, spectator);
        isNewSpectator = true;
      } else {
        const wasPending = Boolean(spectator.pendingJoin);
        if (spectator.disconnectTimer) {
          clearTimeout(spectator.disconnectTimer);
          spectator.disconnectTimer = null;
        }
        if (spectator.socket && spectator.socket !== ws) {
          try {
            this.socketIndex.delete(spectator.socket);
            spectator.socket.close(4009, 'Replaced by newer connection');
          } catch {
            // ignore close errors
          }
        }
        spectator.socket = ws;
        spectator.connected = true;
        spectator.pendingJoin = false;
        spectator.name = cleanName;
        if (wasPending) {
          isNewSpectator = true;
        }
      }

      this.socketIndex.set(ws, { roomCode: code, playerId });
      if (isLiveMatch(room.matchState)) this.sendJson(ws, { type: 'room:chat_history', messages: room.lobbyChat });
      this.rankedQueue.delete(playerId);
      void this.redisStore.removeRankedQueueEntry(playerId).catch(() => undefined);

      const roomAvatarMap: Record<string, string> = {};
      for (const p of room.players.values()) {
        if (!p.skinCensored && p.avatarHash && p.avatarDataUrl) {
          roomAvatarMap[p.avatarHash] = p.avatarDataUrl;
        }
      }
      if (Object.keys(roomAvatarMap).length > 0) {
        this.sendJson(ws, { type: 'room:avatars', avatars: roomAvatarMap });
      }

      if (isNewSpectator && room.matchState.phase === 'lobby') {
        this.appendLobbyChat(room, {
          senderId: 'system',
          senderName: 'Hệ thống',
          senderColor: '#5a4fd8',
          text: `${spectator.name} đã vào xem phòng.`,
          system: true,
        });
      }

      this.notifyRoomDirectory(room);
      this.broadcastSync(
        room,
        isNewSpectator ? [`${spectator.name} đang theo dõi trận đấu.`] : undefined,
      );
      return { ok: true, joinedAs: 'spectator' };
    }

    const { avatarDataUrl: cleanAvatar, avatarHash: cleanAvatarHash } = this.registerPlayerAvatar(
      profile.avatarDataUrl,
    );
    const rankedStats = this.resolveRankedStats(playerId, isGuest);
    const cosmetics = this.resolveCosmetics(playerId, isGuest);

    let player = existingPlayer;
    let isNewJoin = false;
    let joinedFloor1Active = false;

    if (!player) {
      if (room.matchState.phase !== 'lobby' && !canJoinFloor1) {
        return { ok: false, error: `Phòng #${code} đang thi đấu.` };
      }
      if (room.players.size >= room.config.maxPlayers) {
        return { ok: false, error: `Phòng #${code} đã đầy.` };
      }
      player = {
        id: playerId,
        name: cleanName,
        color: pickUnusedColor(room.players, room.players.size),
        avatarDataUrl: cleanAvatar,
        avatarHash: cleanAvatarHash,
        muted: false,
        skinCensored: false,
        ...cosmetics,
        isGuest,
        elo: rankedStats.elo,
        rankedGames: rankedStats.rankedGames,
        connected: true,
        pendingJoin: false,
        socket: ws,
        disconnectTimer: null,
        lastTypingAt: 0,
        lastAnswerAt: 0,
        lastChatAt: 0,
      };
      room.players.set(playerId, player);
      isNewJoin = true;

      if (canJoinFloor1) {
        joinedFloor1Active = true;
        const resolved = resolveGameConfig(room.config);
        room.matchState = addLateJoinerAtFloorOne(
          room.matchState,
          {
            id: player.id,
            name: player.name,
            color: player.color,
            isGuest: player.isGuest,
            elo: player.elo,
            rankedGames: player.rankedGames,
            avatarDataUrl: player.skinCensored ? null : player.avatarDataUrl,
            avatarHash: player.skinCensored ? null : player.avatarHash,
            muted: player.muted,
            skinCensored: player.skinCensored,
            equippedTorsoId: player.equippedTorsoId,
            equippedHeadId: player.equippedHeadId,
          },
          resolved,
        );
      }
    } else {
      const wasPending = Boolean(player.pendingJoin);
      if (wasPending && room.matchState.phase !== 'lobby' && !room.waitingForNextLobby.has(playerId) &&
        !room.matchState.players.some((p) => p.id === playerId) && !canJoinFloor1) {
        this.evictPlayer(room, playerId);
        return { ok: false, error: `Phòng #${code} đang thi đấu.` };
      }
      if (player.disconnectTimer) {
        clearTimeout(player.disconnectTimer);
        player.disconnectTimer = null;
      }
      if (player.socket && player.socket !== ws) {
        try {
          this.socketIndex.delete(player.socket);
          player.socket.close(4009, 'Replaced by newer connection');
        } catch {
          // ignore close errors
        }
      }
      player.socket = ws;
      player.connected = true;
      player.pendingJoin = false;
      Object.assign(player, cosmetics);
      if (wasPending) {
        isNewJoin = true;
      }
      if (!player.isGuest && rankedStats.elo !== undefined) {
        player.elo = rankedStats.elo;
        player.rankedGames = rankedStats.rankedGames;
      }
      if (room.matchState.phase === 'lobby' || wasPending) {
        player.name = cleanName;
        player.avatarDataUrl = cleanAvatar;
        player.avatarHash = cleanAvatarHash;
        if (room.hostId === player.id) {
          room.hostName = cleanName;
        }
      }
      if (wasPending && canJoinFloor1 && !room.matchState.players.some((p) => p.id === playerId)) {
        joinedFloor1Active = true;
        room.waitingForNextLobby.delete(playerId);
        const resolved = resolveGameConfig(room.config);
        room.matchState = addLateJoinerAtFloorOne(
          room.matchState,
          {
            id: player.id,
            name: player.name,
            color: player.color,
            isGuest: player.isGuest,
            elo: player.elo,
            rankedGames: player.rankedGames,
            avatarDataUrl: player.skinCensored ? null : player.avatarDataUrl,
            avatarHash: player.skinCensored ? null : player.avatarHash,
            muted: player.muted,
            skinCensored: player.skinCensored,
            equippedTorsoId: player.equippedTorsoId,
            equippedHeadId: player.equippedHeadId,
          },
          resolved,
        );
      }
      const liveP = room.matchState.players.find((p) => p.id === playerId);
      if (liveP) {
        liveP.connected = true;
        Object.assign(liveP, cosmetics);
      }
    }

    this.socketIndex.set(ws, { roomCode: code, playerId });
    if (isLiveMatch(room.matchState)) this.sendJson(ws, { type: 'room:chat_history', messages: room.lobbyChat });
    this.rankedQueue.delete(playerId);
    void this.redisStore.removeRankedQueueEntry(playerId).catch(() => undefined);

    if (isNewJoin && room.matchState.phase === 'lobby') {
      this.appendLobbyChat(room, {
        senderId: 'system',
        senderName: 'Hệ thống',
        senderColor: '#5a4fd8',
        text: `${player.name} đã vào phòng.`,
        system: true,
      });
    }

    // Deliver existing room avatars once to the joining socket (and broadcast joining player's avatar once)
    const roomAvatarMap: Record<string, string> = {};
    for (const p of room.players.values()) {
      if (!p.skinCensored && p.avatarHash && p.avatarDataUrl) {
        roomAvatarMap[p.avatarHash] = p.avatarDataUrl;
      }
    }
    if (Object.keys(roomAvatarMap).length > 0) {
      this.sendJson(ws, { type: 'room:avatars', avatars: roomAvatarMap });
    }
    if (!player.skinCensored && player.avatarHash && player.avatarDataUrl) {
      this.broadcastJson(
        room,
        { type: 'room:avatars', avatars: { [player.avatarHash]: player.avatarDataUrl } },
        player.id,
      );
    }

    const messages = joinedFloor1Active
      ? [`${player.name} vừa nhảy vào Tầng 1!`]
      : isNewJoin ? [`${player.name} đã vào phòng.`] : [];
    this.onHumanPlayerConnected(room);
    this.ensureLobbyHost(room, messages);
    this.notifyRoomDirectory(room);
    this.broadcastSync(room, messages);
    return { ok: true, joinedAs: 'player' };
  }

  handleSocketDisconnect(ws: WebSocket): void {
    const info = this.socketIndex.get(ws);
    if (!info) return;
    this.socketIndex.delete(ws);

    const room = this.rooms.get(info.roomCode);
    if (!room) return;
    const player = room.players.get(info.playerId);
    if (player && player.socket === ws) {
      player.socket = null;
      player.connected = false;
      const liveP = room.matchState.players.find((p) => p.id === player.id);
      if (liveP) {
        liveP.connected = false;
      }
      if (room.bots && !hasHumanPlayer(room, true)) this.stopRoomSim(room);
      this.updateBotAutoStart(room);

      const graceMs = room.matchState.phase === 'lobby' ? 4000 : 12000;
      if (player.disconnectTimer) clearTimeout(player.disconnectTimer);
      player.disconnectTimer = setTimeout(() => {
        player.disconnectTimer = null;
        // A replay lobby gives the old host its own full return window.
        if (room.hostId === player.id && room.hostReturnTimer) return;
        this.evictPlayer(room, player.id);
      }, graceMs);

      this.broadcastSync(room);
      return;
    }

    const spectator = room.spectators.get(info.playerId);
    if (spectator && spectator.socket === ws) {
      spectator.socket = null;
      spectator.connected = false;
      if (spectator.disconnectTimer) clearTimeout(spectator.disconnectTimer);
      spectator.disconnectTimer = setTimeout(() => {
        this.evictSpectator(room, spectator.id);
      }, 4000);
      this.notifyRoomDirectory(room);
      this.broadcastSync(room);
    }
  }

  handleSocketMessage(ws: WebSocket, rawText: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'ping') {
      this.sendJson(ws, { type: 'pong' });
      return;
    }

    const info = this.socketIndex.get(ws);
    if (!info) return;
    const room = this.rooms.get(info.roomCode);
    if (!room) return;
    const player = room.players.get(info.playerId);
    if (!player) {
      const spectator = room.spectators.get(info.playerId);
      if (!spectator) return;

      if (msg.type === 'room:leave') {
        this.socketIndex.delete(ws);
        this.evictSpectator(room, spectator.id);
        return;
      }

      if (msg.type === 'room:join_as_player') {
        if (
          room.isRanked ||
          room.matchState.phase !== 'lobby' ||
          room.players.size >= room.config.maxPlayers ||
          room.kickedPlayerIds.has(spectator.id)
        ) {
          this.sendJson(ws, {
            type: 'toast',
            messages: ['Phòng hiện chưa có chỗ trống để vào vị trí người chơi.'],
          });
          return;
        }
        if (spectator.disconnectTimer) {
          clearTimeout(spectator.disconnectTimer);
          spectator.disconnectTimer = null;
        }
        room.spectators.delete(spectator.id);
        const rankedStats = this.resolveRankedStats(spectator.id, spectator.isGuest);
        const cosmetics = this.resolveCosmetics(spectator.id, spectator.isGuest);
        const promoted: ServerRoomPlayer = {
          id: spectator.id,
          name: spectator.name,
          color: pickUnusedColor(room.players, room.players.size),
          avatarDataUrl: null,
          avatarHash: null,
          muted: false,
          skinCensored: false,
          ...cosmetics,
          isGuest: spectator.isGuest,
          elo: rankedStats.elo,
          rankedGames: rankedStats.rankedGames,
          connected: spectator.connected,
          pendingJoin: false,
          socket: ws,
          disconnectTimer: null,
          lastTypingAt: 0,
          lastAnswerAt: 0,
          lastChatAt: 0,
        };
        room.players.set(promoted.id, promoted);
        this.onHumanPlayerConnected(room);
        this.ensureLobbyHost(room, []);
        this.appendLobbyChat(room, {
          senderId: 'system',
          senderName: 'Hệ thống',
          senderColor: '#5a4fd8',
          text: `${promoted.name} đã tham gia vị trí người chơi.`,
          system: true,
        });
        this.notifyRoomDirectory(room);
        this.broadcastSync(room, [`${promoted.name} đã vào vị trí người chơi.`]);
        return;
      }

      // Spectators are strictly read-only for all gameplay, chat, and host moderation actions
      return;
    }

    const config = resolveGameConfig(room.config);
    const now = Date.now();

    if (msg.type === 'match:play_again') {
      this.returnAfterMatch(room, player);
      return;
    }
    if ((room.pendingResults.has(player.id) || room.waitingForNextLobby.has(player.id)) && msg.type !== 'room:leave') return;

    switch (msg.type) {
      case 'room:leave': {
        this.socketIndex.delete(ws);
        this.evictPlayer(room, player.id);
        break;
      }

      case 'room:update_profile': {
        if (room.matchState.phase !== 'lobby') return;
        if (msg.name !== undefined) {
          player.name = sanitizeUsername(msg.name);
          if (room.hostId === player.id) {
            room.hostName = player.name;
          }
        }
        if (msg.avatarDataUrl !== undefined) {
          const { avatarDataUrl, avatarHash } = this.registerPlayerAvatar(msg.avatarDataUrl);
          player.avatarDataUrl = avatarDataUrl;
          player.avatarHash = avatarHash;
          if (!player.skinCensored && avatarHash && avatarDataUrl) {
            this.broadcastJson(room, {
              type: 'room:avatars',
              avatars: { [avatarHash]: avatarDataUrl },
            });
          }
        }
        this.notifyRoomDirectory(room);
        this.broadcastSync(room);
        break;
      }

      case 'room:rename': {
        if (room.hostId !== player.id || room.matchState.phase !== 'lobby' || room.isRanked) return;
        const name = cleanDisplayName(msg.name, MAX_ROOM_NAME_LENGTH);
        if (!name) {
          this.sendJson(ws, { type: 'toast', messages: ['Tên phòng không được để trống.'] });
          return;
        }
        if (name === room.name) return;
        room.name = name;
        this.notifyRoomDirectory(room);
        this.broadcastSync(room);
        break;
      }

      case 'room:update_config': {
        if (room.hostId !== player.id) return;
        if (room.matchState.phase !== 'lobby') return;
        if (room.isRanked) {
          this.sendJson(ws, {
            type: 'toast',
            messages: ['Không thể thay đổi luật thi đấu trong phòng Đấu Xếp Hạng.'],
          });
          return;
        }
        const nextMaxRaw =
          typeof msg.maxPlayers === 'number' && Number.isFinite(msg.maxPlayers)
            ? Math.round(msg.maxPlayers)
            : room.config.maxPlayers;
        const clampedMax = Math.max(
          Math.max(DEFAULT_GAME_CONFIG.minPlayers, room.players.size),
          Math.min(DEFAULT_GAME_CONFIG.maxPlayersLimit, nextMaxRaw),
        );
        const nextMaxHealth =
          typeof msg.maxHealth === 'number' && Number.isFinite(msg.maxHealth)
            ? Math.max(
              DEFAULT_GAME_CONFIG.minMaxHealth,
              Math.min(DEFAULT_GAME_CONFIG.maxMaxHealthLimit, Math.round(msg.maxHealth)),
            )
            : room.config.maxHealth;
        const nextBaseTurnTimerSeconds =
          typeof msg.baseTurnTimerSeconds === 'number' && Number.isFinite(msg.baseTurnTimerSeconds)
            ? Math.max(
              DEFAULT_GAME_CONFIG.minFloorBaseTurnTimerSeconds,
              Math.min(30, Math.round(msg.baseTurnTimerSeconds * 2) / 2),
            )
            : room.config.baseTurnTimerSeconds;
        const nextFloorTimerBaseSeconds =
          typeof msg.floorTimerBaseSeconds === 'number' && Number.isFinite(msg.floorTimerBaseSeconds)
            ? Math.max(
              DEFAULT_GAME_CONFIG.minFloorTimerSeconds,
              Math.min(120, Math.round(msg.floorTimerBaseSeconds)),
            )
            : room.config.floorTimerBaseSeconds;
        const nextEarlyTypePenaltyEnabled =
          typeof msg.earlyTypePenaltyEnabled === 'boolean'
            ? msg.earlyTypePenaltyEnabled
            : room.config.earlyTypePenaltyEnabled;
        const nextAutocorrectEnabled =
          typeof msg.autocorrectEnabled === 'boolean'
            ? msg.autocorrectEnabled
            : room.config.autocorrectEnabled;
        const nextMatchConfidenceThreshold =
          typeof msg.matchConfidenceThreshold === 'number' &&
            Number.isFinite(msg.matchConfidenceThreshold)
            ? Math.max(0.5, Math.min(0.95, Number(msg.matchConfidenceThreshold.toFixed(2))))
            : room.config.matchConfidenceThreshold;

        let nextPacks = room.config.questionPacks;
        if (Array.isArray(msg.questionPacks)) {
          const filtered = msg.questionPacks.filter(
            (id): id is QuestionPackId =>
              typeof id === 'string' && SERVER_QUESTION_PACK_IDS.includes(id),
          );
          const unique = Array.from(new Set(filtered));
          if (unique.length > 0) nextPacks = unique;
        }
        room.config = {
          ...room.config,
          maxPlayers: clampedMax,
          maxHealth: nextMaxHealth,
          baseTurnTimerSeconds: nextBaseTurnTimerSeconds,
          floorTimerBaseSeconds: nextFloorTimerBaseSeconds,
          earlyTypePenaltyEnabled: nextEarlyTypePenaltyEnabled,
          autocorrectEnabled: nextAutocorrectEnabled,
          matchConfidenceThreshold: nextMatchConfidenceThreshold,
          questionPacks: nextPacks,
          powerUpsEnabled:
            typeof msg.powerUpsEnabled === 'boolean'
              ? msg.powerUpsEnabled
              : room.config.powerUpsEnabled,
        };
        if (typeof msg.isPublic === 'boolean') {
          room.isPublic = msg.isPublic;
        }
        this.notifyRoomDirectory(room);
        this.broadcastSync(room);
        break;
      }

      case 'lobby:chat': {
        if (room.matchState.phase !== 'lobby' && !isLiveMatch(room.matchState)) return;
        if (player.muted) {
          this.sendJson(ws, {
            type: 'toast',
            messages: ['Bạn đang bị chủ phòng tắt tiếng.'],
          });
          return;
        }
        if (now - player.lastChatAt < 350) return;
        const cleanText = cleanDisplayName(msg.text, 180) ?? '';
        if (!cleanText) return;
        player.lastChatAt = now;
        const chatMsg = this.appendLobbyChat(room, {
          senderId: player.id,
          senderName: player.name,
          senderColor: player.color,
          text: cleanText,
        });
        this.broadcastJson(room, { type: 'lobby:chat', message: chatMsg });
        break;
      }

      case 'room:toggle_mute': {
        if (room.hostId !== player.id) return;
        const targetId = typeof msg.targetId === 'string' ? msg.targetId : '';
        if (!targetId || targetId === room.hostId) return;
        const target = room.players.get(targetId);
        if (!target) return;
        target.muted = typeof msg.muted === 'boolean' ? msg.muted : !target.muted;
        const liveTarget = room.matchState.players.find((p) => p.id === targetId);
        if (liveTarget) {
          liveTarget.muted = target.muted;
        }
        const notice = target.muted
          ? `${target.name} đã bị chủ phòng tắt tiếng.`
          : `${target.name} đã được mở tiếng.`;
        this.appendLobbyChat(room, {
          senderId: 'system',
          senderName: 'Hệ thống',
          senderColor: '#5a4fd8',
          text: notice,
          system: true,
        });
        if (target.socket && target.socket.readyState === 1) {
          this.sendJson(target.socket, {
            type: 'toast',
            messages: [
              target.muted
                ? 'Chủ phòng đã tắt tiếng chat của bạn.'
                : 'Chủ phòng đã mở lại tiếng chat của bạn.',
            ],
          });
        }
        this.broadcastSync(room);
        break;
      }

      case 'room:toggle_censor_skin': {
        if (room.hostId !== player.id) return;
        const targetId = typeof msg.targetId === 'string' ? msg.targetId : '';
        if (!targetId || targetId === room.hostId) return;
        const target = room.players.get(targetId);
        if (!target) return;
        target.skinCensored = typeof msg.censored === 'boolean' ? msg.censored : !target.skinCensored;
        const liveTarget = room.matchState.players.find((p) => p.id === targetId);
        if (liveTarget) {
          liveTarget.skinCensored = target.skinCensored;
          liveTarget.avatarDataUrl = target.skinCensored ? null : target.avatarDataUrl;
          liveTarget.avatarHash = target.skinCensored ? null : target.avatarHash;
        }
        if (!target.skinCensored && target.avatarHash && target.avatarDataUrl) {
          this.broadcastJson(room, {
            type: 'room:avatars',
            avatars: { [target.avatarHash]: target.avatarDataUrl },
          });
        }
        const notice = target.skinCensored
          ? `Skin của ${target.name} đã bị ẩn thành trắng.`
          : `Đã khôi phục skin của ${target.name}.`;
        this.appendLobbyChat(room, {
          senderId: 'system',
          senderName: 'Hệ thống',
          senderColor: '#5a4fd8',
          text: notice,
          system: true,
        });
        this.notifyRoomDirectory(room);
        this.broadcastSync(room, [notice]);
        break;
      }

      case 'room:kick_player': {
        if (room.hostId !== player.id) return;
        if (room.isRanked) {
          this.sendJson(ws, {
            type: 'toast',
            messages: ['Không thể đuổi người chơi trong phòng Đấu Xếp Hạng.'],
          });
          return;
        }
        if (room.matchState.phase !== 'lobby') {
          this.sendJson(ws, {
            type: 'toast',
            messages: ['Chỉ có thể đuổi người chơi khi đang ở phòng chờ.'],
          });
          return;
        }
        const targetId = typeof msg.targetId === 'string' ? msg.targetId : '';
        if (!targetId || targetId === room.hostId) return;
        const target = room.players.get(targetId);
        if (!target) return;
        room.kickedPlayerIds.add(targetId);
        this.rankedQueue.delete(targetId);
        if (target.socket) {
          this.socketIndex.delete(target.socket);
          try {
            this.sendJson(target.socket, {
              type: 'error',
              error: `Bạn đã bị chủ phòng mời ra khỏi phòng #${room.code}.`,
            });
            target.socket.close(4003, `Bạn đã bị chủ phòng mời ra khỏi phòng #${room.code}.`);
          } catch {
            // ignore close errors
          }
          target.socket = null;
        }
        this.evictPlayer(room, targetId, `${target.name} đã bị chủ phòng mời ra khỏi phòng.`);
        break;
      }

      case 'match:start': {
        if (room.hostId !== player.id) return;
        if (room.matchState.phase !== 'lobby') return;
        if (player.botProfile || !player.connected) return;
        const ready = this.getReadyPlayers(room);
        if (ready.length < DEFAULT_GAME_CONFIG.minPlayers) {
          this.sendJson(ws, {
            type: 'toast',
            messages: [`Cần ít nhất ${DEFAULT_GAME_CONFIG.minPlayers} người chơi để bắt đầu.`],
          });
          return;
        }

        this.startMatch(room, ready);
        break;
      }

      case 'match:back_to_lobby': {
        if (room.hostId !== player.id || room.matchState.phase === 'lobby') return;
        if (room.matchState.phase === 'victory') {
          this.returnAfterMatch(room, player);
          return;
        }
        this.resetToLobby(room);
        this.notifyRoomDirectory(room);
        this.broadcastSync(room);
        break;
      }

      default:
        this.handleMatchAction(room, player, msg, config, now);
        break;
    }
  }

  private startMatch(room: ServerRoom, ready: ServerRoomPlayer[]): void {
    this.clearBotAutoStart(room);
    room.earlyTypingPlayers.clear();
    for (const p of room.players.values()) {
      if (!p.connected && !room.pendingResults.has(p.id)) room.waitingForNextLobby.add(p.id);
    }
    const setups: PlayerSetup[] = ready.map((p) => ({
      id: p.id,
      name: p.name,
      color: p.color,
      isGuest: p.isGuest,
      isBot: p.botProfile ? true : undefined,
      elo: p.elo,
      rankedGames: p.rankedGames,
      avatarDataUrl: p.skinCensored ? null : p.avatarDataUrl,
      avatarHash: p.skinCensored ? null : p.avatarHash,
      muted: p.muted,
      skinCensored: p.skinCensored,
      equippedTorsoId: p.equippedTorsoId,
      equippedHeadId: p.equippedHeadId,
    }));
    const config = resolveGameConfig(room.config);
    room.eloAppliedForMatch = false;
    room.disconnectedEarlyIds.clear();
    room.matchId = crypto.randomUUID();
    room.matchState = createInitialMatch(setups, config, undefined, { isRanked: room.isRanked });
    room.grabTargetingActorId = null;
    room.grabTargetingExpiresAt = null;
    room.grabBeatdown = null;
    this.startRoomSim(room);
    this.notifyRoomDirectory(room);
    this.broadcastSync(room, ['Trận đấu bắt đầu!'], [{ kind: 'floor' }]);
  }

  private handleMatchAction(
    room: ServerRoom,
    player: ServerRoomPlayer,
    msg: Record<string, unknown>,
    config: ResolvedConfig,
    now: number,
  ): void {
    switch (msg.type) {
      case 'match:typing': {
        if (player.muted) return;
        const { phase, earlyTypePenalized } = room.matchState;
        if (phase !== 'turn' && !(player.botProfile && phase === 'passing' && earlyTypePenalized)) return;
        const active = room.matchState.players[room.matchState.activePlayerIndex];
        if (!active || active.id !== player.id || !active.alive) return;
        if (now - player.lastTypingAt < 40) return;
        player.lastTypingAt = now;
        const raw = typeof msg.text === 'string' ? msg.text.slice(0, 64) : '';
        // Hide inked players' typed characters from opponents too
        const relayed = active.inkRemaining > 0 && raw.length > 0 ? '••••' : raw;
        this.broadcastJson(room, { type: 'typing', playerId: player.id, text: relayed }, player.id);
        break;
      }

      case 'match:early_type_penalty': {
        const ms = room.matchState;
        if (!config.earlyTypePenaltyEnabled || !isLiveMatch(ms)) return;
        const active = ms.players[ms.activePlayerIndex];
        if (ms.phase === 'turn' && active?.id === player.id) return;
        if (!ms.players.some((p) => p.id === player.id && p.alive)) return;
        room.earlyTypingPlayers.add(player.id);
        // During a pass, expose the penalty for the incoming holder immediately.
        if (ms.phase === 'passing' && active?.id === player.id && !ms.earlyTypePenalized) {
          room.matchState = { ...ms, earlyTypePenalized: true };
          this.broadcastSync(room);
        }
        break;
      }

      case 'match:submit_answer':
      case 'match:choose_answer': {
        const prev = room.matchState;
        const actor = prev.players[prev.activePlayerIndex];
        if (prev.phase !== 'turn' || !prev.currentQuestion || !actor?.alive || actor.id !== player.id) return;

        let rawInput: string;
        let confirmedChoice: { answer: QuestionAnswer; confidence: number } | undefined;
        if (msg.type === 'match:choose_answer') {
          const pending = this.getPendingAnswerChoice(room);
          if (!pending || pending.id !== msg.promptId || typeof msg.option !== 'number' || !Number.isInteger(msg.option)) return;
          const answer = pending.answers[msg.option];
          if (!answer) return;
          rawInput = pending.rawInput;
          confirmedChoice = { answer, confidence: pending.confidence };
        } else {
          if (now - player.lastAnswerAt < 120) return;
          rawInput = typeof msg.answer === 'string' ? msg.answer.normalize('NFC').trim().slice(0, 120) : '';
          if (!rawInput) return;
        }
        player.lastAnswerAt = now;
        room.pendingAnswerChoice = null;

        const grabTargetId =
          room.grabBeatdown &&
            room.grabBeatdown.actorId === player.id &&
            room.grabBeatdown.expiresAt > now
            ? room.grabBeatdown.targetId
            : null;

        const outcome = submitAnswerAction(prev, player.id, rawInput, config, grabTargetId, confirmedChoice);
        if (outcome.answerChoices) {
          room.pendingAnswerChoice = {
            id: crypto.randomUUID(),
            playerId: player.id,
            question: prev.currentQuestion,
            rawInput,
            answers: outcome.answerChoices.answers.sort((a, b) => answerLabelOrder.compare(a.canonical, b.canonical)),
            confidence: outcome.answerChoices.confidence,
          };
          this.broadcastJson(room, { type: 'typing', playerId: player.id, text: '' });
          this.broadcastSync(room);
          return;
        }
        if (outcome.state === prev && outcome.accepted === undefined) return;

        room.matchState = outcome.state;
        const sounds: ServerSoundCue[] = [];
        if (outcome.accepted) {
          sounds.push({ kind: 'correct', rarity: outcome.rarity ?? 1 });
          if (!player.isGuest && !player.botProfile) {
            const claim = outcome.state.claimedAnswers.at(-1);
            if (claim) this.achievementBuffer.add(answerAchievementUpdates(player.id, {
              questionId: prev.currentQuestion.id,
              answerId: claim.answerId,
              tier: getRarityStyle(claim.rarity).tier,
              previousBestStreak: prev.players[prev.activePlayerIndex].bestStreak,
              bestStreak: outcome.state.players[prev.activePlayerIndex].bestStreak,
            }));
          }
        } else if (outcome.accepted === false) {
          sounds.push({ kind: 'wrong' });
          if (outcome.state.phase === 'burn') {
            sounds.push({ kind: 'burn' });
          }
        }
        if (outcome.state.phase === 'floorEnd') {
          room.grabTargetingActorId = null;
          room.grabTargetingExpiresAt = null;
        }
        if (outcome.state.phase === 'victory') {
          this.stopRoomSim(room);
          room.grabTargetingActorId = null;
          room.grabTargetingExpiresAt = null;
          room.grabBeatdown = null;
          this.applyRankedVictoryElo(room);
          this.notifyRoomDirectory(room);
          sounds.push({ kind: 'victory' });
        }
        this.broadcastJson(room, { type: 'typing', playerId: player.id, text: '' });
        this.broadcastSync(room, outcome.messages, sounds);
        break;
      }

      case 'match:skip_turn': {
        if (!config.powerUpsEnabled) return;
        const prev = room.matchState;
        const outcome = useSkipTurnAbility(prev, player.id, config);
        if (outcome.state === prev) return;
        room.matchState = outcome.state;
        this.broadcastSync(room, outcome.messages, [{ kind: 'skip' }]);
        break;
      }

      case 'match:use_ink': {
        if (!config.powerUpsEnabled) return;
        const targetId = typeof msg.targetId === 'string' ? msg.targetId : '';
        if (!targetId) return;
        const prev = room.matchState;
        const outcome = useInkAbility(prev, player.id, targetId, config);
        if (outcome.state === prev) return;
        room.matchState = outcome.state;
        this.broadcastSync(room, outcome.messages, [{ kind: 'inkThrow' }]);
        break;
      }

      case 'match:activate_grab': {
        if (!config.powerUpsEnabled) return;
        if (room.grabBeatdown || room.grabTargetingActorId) return;
        const prev = room.matchState;
        const { outcome, activated } = activateGrabAbility(prev, player.id, config);
        if (!activated) return;
        room.matchState = outcome.state;
        room.grabTargetingActorId = player.id;
        room.grabTargetingExpiresAt = now + config.grabDurationSeconds * 1000;
        this.broadcastSync(room, outcome.messages, [{ kind: 'skip' }]);
        break;
      }

      case 'match:cancel_grab': {
        if (!config.powerUpsEnabled) return;
        if (room.grabTargetingActorId !== player.id || room.grabBeatdown) return;
        room.grabTargetingActorId = null;
        room.grabTargetingExpiresAt = null;
        room.matchState = {
          ...room.matchState,
          players: room.matchState.players.map((p) =>
            p.id === player.id
              ? { ...p, power: Math.min(config.powerBarMax, p.power + config.abilityCosts.grab) }
              : p,
          ),
        };
        this.broadcastSync(room, [`${player.name} đã hủy Túm.`]);
        break;
      }

      case 'match:select_grab_target': {
        if (!config.powerUpsEnabled) return;
        if (room.grabTargetingActorId !== player.id || room.grabBeatdown) return;
        const targetId = typeof msg.targetId === 'string' ? msg.targetId : '';
        const ms = room.matchState;
        const actor = ms.players.find((p) => p.id === player.id);
        const target = ms.players.find((p) => p.id === targetId);
        if (!actor?.alive || !isValidGrabTarget(actor.id, target)) return;

        room.grabTargetingActorId = null;
        room.grabTargetingExpiresAt = null;
        const grabStyleId = getEquippedGrabStyle(actor);
        room.grabBeatdown = {
          actorId: actor.id,
          targetId: target.id,
          expiresAt: now + config.grabDurationSeconds * 1000,
          styleId: grabStyleId,
        };
        this.broadcastSync(
          room,
          [`${actor.name} lao vào đấm ${target.name}!`],
          [{ kind: 'grabStart' }],
        );
        break;
      }

      default:
        break;
    }
  }

  private countConnected(room: ServerRoom): number {
    let n = 0;
    for (const p of room.players.values()) {
      if (p.connected) n++;
    }
    for (const s of room.spectators.values()) {
      if (s.connected) n++;
    }
    return n;
  }

  private onHumanPlayerConnected(room: ServerRoom): void {
    if (!room.bots) return;
    room.bots.expiresAt = null;
    this.updateBotAutoStart(room);
    if (isLiveMatch(room.matchState) && !this.activeSimCodes.has(room.code)) this.startRoomSim(room);
  }

  private evictSpectator(room: ServerRoom, spectatorId: string): void {
    const spectator = room.spectators.get(spectatorId);
    if (!spectator) return;
    const wasPendingOnly = Boolean(spectator.pendingJoin);
    if (spectator.disconnectTimer) {
      clearTimeout(spectator.disconnectTimer);
      spectator.disconnectTimer = null;
    }
    room.spectators.delete(spectatorId);
    if (!wasPendingOnly) {
      this.notifyRoomDirectory(room);
      this.broadcastSync(room);
    }
  }

  private appendLobbyChat(
    room: ServerRoom,
    entry: Omit<LobbyChatMessage, 'id' | 'timestamp'>,
  ): LobbyChatMessage {
    const msg: LobbyChatMessage = {
      id: crypto.randomUUID().slice(0, 12),
      timestamp: Date.now(),
      ...entry,
    };
    room.lobbyChat.push(msg);
    if (room.lobbyChat.length > 60) {
      room.lobbyChat.splice(0, room.lobbyChat.length - 60);
    }
    return msg;
  }

  private resetToLobby(room: ServerRoom): void {
    this.clearBotAutoStart(room);
    room.earlyTypingPlayers.clear();
    this.stopRoomSim(room);
    room.eloAppliedForMatch = false;
    room.disconnectedEarlyIds.clear();
    room.matchId = null;
    room.matchState = createLobbyStageState(room.isRanked);
    room.pendingAnswerChoice = null;
    room.waitingForNextLobby.clear();
    room.grabTargetingActorId = null;
    room.grabTargetingExpiresAt = null;
    room.grabBeatdown = null;
  }

  private clearHostReturnTimer(room: ServerRoom): void {
    if (room.hostReturnTimer) clearTimeout(room.hostReturnTimer);
    room.hostReturnTimer = null;
  }

  private returnAfterMatch(room: ServerRoom, player: ServerRoomPlayer): void {
    const hasOlderResults = room.pendingResults.has(player.id);
    if (room.matchState.phase === 'victory' && !hasOlderResults) {
      const results = room.matchState;
      if (!results.players.some((p) => p.id === player.id)) return;
      for (const participant of results.players) {
        const member = room.players.get(participant.id);
        if (member && !member.botProfile && !room.pendingResults.has(participant.id)) {
          room.pendingResults.set(participant.id, results);
        }
      }
      this.resetToLobby(room);
      if (room.hostId !== player.id && room.pendingResults.has(room.hostId)) {
        room.hostReturnTimer = setTimeout(() => {
          room.hostReturnTimer = null;
          const oldHost = room.players.get(room.hostId);
          if (oldHost && !oldHost.connected) {
            this.evictPlayer(room, oldHost.id);
            return;
          }
          const messages: string[] = [];
          this.ensureLobbyHost(room, messages);
          this.notifyRoomDirectory(room);
          this.broadcastSync(room, messages);
        }, REPLAY_HOST_GRACE_MS);
        room.hostReturnTimer.unref?.();
      }
    } else if (!hasOlderResults) {
      return;
    } else if (room.matchState.phase !== 'lobby') {
      room.waitingForNextLobby.add(player.id);
    }

    room.pendingResults.delete(player.id);
    if (room.hostId === player.id) this.clearHostReturnTimer(room);
    const messages: string[] = [];
    this.ensureLobbyHost(room, messages);
    this.updateBotAutoStart(room);
    this.notifyRoomDirectory(room);
    this.broadcastSync(room, messages);
  }

  private assignHost(room: ServerRoom, nextHost: ServerRoomPlayer, messages: string[]): void {
    room.hostId = nextHost.id;
    room.hostName = nextHost.name;
    nextHost.muted = false;
    const text = `${nextHost.name} trở thành chủ phòng.`;
    messages.push(text);
    if (room.matchState.phase === 'lobby') {
      this.appendLobbyChat(room, {
        senderId: 'system', senderName: 'Hệ thống', senderColor: '#5a4fd8', text, system: true,
      });
    }
  }

  private ensureLobbyHost(room: ServerRoom, messages: string[]): void {
    if (room.matchState.phase !== 'lobby' || room.hostReturnTimer) return;
    const host = room.players.get(room.hostId);
    if (host && !room.pendingResults.has(room.hostId)) return;
    const ready = [...room.players.values()].find((p) => !p.botProfile && p.connected && !room.pendingResults.has(p.id));
    if (ready) this.assignHost(room, ready, messages);
  }

  private evictPlayer(room: ServerRoom, playerId: string, customLeaveMessage?: string): void {
    const player = room.players.get(playerId);
    if (!player) return;
    const wasPendingOnly = Boolean(player.pendingJoin);
    const wasAwaitingReplay = room.pendingResults.has(playerId);
    if (player.disconnectTimer) {
      clearTimeout(player.disconnectTimer);
      player.disconnectTimer = null;
    }
    room.players.delete(playerId);
    room.earlyTypingPlayers.delete(playerId);
    room.pendingResults.delete(playerId);
    room.waitingForNextLobby.delete(playerId);

    const leaveMsg = customLeaveMessage || `${player.name} đã rời phòng.`;
    const messages: string[] = wasPendingOnly ? [] : [leaveMsg];
    if (!wasPendingOnly && room.matchState.phase === 'lobby') {
      this.appendLobbyChat(room, {
        senderId: 'system',
        senderName: 'Hệ thống',
        senderColor: '#5a4fd8',
        text: leaveMsg,
        system: true,
      });
    }
    if (room.hostId === playerId) {
      this.clearHostReturnTimer(room);
      const eligible = [...room.players.values()].filter((p) => !p.botProfile && !room.pendingResults.has(p.id) && !room.waitingForNextLobby.has(p.id));
      const nextHost = eligible.find((p) => p.connected) ?? (wasAwaitingReplay ? undefined : eligible[0]);
      if (nextHost) this.assignHost(room, nextHost, messages);
    }

    if (room.players.size === 0 || (room.bots?.expiresAt === null && !hasHumanPlayer(room))) {
      this.destroyRoom(room, `Phòng #${room.code} đã đóng vì không còn người chơi.`);
      return;
    }
    if (room.bots && !hasHumanPlayer(room, true)) this.stopRoomSim(room);

    if (
      room.matchState.phase !== 'lobby' &&
      room.matchState.phase !== 'victory' &&
      room.matchState.phase !== 'home' &&
      room.matchState.players.some((p) => p.id === playerId)
    ) {
      room.disconnectedEarlyIds.add(playerId);
      const config = resolveGameConfig(room.config);
      const outcome = eliminateDisconnectedPlayer(room.matchState, playerId, config);
      room.matchState = outcome.state;
      messages.push(...outcome.messages);
      if (room.grabTargetingActorId === playerId) {
        room.grabTargetingActorId = null;
        room.grabTargetingExpiresAt = null;
      }
      if (
        room.grabBeatdown &&
        (room.grabBeatdown.actorId === playerId || room.grabBeatdown.targetId === playerId)
      ) {
        room.grabBeatdown = null;
      }
      if (room.matchState.phase === 'victory') {
        this.stopRoomSim(room);
        this.applyRankedVictoryElo(room);
      }
    }

    if (room.matchState.phase === 'victory' && !room.matchState.players.some((p) => !p.isBot && room.players.has(p.id))) {
      // Players waiting in the lobby must not get stranded when everyone in the last match leaves.
      this.resetToLobby(room);
    }
    this.ensureLobbyHost(room, messages);
    this.updateBotAutoStart(room);
    if (messages.length > 0 || !wasPendingOnly) {
      this.notifyRoomDirectory(room);
      this.broadcastSync(room, messages);
    } else if (room.bots) {
      // Reopen the public seat when an HTTP-only join never connects.
      this.notifyRoomDirectory(room);
    }
  }

  private applyRankedVictoryElo(room: ServerRoom): void {
    if (!room.isRanked || room.eloAppliedForMatch || room.matchState.phase !== 'victory') return;
    room.eloAppliedForMatch = true;

    const participants = room.matchState.players.map((p) => {
      const store = !p.isGuest ? this.userEloStore.get(p.id) : undefined;
      return {
        playerId: p.id,
        elo: store?.elo ?? p.elo ?? BASELINE_ELO,
        rankedGames: store?.rankedGames ?? p.rankedGames ?? 0,
        isGuest: p.isGuest,
        alive: p.alive,
        health: p.health,
        correctAnswers: p.correctAnswers,
        bestStreak: p.bestStreak,
      };
    });

    const eloChanges: Record<string, EloChangeResult> = calculateRankedMatchElo(participants);
    if (Object.keys(eloChanges).length === 0) return;

    const dbParticipants: RankedMatchOutcomeParticipant[] = [];

    for (const [pid, change] of Object.entries(eloChanges)) {
      const prevStore = this.userEloStore.get(pid);
      const nextGames = (prevStore?.rankedGames ?? 0) + 1;
      this.userEloStore.set(pid, { elo: change.newElo, rankedGames: nextGames });

      const rp = room.players.get(pid);
      if (rp) {
        rp.elo = change.newElo;
        rp.rankedGames = nextGames;
      }

      const matchPlayer = room.matchState.players.find((mp) => mp.id === pid);
      dbParticipants.push({
        playerId: pid,
        eloBefore: change.oldElo,
        eloAfter: change.newElo,
        delta: change.delta,
        won: change.won,
        disconnectedEarly: room.disconnectedEarlyIds.has(pid),
        correctAnswers: matchPlayer?.correctAnswers ?? 0,
        bestStreak: matchPlayer?.bestStreak ?? 0,
      });
    }

    room.matchState = {
      ...room.matchState,
      isRanked: true,
      eloChanges,
      players: room.matchState.players.map((p) => {
        const change = eloChanges[p.id];
        if (!change) return p;
        return {
          ...p,
          elo: change.newElo,
          rankedGames: (p.rankedGames ?? 0) + 1,
        };
      }),
    };

    const matchId = `rm_${room.code}_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
    const job = Promise.all([
      this.userRepository.recordRankedMatchResults({
        matchId,
        roomCode: room.code,
        winnerId: room.matchState.winnerId,
        floorReached: room.matchState.floor,
        endedReason: room.disconnectedEarlyIds.size > 0 ? 'victory_with_disconnect' : 'victory',
        participants: dbParticipants,
      }),
      ...Object.entries(eloChanges).map(([pid, change]) => {
        const nextGames = this.userEloStore.get(pid)?.rankedGames ?? 1;
        return this.redisStore.setCachedElo(pid, { elo: change.newElo, rankedGames: nextGames });
      }),
    ])
      .then(() => undefined)
      .catch((err) => {
        console.error('Failed to persist ranked ELO outcome:', err);
      })
      .finally(() => {
        this.pendingPersistence.delete(job);
      });
    this.pendingPersistence.add(job);
  }

  private destroyRoom(room: ServerRoom, spectatorNotice?: string): void {
    this.clearBotAutoStart(room);
    this.stopRoomSim(room);
    this.botRooms.delete(room);
    this.clearHostReturnTimer(room);
    if (room.emptyCleanupTimer) {
      clearTimeout(room.emptyCleanupTimer);
      room.emptyCleanupTimer = null;
    }
    for (const p of room.players.values()) {
      if (p.disconnectTimer) clearTimeout(p.disconnectTimer);
      if (p.socket) {
        this.socketIndex.delete(p.socket);
      }
    }
    for (const s of room.spectators.values()) {
      if (s.disconnectTimer) clearTimeout(s.disconnectTimer);
      if (s.socket) {
        this.socketIndex.delete(s.socket);
        if (spectatorNotice && s.socket.readyState === 1) {
          this.sendJson(s.socket, { type: 'error', error: spectatorNotice });
          try {
            s.socket.close(1000, 'Room closed');
          } catch {
            // ignore close errors
          }
        }
      }
    }
    room.players.clear();
    room.spectators.clear();
    this.rooms.delete(room.code);
    this.onRoomDelete?.(room.code);
  }

  private startRoomSim(room: ServerRoom): void {
    const now = Date.now();
    room.lastSimAt = now;
    room.lastTickBroadcastAt = now;
    this.activeSimCodes.add(room.code);
    if (!this.simTickTimer) {
      this.simTickTimer = setInterval(() => {
        for (const code of Array.from(this.activeSimCodes)) {
          const r = this.rooms.get(code);
          if (!r) {
            this.activeSimCodes.delete(code);
            continue;
          }
          this.stepRoomSimulation(r);
        }
        if (this.activeSimCodes.size === 0 && this.simTickTimer) {
          clearInterval(this.simTickTimer);
          this.simTickTimer = null;
        }
      }, 50);
      this.simTickTimer.unref?.();
    }
  }

  private stopRoomSim(room: ServerRoom): void {
    this.activeSimCodes.delete(room.code);
    room.bots?.controller.reset((id) => this.clearBotTyping(room, id));
    if (this.activeSimCodes.size === 0 && this.simTickTimer) {
      clearInterval(this.simTickTimer);
      this.simTickTimer = null;
    }
  }

  private stepRoomSimulation(room: ServerRoom): void {
    const now = Date.now();
    const dtMs = Math.min(120, Math.max(10, now - room.lastSimAt));
    const dtSec = dtMs / 1000;
    room.lastSimAt = now;

    const prev = room.matchState;
    if (prev.phase === 'lobby' || prev.phase === 'home' || prev.phase === 'victory') {
      this.stopRoomSim(room);
      return;
    }

    const config = resolveGameConfig(room.config);
    let next: MatchState = prev;
    let importantChange = false;
    const queuedMessages: string[] = [];
    const sounds: ServerSoundCue[] = [];

    // 1. Validate / tick active Grab Targeting & Grab Beatdown
    if (room.grabTargetingActorId) {
      const actor = prev.players.find((p) => p.id === room.grabTargetingActorId);
      const expired =
        room.grabTargetingExpiresAt !== null && now >= room.grabTargetingExpiresAt;
      if (!actor?.alive || prev.phase === 'floorEnd' || expired) {
        room.grabTargetingActorId = null;
        room.grabTargetingExpiresAt = null;
        importantChange = true;
      }
    }
    if (room.grabBeatdown) {
      const bActor = prev.players.find((p) => p.id === room.grabBeatdown!.actorId);
      const bTarget = prev.players.find((p) => p.id === room.grabBeatdown!.targetId);
      if (!bActor?.alive || !isValidGrabTarget(bActor.id, bTarget)) {
        room.grabBeatdown = null;
        importantChange = true;
      } else if (now >= room.grabBeatdown.expiresAt) {
        const finished = room.grabBeatdown;
        room.grabBeatdown = null;
        importantChange = true;
        const grabOutcome = completeGrabBeatdown(next, finished.actorId, finished.targetId, config, finished.styleId);
        if (grabOutcome.state !== next) {
          next = grabOutcome.state;
          sounds.push({ kind: 'grabKnock' }, { kind: 'burn' });
        }
        queuedMessages.push(...grabOutcome.messages);
      }
    }

    // 2. Step turn / phase timers
    if (next.phase === 'passing') {
      const remMs = next.phaseDelayRemainingMs - dtMs;
      if (remMs <= 0) {
        next = finishPotPass(next, config);
        importantChange = true;
      } else {
        next = { ...next, phaseDelayRemainingMs: remMs };
      }
    } else if (next.phase === 'burn') {
      const remMs = next.phaseDelayRemainingMs - dtMs;
      if (remMs <= 0) {
        next = finishBurnAndPassPot(next, config);
        importantChange = true;
      } else {
        next = { ...next, phaseDelayRemainingMs: remMs };
      }
    } else if (next.phase === 'floorEnd') {
      const remMs = next.phaseDelayRemainingMs - dtMs;
      if (remMs <= 0) {
        const res = advanceToNextFloor(next, config);
        next = res.state;
        room.grabTargetingActorId = null;
        room.grabTargetingExpiresAt = null;
        queuedMessages.push(...res.messages);
        if (next.floor > prev.floor) {
          sounds.push({ kind: 'floor' });
          room.matchState = next;
          this.notifyRoomDirectory(room);
        }
        importantChange = true;
      } else {
        next = { ...next, phaseDelayRemainingMs: remMs };
      }
    } else if (next.phase === 'turn') {
      const nextFloorRem = Math.max(0, next.floorTimeRemaining - dtSec);
      const nextTurnRem = Math.max(0, next.turnTimeRemaining - dtSec);
      const ticked: MatchState = {
        ...next,
        floorTimeRemaining: nextFloorRem,
        turnTimeRemaining: nextTurnRem,
      };
      if (nextTurnRem <= 0) {
        const burnOutcome = triggerTimeoutBurn(ticked, config);
        next = burnOutcome.state;
        queuedMessages.push(...burnOutcome.messages);
        sounds.push({ kind: 'burn' });
        importantChange = true;
      } else if (nextFloorRem <= 0) {
        next = enterFloorEnd(ticked, 'Timer', config);
        importantChange = true;
      } else {
        next = ticked;
      }
    }

    if (next.phase === 'turn' && prev.phase !== 'turn') {
      const holder = next.players[next.activePlayerIndex];
      if (holder && room.earlyTypingPlayers.delete(holder.id) && !next.earlyTypePenalized) {
        const turnDuration = computeTurnDuration(next.floorBaseTurnTimer, next.accumulatedTurnReduction, true, config);
        next = { ...next, earlyTypePenalized: true, turnDuration, turnTimeRemaining: turnDuration };
      }
    }

    if (next.phase === 'floorEnd' && room.grabTargetingActorId) {
      room.grabTargetingActorId = null;
      room.grabTargetingExpiresAt = null;
      importantChange = true;
    }

    // 3. Tick active Ink timers
    if (next.phase !== 'victory' && next.players.some((p) => p.inkRemaining > 0)) {
      next = {
        ...next,
        players: next.players.map((p) => {
          if (p.inkRemaining <= 0) return p;
          const nextRemaining = p.alive ? Math.max(0, p.inkRemaining - dtSec) : 0;
          return {
            ...p,
            inkRemaining: nextRemaining,
            inkStyleId: nextRemaining > 0 ? p.inkStyleId ?? DEFAULT_INK_STYLE_ID : null,
          };
        }),
      };
    }

    room.matchState = next;

    if (next.phase === 'victory') {
      this.stopRoomSim(room);
      room.grabTargetingActorId = null;
      room.grabTargetingExpiresAt = null;
      room.grabBeatdown = null;
      this.applyRankedVictoryElo(room);
      this.notifyRoomDirectory(room);
      sounds.push({ kind: 'victory' });
      importantChange = true;
    }

    if (importantChange || queuedMessages.length > 0 || sounds.length > 0) {
      room.lastTickBroadcastAt = now;
      this.broadcastSync(room, queuedMessages, sounds);
    } else if (now - room.lastTickBroadcastAt >= 180) {
      room.lastTickBroadcastAt = now;
      this.broadcastSync(room, undefined, undefined, true);
    }

    if (!room.bots || !isLiveMatch(next)) return;
    room.bots.controller.step(next, config, now, (id) => room.players.get(id)?.botProfile,
      Boolean(room.grabBeatdown || room.grabTargetingActorId),
      (id, action) => this.handleBotAction(room, id, action, config, now));
  }

  private clearBotTyping(room: ServerRoom, id: string): void {
    this.broadcastJson(room, { type: 'typing', playerId: id, text: '' });
  }

  private handleBotAction(room: ServerRoom, id: string, action: BotAction, config: ResolvedConfig, now: number): void {
    const bot = room.players.get(id);
    if (!bot?.botProfile) return;
    if (action.type === 'match:typing' && !action.text) {
      this.clearBotTyping(room, id);
    } else if (action.type === 'bot:grab') {
      this.handleMatchAction(room, bot, { type: 'match:activate_grab' }, config, now);
      this.handleMatchAction(room, bot, { type: 'match:select_grab_target', targetId: action.targetId }, config, now);
    } else {
      this.handleMatchAction(room, bot, action, config, now);
    }
  }

  private getPendingAnswerChoice(room: ServerRoom): PendingAnswerChoice | null {
    const pending = room.pendingAnswerChoice;
    if (pending) {
      const state = room.matchState;
      const actor = state.players[state.activePlayerIndex];
      if (state.phase !== 'turn' || state.currentQuestion !== pending.question || !actor?.alive || actor.id !== pending.playerId) {
        room.pendingAnswerChoice = null;
        return null;
      }
    }
    return pending;
  }

  private buildSyncPayload(
    room: ServerRoom,
    messages?: string[],
    sounds?: ServerSoundCue[],
    snapshot?: MatchState,
    answerChoice?: AnswerChoicePrompt,
  ): string {
    const now = Date.now();
    const slimMatch = sanitizeMatchStateForClient(snapshot ?? room.matchState);
    const slimMatchPlayers = slimMatch.players.map((p) => {
      const rp = room.players.get(p.id);
      const hash = p.skinCensored ? null : rp?.avatarHash ?? p.avatarHash ?? null;
      return {
        ...p,
        avatarHash: hash,
        avatarDataUrl: p.skinCensored || !hash ? null : `/api/avatars/${hash}`,
      };
    });
    return JSON.stringify({
      type: 'sync',
      room: serializeRoomSession(room, { slimAvatars: true }),
      ...(isLiveMatch(slimMatch) && room.matchId ? { matchId: room.matchId } : {}),
      ...(answerChoice ? { answerChoice } : {}),
      ...(slimMatch.phase === 'lobby' ? { lobbyChat: room.lobbyChat } : {}),
      matchState: {
        ...slimMatch,
        players: slimMatchPlayers,
      },
      grabTargetingActorId: snapshot ? null : room.grabTargetingActorId,
      grabBeatdown: !snapshot && room.grabBeatdown
        ? {
          actorId: room.grabBeatdown.actorId,
          targetId: room.grabBeatdown.targetId,
          remainingMs: Math.max(0, room.grabBeatdown.expiresAt - now),
          styleId: room.grabBeatdown.styleId,
        }
        : null,
      ...(messages && messages.length > 0 ? { messages } : {}),
      ...(sounds && sounds.length > 0 ? { sounds } : {}),
    });
  }

  private broadcastSync(
    room: ServerRoom,
    messages?: string[],
    sounds?: ServerSoundCue[],
    tickOnly = false,
  ): void {
    const pending = this.getPendingAnswerChoice(room);
    const raw = this.buildSyncPayload(room, messages, sounds);
    let resultsPayloads: Map<MatchState, string> | undefined;
    let waitingPayload: string | undefined;
    for (const p of room.players.values()) {
      if (p.socket && p.socket.readyState === 1) {
        const results = room.pendingResults.get(p.id);
        if (results) {
          if (tickOnly) continue;
          resultsPayloads ??= new Map();
          let frozen = resultsPayloads.get(results);
          if (frozen === undefined) {
            frozen = this.buildSyncPayload(room, undefined, undefined, results);
            resultsPayloads.set(results, frozen);
          }
          p.socket.send(frozen);
        } else if (room.waitingForNextLobby.has(p.id)) {
          if (tickOnly) continue;
          waitingPayload ??= this.buildSyncPayload(room, undefined, undefined, createLobbyStageState(room.isRanked));
          p.socket.send(waitingPayload);
        } else if (pending?.playerId === p.id) {
          p.socket.send(this.buildSyncPayload(room, messages, sounds, undefined, {
            id: pending.id,
            options: pending.answers.map((answer) => answer.canonical),
          }));
        } else {
          p.socket.send(raw);
        }
      }
    }
    for (const s of room.spectators.values()) {
      if (s.socket && s.socket.readyState === 1) {
        s.socket.send(raw);
      }
    }
  }

  private broadcastJson(room: ServerRoom, payload: unknown, exceptPlayerId?: string): void {
    const raw = JSON.stringify(payload);
    for (const p of room.players.values()) {
      if (exceptPlayerId && p.id === exceptPlayerId) continue;
      if (p.socket && p.socket.readyState === 1) {
        p.socket.send(raw);
      }
    }
    for (const s of room.spectators.values()) {
      if (exceptPlayerId && s.id === exceptPlayerId) continue;
      if (s.socket && s.socket.readyState === 1) {
        s.socket.send(raw);
      }
    }
  }

  private sendJson(ws: WebSocket, payload: unknown): void {
    if (ws.readyState === 1) {
      ws.send(JSON.stringify(payload));
    }
  }
}
