/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { TURN_WARNING_SECONDS } from './audio/sampledAudio';
import { soundFx } from './audio/soundFx';
import { AvatarSide } from './components/AvatarPainter';
import { GameHud, DragAbilityMode } from './components/GameHud';
import { HomeScreen } from './components/HomeScreen';
import { InventoryModal } from './components/InventoryModal';
import { LobbyPanel } from './components/LobbyPanel';
import { SakugaToastVariant } from './components/SakugaBridge';
import { VictoryScreen } from './components/VictoryScreen';
import { getCosmeticById, LOADOUT_KEY_BY_SLOT, sanitizeLoadout, type CosmeticItemId, type InventoryItem, type InventorySnapshot } from './config/cosmetics';
import {
  DEFAULT_ROOM_OVERRIDES,
  type QuestionPackOption,
  RoomConfigOverrides,
  resolveGameConfig,
} from './config/gameConfig';
import {
  ActiveMatchResume,
  clearAuthenticatedSession,
  createHostedRoomSession,
  ensureGuestSession,
  getAuthenticatedToken,
  joinRandomPublicRoom,
  joinRankedMatchmakingQueue,
  joinRoomWithCode,
  leaveRankedMatchmakingQueue,
  listAvailablePublicRooms,
  listQuestionPacks,
  loadActiveMatchResume,
  loadCachedGuestProfile,
  pollRankedMatchmakingQueue,
  PublicRoomListing,
  RankedQueueStatus,
  RoomSession,
  RoomSocketClient,
  saveActiveMatchResume,
  saveCachedGuestProfile,
  ServerSoundCue,
  setAuthenticatedSession,
  toClientRoomSession,
  UserProfile,
} from './data/multiplayerService';
import { getInkActor, getOffTurnGrabActor, isValidGrabTarget } from './engine/gameLogic';
import { AnswerChoicePrompt, GamePhase, LobbyChatMessage, MatchState, PlayerSetup } from './engine/gameTypes';
import {
  equipAuthenticatedItem,
  fetchAuthenticatedInventory,
  fetchAuthenticatedProfile,
  logoutDiscordSession,
  restoreSession,
  sanitizeUsername,
  saveAuthenticatedProfile,
  ServerSession,
  startDiscordOAuthPopup,
  unequipAuthenticatedSlot,
} from './lib/authClient';
import { inferToastVariant, ToastNotice } from './lib/toastVariant';
import { GrabBeatdownInfo } from './scene/sceneConstants';
import { TowerScene } from './scene/TowerScene';

function createStageMatchState(phase: Extract<GamePhase, 'home' | 'lobby'>): MatchState {
  return {
    phase,
    floor: 1,
    cutStep: 0,
    players: [],
    activePlayerIndex: 0,
    previousHolderIndex: null,
    currentQuestion: null,
    usedQuestionIds: [],
    claimedAnswers: [],
    floorDuration: 0,
    floorTimeRemaining: 0,
    requiredAnswers: 0,
    hpLossPenalty: 0,
    floorBaseTurnTimer: 15,
    accumulatedTurnReduction: 0,
    turnDuration: 15,
    turnTimeRemaining: 15,
    earlyTypePenalized: false,
    phaseDelayRemainingMs: 0,
    lastFloorEndReason: null,
    lastResolutionBanner: null,
    winnerId: null,
    lastEffect: null,
    lastAnswerSpeech: null,
  };
}

function playServerSounds(cues: ServerSoundCue[] | undefined): void {
  if (!cues || cues.length === 0) return;
  for (const cue of cues) {
    switch (cue.kind) {
      case 'correct':
        soundFx.playCorrect(cue.rarity ?? 1);
        break;
      case 'wrong':
        soundFx.playWrong();
        break;
      case 'burn':
        soundFx.playBurnSplash();
        break;
      case 'floor':
        soundFx.playFloorFanfare();
        break;
      case 'skip':
        soundFx.playSkipToss();
        break;
      case 'inkThrow':
        soundFx.playInkThrow();
        break;
      case 'grabStart':
        soundFx.playCollision(0.75);
        break;
      case 'grabKnock':
        soundFx.playCollision(1);
        break;
    }
  }
}

function getUiControl(target: EventTarget | null) {
  return target instanceof Element ? target.closest('button, sakuga-button, sakuga-toggle') : null;
}

export default function App() {
  const [initialResume] = useState(loadActiveMatchResume);
  const [recoveringMatch, setRecoveringMatch] = useState(initialResume !== null);
  const [userProfile, setUserProfile] = useState<UserProfile>(loadCachedGuestProfile);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [homeNotice, setHomeNotice] = useState<ToastNotice | null>(null);
  const [publicRooms, setPublicRooms] = useState<PublicRoomListing[]>([]);
  const [questionPacks, setQuestionPacks] = useState<QuestionPackOption[] | null>(null);
  const [roomsLoading, setRoomsLoading] = useState(false);
  const [rankedQueue, setRankedQueue] = useState<RankedQueueStatus>({ status: 'idle' });
  const [matchmakingBusy, setMatchmakingBusy] = useState(false);
  const [inventoryOpen, setInventoryOpen] = useState(false);
  const [inventoryLoading, setInventoryLoading] = useState(false);
  const [equippingItemId, setEquippingItemId] = useState<CosmeticItemId | null>(null);
  const [inventoryError, setInventoryError] = useState<string | null>(null);
  const inventoryRequestRef = useRef(0);
  const equipInFlightRef = useRef<string | null>(null);

  const [roomSession, setRoomSession] = useState<RoomSession | null>(null);
  const [players, setPlayers] = useState<PlayerSetup[]>([]);
  const [roomConfig, setRoomConfig] = useState<RoomConfigOverrides>(() => ({
    ...DEFAULT_ROOM_OVERRIDES,
    abilityCosts: { ...DEFAULT_ROOM_OVERRIDES.abilityCosts },
    questionPacks: [...DEFAULT_ROOM_OVERRIDES.questionPacks],
  }));

  const [matchState, setMatchState] = useState<MatchState>(() => createStageMatchState('home'));
  const [answerInput, setAnswerInput] = useState('');
  const [answerChoice, setAnswerChoice] = useState<AnswerChoicePrompt | null>(null);
  const [dragMode, setDragMode] = useState<DragAbilityMode>('none');
  const [grabActorId, setGrabActorId] = useState<string | null>(null);
  const [inkActorId, setInkActorId] = useState<string | null>(null);
  const [highlightedTargetId, setHighlightedTargetId] = useState<string | null>(null);
  const [spectateTargetId, setSpectateTargetId] = useState<string>('auto');
  const [grabBeatdown, setGrabBeatdown] = useState<GrabBeatdownInfo | null>(null);
  const [victoryRevealReady, setVictoryRevealReady] = useState(false);
  const [screenShake, setScreenShake] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [toastQueue, setToastQueue] = useState<ToastNotice[]>([]);
  const [muted, setMuted] = useState(false);
  const [avatarPreviewSide, setAvatarPreviewSide] = useState<AvatarSide>('front');
  const [typingByPlayer, setTypingByPlayer] = useState<Record<string, string>>({});
  const [lobbyMessages, setLobbyMessages] = useState<LobbyChatMessage[]>([]);
  const [cameraHintDismissed, setCameraHintDismissed] = useState(false);

  type HudStage = 'home' | 'lobby' | 'game' | 'victory' | 'none';
  const [renderedStage, setRenderedStage] = useState<HudStage>('home');
  const [stageExiting, setStageExiting] = useState(false);

  const toastSeqRef = useRef(1);
  const matchStateRef = useRef(matchState);
  matchStateRef.current = matchState;
  const userProfileRef = useRef(userProfile);
  userProfileRef.current = userProfile;
  const grabBeatdownRef = useRef(grabBeatdown);
  grabBeatdownRef.current = grabBeatdown;
  const socketRef = useRef<RoomSocketClient | null>(null);
  const cloudSyncTimerRef = useRef<number | null>(null);
  const recordedVictoryRef = useRef<string | null>(null);

  const config = useMemo(() => resolveGameConfig(roomConfig), [roomConfig]);

  const setPlayerTyping = useCallback((playerId: string, text: string) => {
    setTypingByPlayer((prev) => {
      if (!text) {
        if (!(playerId in prev)) return prev;
        const next = { ...prev };
        delete next[playerId];
        return next;
      }
      if (prev[playerId] === text) return prev;
      return { ...prev, [playerId]: text };
    });
  }, []);

  const pushToasts = useCallback((messages: string[], variant?: SakugaToastVariant) => {
    const clean = messages.map((m) => m.trim()).filter(Boolean);
    if (clean.length === 0) return;
    setToastQueue((prev) => {
      const next = clean.map((text) => ({
        id: toastSeqRef.current++,
        text,
        variant: variant ?? inferToastVariant(text),
      }));
      return [...prev.slice(-12), ...next];
    });
  }, []);

  const pushHomeNotice = useCallback(
    (text: string, variant: SakugaToastVariant = 'error') => {
      const clean = text.trim();
      if (!clean) return;
      setAuthError(clean);
      setHomeNotice({ id: toastSeqRef.current++, text: clean, variant });
    },
    [],
  );

  const clearHomeNotice = useCallback(() => {
    setAuthError(null);
    setHomeNotice(null);
  }, []);

  const refreshRooms = useCallback(async () => {
    setRoomsLoading(true);
    try {
      const list = await listAvailablePublicRooms();
      setPublicRooms(list);
    } finally {
      setRoomsLoading(false);
    }
  }, []);

  // Periodically refresh public rooms while browsing Home screen
  useEffect(() => {
    if (matchState.phase !== 'home') return;
    const timer = window.setInterval(() => {
      refreshRooms().catch(() => { });
    }, 5000);
    return () => window.clearInterval(timer);
  }, [matchState.phase, refreshRooms]);

  useEffect(() => {
    const controller = new AbortController();
    listQuestionPacks(controller.signal).then(
      (packs) => { if (!controller.signal.aborted) setQuestionPacks(packs); },
      () => { if (!controller.signal.aborted) setQuestionPacks([]); },
    );
    return () => controller.abort();
  }, []);

  useEffect(() => {
    return () => {
      if (cloudSyncTimerRef.current !== null) {
        window.clearTimeout(cloudSyncTimerRef.current);
      }
      leaveRankedMatchmakingQueue().catch(() => { });
      socketRef.current?.disconnect();
      socketRef.current = null;
    };
  }, []);

  const handleUpdateProfile = useCallback(
    (patch: Partial<Pick<UserProfile, 'username' | 'avatarDataUrl'>>) => {
      setUserProfile((prev) => {
        const next: UserProfile = {
          ...prev,
          ...patch,
          username:
            patch.username !== undefined ? patch.username.slice(0, 24) : prev.username,
        };
        saveCachedGuestProfile(next);

        if (next.isAuthenticated) {
          if (cloudSyncTimerRef.current !== null) {
            window.clearTimeout(cloudSyncTimerRef.current);
          }
          cloudSyncTimerRef.current = window.setTimeout(() => {
            const token = getAuthenticatedToken();
            if (!token) return;
            saveAuthenticatedProfile(token, {
              username: next.username,
              accentColor: next.accentColor,
              avatarDataUrl: next.avatarDataUrl,
            }).catch(() => { });
          }, 420);
        }

        if (socketRef.current) {
          socketRef.current.updateProfile({
            ...(patch.username !== undefined ? { name: next.username } : {}),
            ...(patch.avatarDataUrl !== undefined ? { avatarDataUrl: next.avatarDataUrl } : {}),
          });
        }
        return next;
      });
    },
    [],
  );

  const applyServerSession = useCallback(
    (token: string, serverProf: ServerSession['profile']) => {
      inventoryRequestRef.current++;
      equipInFlightRef.current = null;
      setEquippingItemId(null);
      setInventoryLoading(false);
      setInventoryError(null);
      setAuthenticatedSession(serverProf.id, token);
      setUserProfile({
        id: serverProf.id,
        username: serverProf.username,
        accentColor: serverProf.accentColor,
        avatarDataUrl: serverProf.avatarDataUrl,
        isAuthenticated: true,
        email: null,
        elo: serverProf.elo,
        peakElo: serverProf.peakElo,
        rankedGames: serverProf.rankedGames,
        rankedWins: serverProf.rankedWins,
        ...sanitizeLoadout(serverProf),
        inventoryItems: [],
      });
      refreshRooms().catch(() => { });
    },
    [refreshRooms],
  );

  const handleDiscordLogin = useCallback(async () => {
    setAuthBusy(true);
    clearHomeNotice();
    try {
      const { token, profile } = await startDiscordOAuthPopup();
      applyServerSession(token, profile);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Discord sign-in failed.';
      if (!msg.includes('popup-closed-by-user')) {
        pushHomeNotice(msg.includes('Discord') ? msg : 'Không thể đăng nhập Discord. Vui lòng thử lại.');
      }
    } finally {
      setAuthBusy(false);
    }
  }, [applyServerSession, clearHomeNotice, pushHomeNotice]);

  const handleDiscordLogout = useCallback(async () => {
    setAuthBusy(true);
    clearHomeNotice();
    inventoryRequestRef.current++;
    setInventoryOpen(false);
    setInventoryLoading(false);
    setInventoryError(null);
    try {
      await logoutDiscordSession(getAuthenticatedToken());
      clearAuthenticatedSession();
      equipInFlightRef.current = null;
      setEquippingItemId(null);
      const guest = loadCachedGuestProfile();
      const { playerId } = await ensureGuestSession().catch(() => ({ playerId: guest.id }));
      setUserProfile({ ...guest, id: playerId, isAuthenticated: false });
      refreshRooms().catch(() => { });
    } catch {
      pushHomeNotice('Không thể đăng xuất.');
    } finally {
      setAuthBusy(false);
    }
  }, [refreshRooms, clearHomeNotice, pushHomeNotice]);

  const applyInventory = useCallback((playerId: string, token: string, { items, ...loadout }: InventorySnapshot) => {
    setUserProfile((prev) => prev.id === playerId && getAuthenticatedToken() === token
      ? { ...prev, ...loadout, inventoryItems: items }
      : prev);
  }, []);

  const rewardToken = userProfile.isAuthenticated ? getAuthenticatedToken() : null;
  const handleItemsReceived = useCallback((items: InventoryItem[]) => {
    setUserProfile((prev) => {
      if (!rewardToken || getAuthenticatedToken() !== rewardToken || prev.id !== userProfile.id) return prev;
      const known = new Set(prev.inventoryItems.map(({ id }) => id));
      return { ...prev, inventoryItems: [...prev.inventoryItems, ...items.filter(({ id }) => !known.has(id))] };
    });
  }, [rewardToken, userProfile.id]);

  const handleCloseInventory = useCallback(() => setInventoryOpen(false), []);

  const handleOpenInventory = useCallback(async () => {
    const { id, isAuthenticated } = userProfileRef.current;
    const token = getAuthenticatedToken();
    if (!token || !isAuthenticated) {
      pushHomeNotice('Đăng nhập Discord để mở Kho đồ Sakuga.', 'warning');
      return;
    }
    setInventoryError(null);
    setInventoryOpen(true);
    if (equipInFlightRef.current) return;
    const requestId = ++inventoryRequestRef.current;
    const isCurrent = () => inventoryRequestRef.current === requestId && getAuthenticatedToken() === token;
    setInventoryLoading(true);
    try {
      const inventory = await fetchAuthenticatedInventory(token);
      if (isCurrent()) applyInventory(id, token, inventory);
    } catch (err) {
      if (isCurrent()) {
        setUserProfile((prev) => prev.id === id ? { ...prev, inventoryItems: [] } : prev);
        setInventoryError(err instanceof Error ? err.message : 'Không thể tải kho đồ.');
      }
    } finally {
      if (isCurrent()) setInventoryLoading(false);
    }
  }, [applyInventory, pushHomeNotice]);

  const handleEquipCosmetic = useCallback(async (itemId: CosmeticItemId) => {
    const profile = userProfileRef.current;
    const { id, isAuthenticated, inventoryItems } = profile;
    const token = getAuthenticatedToken();
    const item = getCosmeticById(itemId);
    if (!token || !isAuthenticated || !item || equipInFlightRef.current || !inventoryItems.some((owned) => owned.id === itemId)) return;
    const unequip = profile[LOADOUT_KEY_BY_SLOT[item.slot]] === itemId;
    inventoryRequestRef.current++;
    equipInFlightRef.current = token;
    setInventoryLoading(false);
    setEquippingItemId(itemId);
    setInventoryError(null);
    try {
      const updated = await (unequip ? unequipAuthenticatedSlot(token, item.slot) : equipAuthenticatedItem(token, itemId));
      if (getAuthenticatedToken() === token) applyInventory(id, token, updated);
    } catch (err) {
      if (getAuthenticatedToken() === token) {
        setInventoryError(err instanceof Error ? err.message : 'Không thể lưu trang bị.');
      }
    } finally {
      if (equipInFlightRef.current === token) {
        equipInFlightRef.current = null;
        setEquippingItemId(null);
      }
    }
  }, [applyInventory]);

  const connectToRoomSession = useCallback(
    (session: RoomSession | ActiveMatchResume, resolvedPlayerId: string) => {
      socketRef.current?.leave();
      socketRef.current = null;
      const resume = 'matchId' in session ? session : null;
      let awaitingResume = resume !== null;
      let savedMatchId: string | undefined;

      setUserProfile((prev) =>
        prev.id === resolvedPlayerId ? prev : { ...prev, id: resolvedPlayerId },
      );
      if (!('matchId' in session)) {
        saveActiveMatchResume(null);
        setRoomSession(session);
        setPlayers(session.players);
        setRoomConfig(session.config);
        const lobby = createStageMatchState('lobby');
        matchStateRef.current = lobby;
        setMatchState(lobby);
      }
      setAnswerInput('');
      setAnswerChoice(null);
      setDragMode('none');
      setGrabActorId(null);
      setInkActorId(null);
      setHighlightedTargetId(null);
      setSpectateTargetId('auto');
      setGrabBeatdown(null);
      setVictoryRevealReady(false);
      setToastQueue([]);
      setTypingByPlayer({});
      setLobbyMessages([]);

      const profile = userProfileRef.current;
      setRankedQueue({ status: 'idle' });
      recordedVictoryRef.current = null;
      socketRef.current = new RoomSocketClient(
        session.code,
        {
          name: sanitizeUsername(profile.username),
          avatarDataUrl: profile.avatarDataUrl,
          ...(profile.isAuthenticated
            ? { elo: profile.elo, rankedGames: profile.rankedGames }
            : {}),
        },
        {
          onSync: (payload, localId) => {
            if (awaitingResume) {
              awaitingResume = false;
              setRecoveringMatch(false);
              setRenderedStage('game');
              setStageExiting(false);
            }
            setUserProfile((prev) => (prev.id === localId ? prev : { ...prev, id: localId }));
            const nextSession = toClientRoomSession(payload.room, localId);
            const liveMatchId = !nextSession.isSpectator && payload.matchState.players.some((p) => p.id === localId)
              ? payload.matchId
              : undefined;
            if (liveMatchId !== savedMatchId) {
              setAnswerInput('');
              savedMatchId = liveMatchId;
              saveActiveMatchResume(liveMatchId ? { code: nextSession.code, playerId: localId, matchId: liveMatchId } : null);
            }
            setRoomSession(nextSession);
            setPlayers(nextSession.players);
            setRoomConfig(nextSession.config);
            if (Array.isArray(payload.lobbyChat)) {
              setLobbyMessages(payload.lobbyChat);
            }

            matchStateRef.current = payload.matchState;
            setMatchState(payload.matchState);
            setAnswerChoice((prev) => prev?.id === payload.answerChoice?.id ? prev : payload.answerChoice ?? null);
            setGrabActorId(payload.grabTargetingActorId ?? null);
            setGrabBeatdown(payload.grabBeatdown ?? null);

            const resolved = resolveGameConfig(nextSession.config);
            if (!resolved.powerUpsEnabled || nextSession.isSpectator) {
              setDragMode('none');
              setInkActorId(null);
              setHighlightedTargetId(null);
            } else if (payload.grabTargetingActorId === localId) {
              setDragMode('grab');
              setInkActorId(null);
            } else if (!payload.grabTargetingActorId) {
              setDragMode((prev) => (prev === 'grab' ? 'none' : prev));
            }

            if (payload.messages && payload.messages.length > 0) {
              pushToasts(payload.messages);
            }
            if (payload.sounds && payload.sounds.length > 0) {
              playServerSounds(payload.sounds);
            }
          },
          onChatHistory: setLobbyMessages,
          onLobbyChat: (message) => {
            setLobbyMessages((prev) => {
              if (prev.some((m) => m.id === message.id)) return prev;
              return [...prev.slice(-59), message];
            });
          },
          onTyping: (pid, text) => {
            setPlayerTyping(pid, text);
          },
          onToasts: (messages) => {
            pushToasts(messages);
          },
          onError: (errMsg) => {
            if (!awaitingResume) pushHomeNotice(errMsg);
            setRecoveringMatch(false);
            saveActiveMatchResume(null);
            socketRef.current?.disconnect();
            socketRef.current = null;
            setAnswerChoice(null);
            setRoomSession(null);
            setPlayers([]);
            setLobbyMessages([]);
            setHighlightedTargetId(null);
            setSpectateTargetId('auto');
            const home = createStageMatchState('home');
            matchStateRef.current = home;
            setMatchState(home);
            refreshRooms().catch(() => { });
          },
        },
        { spectate: 'isSpectator' in session && session.isSpectator, resumeMatchId: resume?.matchId },
      );
    },
    [pushToasts, setPlayerTyping, refreshRooms, pushHomeNotice],
  );

  useEffect(() => {
    let active = true;
    setAuthBusy(true);
    refreshRooms().catch(() => { });
    void (async () => {
      let resuming = false;
      try {
        const session = await restoreSession();
        if (!active) return;
        let playerId: string;
        if (session) {
          applyServerSession(session.token, session.profile);
          playerId = session.profile.id;
        } else {
          ({ playerId } = await ensureGuestSession());
          if (!active) return;
          setUserProfile((prev) => prev.isAuthenticated ? prev : { ...prev, id: playerId });
        }
        if (initialResume?.playerId === playerId && !socketRef.current) {
          connectToRoomSession(initialResume, playerId);
          resuming = true;
        }
      } catch {
        // The next room action can retry guest session creation.
      } finally {
        if (active) {
          setAuthBusy(false);
          if (!resuming) {
            if (initialResume && !socketRef.current) saveActiveMatchResume(null);
            setRecoveringMatch(false);
          }
        }
      }
    })();
    return () => { active = false; };
  }, [applyServerSession, connectToRoomSession, initialResume, refreshRooms]);

  const handleCreateRoom = useCallback(
    async (opts?: { isPrivate?: boolean }) => {
      clearHomeNotice();
      const cleanProfile: UserProfile = {
        ...userProfileRef.current,
        username: sanitizeUsername(userProfileRef.current.username),
      };
      setUserProfile(cleanProfile);
      saveCachedGuestProfile(cleanProfile);
      try {
        const { session, playerId } = await createHostedRoomSession(cleanProfile, {
          isPublic: !opts?.isPrivate,
        });
        connectToRoomSession(session, playerId);
      } catch (err) {
        pushHomeNotice(err instanceof Error ? err.message : 'Không thể tạo phòng.');
      }
    },
    [connectToRoomSession, clearHomeNotice, pushHomeNotice],
  );

  const handleJoinPublicRoom = useCallback(
    async (listing: PublicRoomListing, opts?: { spectate?: boolean }) => {
      clearHomeNotice();
      const res = await joinRoomWithCode(listing.code, opts);
      if (res.session && res.playerId) {
        connectToRoomSession(res.session, res.playerId);
      } else {
        pushHomeNotice(res.error || 'Không thể vào phòng.');
        refreshRooms().catch(() => { });
      }
    },
    [connectToRoomSession, refreshRooms, clearHomeNotice, pushHomeNotice],
  );

  const handleJoinRandomRoom = useCallback(async () => {
    clearHomeNotice();
    setMatchmakingBusy(true);
    const cleanProfile: UserProfile = {
      ...userProfileRef.current,
      username: sanitizeUsername(userProfileRef.current.username),
    };
    setUserProfile(cleanProfile);
    saveCachedGuestProfile(cleanProfile);
    try {
      const { session, playerId } = await joinRandomPublicRoom(cleanProfile);
      connectToRoomSession(session, playerId);
    } catch (err) {
      pushHomeNotice(err instanceof Error ? err.message : 'Không thể tìm phòng ngẫu nhiên.');
    } finally {
      setMatchmakingBusy(false);
    }
  }, [connectToRoomSession, clearHomeNotice, pushHomeNotice]);

  const handleJoinRankedQueue = useCallback(async () => {
    clearHomeNotice();
    const cleanProfile: UserProfile = {
      ...userProfileRef.current,
      username: sanitizeUsername(userProfileRef.current.username),
    };
    if (!cleanProfile.isAuthenticated) {
      pushHomeNotice('Tài khoản khách không thể tham gia Đấu Xếp Hạng. Vui lòng đăng nhập Discord.');
      return;
    }
    setUserProfile(cleanProfile);
    setMatchmakingBusy(true);
    try {
      const status = await joinRankedMatchmakingQueue(cleanProfile);
      if (status.status === 'matched') {
        connectToRoomSession(status.room, status.playerId);
      } else {
        soundFx.samples.playUi('select');
        setRankedQueue(status);
      }
    } catch (err) {
      pushHomeNotice(err instanceof Error ? err.message : 'Không thể vào hàng chờ Xếp Hạng.');
    } finally {
      setMatchmakingBusy(false);
    }
  }, [connectToRoomSession, clearHomeNotice, pushHomeNotice]);

  const handleCancelRankedQueue = useCallback(async () => {
    setRankedQueue({ status: 'idle' });
    await leaveRankedMatchmakingQueue();
  }, []);

  useEffect(() => {
    if (rankedQueue.status !== 'waiting' || matchState.phase !== 'home') return;
    const timer = window.setInterval(async () => {
      try {
        const next = await pollRankedMatchmakingQueue();
        if (next.status === 'matched') {
          connectToRoomSession(next.room, next.playerId);
        } else {
          setRankedQueue(next);
        }
      } catch {
        // ignore transient poll failures
      }
    }, 1100);
    return () => window.clearInterval(timer);
  }, [rankedQueue.status, matchState.phase, connectToRoomSession]);

  const handleJoinRoomByCode = useCallback(
    async (code: string): Promise<string | null> => {
      const res = await joinRoomWithCode(code);
      if (res.session && res.playerId) {
        connectToRoomSession(res.session, res.playerId);
        return null;
      }
      return res.error || 'Không tìm thấy phòng phù hợp.';
    },
    [connectToRoomSession],
  );

  const handleChangeConfig = useCallback((nextCfg: RoomConfigOverrides) => {
    setRoomConfig(nextCfg);
    socketRef.current?.updateConfig({
      maxPlayers: nextCfg.maxPlayers,
      secondsPerAnswer: nextCfg.secondsPerAnswer,
      questionPacks: nextCfg.questionPacks,
      powerUpsEnabled: nextCfg.powerUpsEnabled,
    });
  }, []);

  const handleChangeRoomPrivacy = useCallback((isPublic: boolean) => {
    setRoomSession((prev) => (prev ? { ...prev, isPublic } : prev));
    socketRef.current?.updateConfig({ isPublic });
  }, []);

  const handleRenameRoom = useCallback((name: string) => {
    socketRef.current?.renameRoom(name);
  }, []);

  const handleToggleMute = useCallback(() => {
    const next = !muted;
    soundFx.setMuted(next);
    setMuted(next);
  }, [muted]);

  const handleStartMatch = useCallback(() => {
    socketRef.current?.startMatch();
  }, []);

  const handleSendChat = useCallback((text: string) => {
    socketRef.current?.sendLobbyChat(text);
  }, []);

  const handleCameraInteraction = useCallback(() => setCameraHintDismissed(true), []);

  const handleToggleMutePlayer = useCallback((targetId: string) => {
    socketRef.current?.toggleMutePlayer(targetId);
  }, []);

  const handleToggleCensorSkin = useCallback((targetId: string) => {
    socketRef.current?.toggleCensorSkin(targetId);
  }, []);

  const handleKickPlayer = useCallback((targetId: string) => {
    socketRef.current?.kickPlayer(targetId);
  }, []);

  const handleJoinAsPlayer = useCallback(() => {
    socketRef.current?.joinAsPlayer();
  }, []);

  const handleQuitToLobby = useCallback(() => {
    socketRef.current?.backToLobby();
  }, []);

  const handlePlayAgain = useCallback(() => {
    socketRef.current?.playAgain();
  }, []);

  const handleBackToHome = useCallback(() => {
    saveActiveMatchResume(null);
    socketRef.current?.leave();
    socketRef.current = null;
    setRoomSession(null);
    setPlayers([]);
    setLobbyMessages([]);
    const home = createStageMatchState('home');
    matchStateRef.current = home;
    setMatchState(home);
    setAnswerInput('');
    setAnswerChoice(null);
    setDragMode('none');
    setGrabActorId(null);
    setInkActorId(null);
    setHighlightedTargetId(null);
    setSpectateTargetId('auto');
    setGrabBeatdown(null);
    setVictoryRevealReady(false);
    setToastQueue([]);
    setTypingByPlayer({});
    refreshRooms().catch(() => { });
  }, [refreshRooms]);

  const activePlayer = matchState.players[matchState.activePlayerIndex];
  const activeHolderId = activePlayer?.id ?? null;
  const isMatchLive =
    matchState.phase !== 'home' &&
    matchState.phase !== 'lobby' &&
    matchState.phase !== 'victory';

  const inkActorPlayer = inkActorId
    ? matchState.players.find((p) => p.id === inkActorId) ?? null
    : null;
  const inkTargetingValid =
    isMatchLive &&
    Boolean(inkActorId) &&
    Boolean(inkActorPlayer?.alive) &&
    (inkActorPlayer?.power ?? 0) >= config.abilityCosts.ink;

  useEffect(() => {
    if (inkActorId && !inkTargetingValid) {
      setInkActorId(null);
      setDragMode((prev) => (prev === 'ink' ? 'none' : prev));
    }
  }, [inkActorId, inkTargetingValid]);

  // A new question invalidates the draft; pot passes, burns and ability changes do not.
  useEffect(() => setAnswerInput(''), [matchState.floor, matchState.currentQuestion?.id]);

  useEffect(() => {
    if (matchState.phase !== 'victory') {
      setVictoryRevealReady(false);
      recordedVictoryRef.current = null;
      return;
    }

    const prof = userProfileRef.current;
    const eloChange = matchState.isRanked ? matchState.eloChanges?.[prof.id] : undefined;
    const victoryKey = `${roomSession?.code ?? 'room'}_${matchState.floor}_${matchState.winnerId ?? 'none'}`;
    if (prof.isAuthenticated && eloChange && recordedVictoryRef.current !== victoryKey) {
      recordedVictoryRef.current = victoryKey;
      setUserProfile((prev) => ({
        ...prev,
        elo: eloChange.newElo,
        peakElo: Math.max(prev.peakElo, eloChange.newElo),
        rankedGames: prev.rankedGames + 1,
        rankedWins: prev.rankedWins + (eloChange.won ? 1 : 0),
      }));
      const token = getAuthenticatedToken();
      if (token) {
        window.setTimeout(() => {
          fetchAuthenticatedProfile(token)
            .then((fresh) => {
              setUserProfile((prev) =>
                prev.id === fresh.id
                  ? {
                    ...prev,
                    elo: fresh.elo,
                    peakElo: fresh.peakElo,
                    rankedGames: fresh.rankedGames,
                    rankedWins: fresh.rankedWins,
                  }
                  : prev,
              );
            })
            .catch(() => { });
        }, 350);
      }
    }

    const timer = window.setTimeout(() => {
      setVictoryRevealReady(true);
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [matchState.phase, matchState.isRanked, matchState.eloChanges, matchState.floor, matchState.winnerId, roomSession?.code]);

  // Sync local player's live typing into local 3D bubble & broadcast to server
  const localIsActiveTurn =
    !roomSession?.isSpectator &&
    matchState.phase === 'turn' &&
    activeHolderId === userProfile.id && activePlayer?.alive === true;
  const musicTrack = matchState.phase === 'victory' ? 'victory' : isMatchLive ? 'game' : null;
  const turnWarningActive = localIsActiveTurn && activePlayer?.alive === true &&
    matchState.turnTimeRemaining > 0 && matchState.turnTimeRemaining <= TURN_WARNING_SECONDS;
  const floorTransition = matchState.phase === 'floorEnd';

  // No music for now just sound effects
  // useEffect(() => {
  //   soundFx.samples.setMusic(musicTrack, matchState.floor);
  // }, [musicTrack, matchState.floor]);

  useEffect(() => {
    soundFx.samples.setTurnWarning(turnWarningActive);
  }, [turnWarningActive]);

  useEffect(() => {
    if (floorTransition) soundFx.samples.playUi('transition');
  }, [floorTransition]);

  // useEffect(() => () => {
  //   soundFx.samples.setMusic(null);
  //   soundFx.samples.setTurnWarning(false);
  // }, []);

  useEffect(() => {
    if (localIsActiveTurn) {
      setPlayerTyping(userProfile.id, answerInput);
      socketRef.current?.sendTyping(answerInput);
    } else {
      setPlayerTyping(userProfile.id, '');
    }
  }, [localIsActiveTurn, userProfile.id, answerInput, setPlayerTyping]);

  const handleEarlyTypePenalty = useCallback(() => {
    if (!config.earlyTypePenaltyEnabled) return;
    socketRef.current?.reportEarlyTypePenalty();
  }, [config.earlyTypePenaltyEnabled]);

  const handleSubmitAnswer = useCallback(() => {
    const trimmed = answerInput.trim();
    if (!trimmed) return;
    const prev = matchStateRef.current;
    if (prev.phase !== 'turn') return;
    const actor = prev.players[prev.activePlayerIndex];
    if (!actor?.alive || actor.id !== userProfileRef.current.id) return;

    setPlayerTyping(actor.id, '');
    setAnswerInput('');
    socketRef.current?.submitAnswer(trimmed);
  }, [answerInput, setPlayerTyping]);

  const handleChooseAnswer = useCallback((promptId: string, option: number) => {
    setAnswerInput('');
    socketRef.current?.chooseAnswer(promptId, option);
  }, []);

  const handleCompleteInk = useCallback((targetId: string) => {
    setDragMode('none');
    setInkActorId(null);
    setHighlightedTargetId(null);
    socketRef.current?.useInk(targetId);
  }, []);

  const handleInkImpact = useCallback(() => {
    soundFx.playInkSplash();
  }, []);

  const handleCompleteGrab = useCallback((targetId: string) => {
    const target = matchStateRef.current.players.find((p) => p.id === targetId);
    if (!isValidGrabTarget(userProfileRef.current.id, target)) return;
    setDragMode('none');
    setHighlightedTargetId(null);
    socketRef.current?.selectGrabTarget(targetId);
  }, []);

  const handleSkipTurn = useCallback(() => {
    setDragMode('none');
    setInkActorId(null);
    setHighlightedTargetId(null);
    socketRef.current?.skipTurn();
  }, []);

  const shakeTimeoutRef = useRef<number | null>(null);
  const handleCollisionImpact = useCallback((strength: number) => {
    soundFx.playCollision(strength);
    const px = Math.round(strength * 14);
    setScreenShake({
      x: Math.round((Math.random() - 0.5) * 2 * px),
      y: Math.round((Math.random() - 0.5) * 2 * px),
    });
    if (shakeTimeoutRef.current !== null) window.clearTimeout(shakeTimeoutRef.current);
    shakeTimeoutRef.current = window.setTimeout(() => {
      setScreenShake({ x: 0, y: 0 });
    }, 95);
  }, []);

  const handleToggleDragMode = useCallback(
    (mode: 'grab' | 'ink') => {
      if (!config.powerUpsEnabled) return;
      if (mode === 'grab') {
        if (grabBeatdownRef.current) return;
        if (dragMode === 'grab') {
          setDragMode('none');
          socketRef.current?.cancelGrab();
          return;
        }
        const actor = getOffTurnGrabActor(
          matchStateRef.current,
          config,
          userProfileRef.current.id,
        );
        if (!actor) return;
        setInkActorId(null);
        socketRef.current?.activateGrab();
        return;
      }

      if (dragMode === 'ink') {
        setDragMode('none');
        setInkActorId(null);
        return;
      }
      const actor = getInkActor(matchStateRef.current, config, userProfileRef.current.id);
      if (!actor) return;
      setInkActorId(actor.id);
      setDragMode('ink');
    },
    [dragMode, config],
  );

  const previewPlayers = useMemo(() => {
    if (matchState.phase === 'home') {
      return [
        {
          id: userProfile.id,
          name: sanitizeUsername(userProfile.username),
          color: '#8f8df7',
          avatarDataUrl: userProfile.avatarDataUrl,
          equippedTorsoId: userProfile.equippedTorsoId,
          equippedHeadId: userProfile.equippedHeadId,
        },
      ];
    }
    return players;
  }, [matchState.phase, userProfile, players]);

  const targetStage: HudStage =
    matchState.phase === 'home'
      ? 'home'
      : matchState.phase === 'lobby'
        ? roomSession
          ? 'lobby'
          : 'none'
        : matchState.phase === 'victory'
          ? victoryRevealReady
            ? 'victory'
            : 'none'
          : 'game';

  useEffect(() => {
    if (targetStage === renderedStage) {
      setStageExiting(false);
      return;
    }
    if (renderedStage === 'none') {
      setStageExiting(false);
      setRenderedStage(targetStage);
      return;
    }
    soundFx.samples.playUi('transition');
    setStageExiting(true);
    const timer = window.setTimeout(() => {
      setRenderedStage(targetStage);
      setStageExiting(false);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [targetStage, renderedStage]);

  const frozenLobbyRef = useRef<{
    roomSession: RoomSession;
    players: PlayerSetup[];
    roomConfig: RoomConfigOverrides;
    lobbyMessages: LobbyChatMessage[];
  } | null>(null);
  if (matchState.phase === 'lobby' && roomSession) {
    frozenLobbyRef.current = { roomSession, players, roomConfig, lobbyMessages };
  }

  const frozenGameRef = useRef<MatchState | null>(null);
  if (
    matchState.phase !== 'home' &&
    matchState.phase !== 'lobby' &&
    matchState.phase !== 'victory'
  ) {
    frozenGameRef.current = matchState;
  }

  const frozenVictoryRef = useRef<MatchState | null>(null);
  if (matchState.phase === 'victory') {
    frozenVictoryRef.current = matchState;
  }

  const activeLobbyData =
    matchState.phase === 'lobby' && roomSession
      ? { roomSession, players, roomConfig, lobbyMessages }
      : frozenLobbyRef.current;
  const activeGameMatchState =
    matchState.phase !== 'home' &&
      matchState.phase !== 'lobby' &&
      matchState.phase !== 'victory'
      ? matchState
      : frozenGameRef.current;
  const activeVictoryMatchState =
    matchState.phase === 'victory' ? matchState : frozenVictoryRef.current;
  const rewardStage = !recoveringMatch && !stageExiting && !inventoryOpen && renderedStage === targetStage &&
    (renderedStage === 'home' || renderedStage === 'lobby') ? renderedStage : null;

  return (
    <main
      className="relative w-screen h-screen overflow-hidden select-none transition-transform duration-75"
      onPointerDownCapture={() => soundFx.samples.resumeMusic()}
      onKeyDownCapture={() => soundFx.samples.resumeMusic()}
      onClickCapture={(event) => {
        soundFx.samples.resumeMusic();
        const control = getUiControl(event.target);
        if (!stageExiting && !floorTransition && control &&
          !control.matches(':disabled, [disabled], [aria-disabled="true"], [data-stage-transition]')) {
          soundFx.samples.playUi('select');
        }
      }}
      onPointerOverCapture={(event) => {
        if (event.pointerType === 'touch') return;
        const control = getUiControl(event.target);
        if (control && control !== getUiControl(event.relatedTarget) &&
          !control.matches(':disabled, [disabled], [aria-disabled="true"]')) {
          soundFx.samples.playUi('hover');
        }
      }}
      style={
        screenShake.x !== 0 || screenShake.y !== 0
          ? { transform: `translate3d(${screenShake.x}px, ${screenShake.y}px, 0)` }
          : undefined
      }
    >
      <TowerScene
        matchState={matchState}
        maxHealth={config.maxHealth}
        powerBarMax={config.powerBarMax}
        dragMode={dragMode}
        grabActorId={grabActorId}
        inkActorId={inkActorId}
        grabBeatdown={grabBeatdown}
        onCompleteGrab={handleCompleteGrab}
        onCompleteInk={handleCompleteInk}
        onInkImpact={handleInkImpact}
        onCollisionImpact={handleCollisionImpact}
        lobbyPreviewPlayers={previewPlayers}
        homePreviewSide={avatarPreviewSide}
        typingByPlayer={typingByPlayer}
        highlightedTargetId={highlightedTargetId}
        spectateTargetId={roomSession?.isSpectator ? spectateTargetId : null}
        onMatchCameraInteraction={handleCameraInteraction}
      />

      {recoveringMatch && <div role="status" className="sk-panel fixed left-1/2 top-5 z-10 -translate-x-1/2 px-4 py-2 text-sm font-bold">Đang trở lại trận đấu…</div>}
      {!recoveringMatch && renderedStage !== 'none' && (
        <div
          key={renderedStage}
          className={`fixed inset-0 z-[5] pointer-events-none ${stageExiting ? 'sk-hud-exit' : 'sk-hud-enter'
            }`}
        >
          {renderedStage === 'home' && (
            <HomeScreen
              profile={userProfile}
              authBusy={authBusy}
              authError={authError}
              homeNotice={homeNotice}
              onDismissAuthError={clearHomeNotice}
              publicRooms={publicRooms}
              questionPacks={questionPacks ?? []}
              roomsLoading={roomsLoading}
              rankedQueue={rankedQueue}
              matchmakingBusy={matchmakingBusy}
              avatarSide={avatarPreviewSide}
              onAvatarSideChange={setAvatarPreviewSide}
              onUpdateProfile={handleUpdateProfile}
              onDiscordLogin={handleDiscordLogin}
              onDiscordLogout={handleDiscordLogout}
              onCreateRoom={handleCreateRoom}
              onJoinRandomRoom={handleJoinRandomRoom}
              onJoinRankedQueue={handleJoinRankedQueue}
              onCancelRankedQueue={handleCancelRankedQueue}
              onJoinPublicRoom={handleJoinPublicRoom}
              onJoinRoomByCode={handleJoinRoomByCode}
              onRefreshRooms={refreshRooms}
              onOpenInventory={handleOpenInventory}
            />
          )}

          {renderedStage === 'lobby' && activeLobbyData && (
            <LobbyPanel
              roomSession={activeLobbyData.roomSession}
              localPlayerId={userProfile.id}
              players={activeLobbyData.players}
              roomConfig={activeLobbyData.roomConfig}
              questionPacks={questionPacks}
              lobbyMessages={activeLobbyData.lobbyMessages}
              onChangeConfig={handleChangeConfig}
              onChangePrivacy={handleChangeRoomPrivacy}
              onRenameRoom={handleRenameRoom}
              onSendChat={handleSendChat}
              onToggleMutePlayer={handleToggleMutePlayer}
              onToggleCensorSkin={handleToggleCensorSkin}
              onKickPlayer={handleKickPlayer}
              onJoinAsPlayer={handleJoinAsPlayer}
              onStartMatch={handleStartMatch}
              onBackHome={handleBackToHome}
              canOpenInventory={userProfile.isAuthenticated}
              onOpenInventory={handleOpenInventory}
              muted={muted}
              onToggleMute={handleToggleMute}
              shortcutsDisabled={inventoryOpen}
              toastQueue={toastQueue}
            />
          )}

          {renderedStage === 'game' && activeGameMatchState && (
            <GameHud
              matchState={activeGameMatchState}
              localPlayerId={userProfile.id}
              isHost={roomSession?.isHost ?? false}
              isSpectator={roomSession?.isSpectator ?? false}
              spectatorCount={roomSession?.spectators?.length ?? 0}
              roomCode={roomSession?.code}
              config={config}
              answerInput={answerInput}
              onAnswerInputChange={setAnswerInput}
              onSubmitAnswer={handleSubmitAnswer}
              answerChoice={answerChoice}
              onChooseAnswer={handleChooseAnswer}
              onEarlyTypePenalty={handleEarlyTypePenalty}
              chatMessages={lobbyMessages}
              onSendChat={handleSendChat}
              chatDisabled={!isMatchLive}
              onToggleMutePlayer={handleToggleMutePlayer}
              onToggleCensorSkin={handleToggleCensorSkin}
              cameraHintDismissed={cameraHintDismissed}
              dragMode={dragMode}
              grabActorId={grabActorId}
              inkActorId={inkActorId}
              grabBeatdown={grabBeatdown}
              onToggleDragMode={handleToggleDragMode}
              onCompleteGrab={handleCompleteGrab}
              onCompleteInk={handleCompleteInk}
              highlightedTargetId={highlightedTargetId}
              onHighlightedTargetChange={setHighlightedTargetId}
              spectateTargetId={spectateTargetId}
              onSpectateTargetChange={setSpectateTargetId}
              shortcutsDisabled={inventoryOpen}
              onSkipTurn={handleSkipTurn}
              onQuitToLobby={handleQuitToLobby}
              onQuitToHome={handleBackToHome}
              toastQueue={toastQueue}
              muted={muted}
              onToggleMute={handleToggleMute}
            />
          )}

          {renderedStage === 'victory' && activeVictoryMatchState && (
            <VictoryScreen
              matchState={activeVictoryMatchState}
              config={config}
              isSpectator={roomSession?.isSpectator ?? false}
              onPlayAgain={handlePlayAgain}
              onBackHome={handleBackToHome}
            />
          )}
        </div>
      )}

      <InventoryModal
        key={userProfile.id}
        open={inventoryOpen && userProfile.isAuthenticated}
        profile={userProfile}
        loading={inventoryLoading}
        busyItemId={equippingItemId}
        error={inventoryError}
        onEquip={handleEquipCosmetic}
        onClose={handleCloseInventory}
      />
    </main>
  );
}
