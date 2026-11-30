import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { JSDOM } from 'jsdom';
import WebSocket from 'ws';
import { startIsolatedTestServer, type TestServerHandle } from './serverTestHarness.ts';

describe('Frontend <-> Backend Integration E2E (multiplayerService + React UI + live server.ts)', () => {
  let srv: TestServerHandle;
  let cleanupGlobals: (() => void) | null = null;

  before(async () => {
    srv = await startIsolatedTestServer();

    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: srv.baseUrl,
      pretendToBeVisual: true,
    });

    const origFetch = globalThis.fetch;
    const origValues = {
      window: globalThis.window,
      document: globalThis.document,
      localStorage: globalThis.localStorage,
      WebSocket: globalThis.WebSocket,
      HTMLElement: globalThis.HTMLElement,
      Event: globalThis.Event,
      CustomEvent: globalThis.CustomEvent,
      KeyboardEvent: globalThis.KeyboardEvent,
      fetch: origFetch,
      IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
    };

    Object.assign(globalThis, {
      window: dom.window,
      document: dom.window.document,
      localStorage: dom.window.localStorage,
      WebSocket,
      HTMLElement: dom.window.HTMLElement,
      Event: dom.window.Event,
      CustomEvent: dom.window.CustomEvent,
      KeyboardEvent: dom.window.KeyboardEvent,
      IS_REACT_ACT_ENVIRONMENT: true,
      fetch: (input: RequestInfo | URL, init?: RequestInit) => {
        if (typeof input === 'string' && input.startsWith('/')) {
          return origFetch(`${srv.baseUrl}${input}`, init);
        }
        return origFetch(input, init);
      },
    });

    // Also attach WebSocket onto dom.window for modules referencing window.WebSocket
    (dom.window as unknown as { WebSocket: typeof WebSocket }).WebSocket = WebSocket;

    cleanupGlobals = () => {
      Object.assign(globalThis, origValues);
      dom.window.close();
    };
  });

  after(async () => {
    cleanupGlobals?.();
    await srv.stop();
  });

  it('connects real RoomSocketClient & multiplayerService functions to live server.ts and syncs UI components', async () => {
    const React = await import('react');
    const { act } = React;
    const { createRoot } = await import('react-dom/client');
    const {
      ensureGuestSession,
      createHostedRoomSession,
      joinRoomWithCode,
      listAvailablePublicRooms,
      loadCachedGuestProfile,
      RoomSocketClient,
      toClientRoomSession,
    } = await import('../../src/data/multiplayerService.ts');
    const { DEFAULT_ROOM_OVERRIDES, resolveGameConfig } = await import('../../src/config/gameConfig.ts');
    const { HomeScreen } = await import('../../src/components/HomeScreen.tsx');
    const { LobbyPanel } = await import('../../src/components/LobbyPanel.tsx');
    const { GameHud } = await import('../../src/components/GameHud.tsx');
    const { VictoryScreen } = await import('../../src/components/VictoryScreen.tsx');
    const { SERVER_QUESTIONS } = await import('../../server/questionBank.ts');

    // 1. Host initializes real guest session via multiplayerService
    const hostCreds = await ensureGuestSession();
    const hostProfile = { ...loadCachedGuestProfile(), id: hostCreds.playerId, username: 'UiHost' };
    const { session: hostRoom } = await createHostedRoomSession(hostProfile, { isPublic: true });

    let hostLatestSync: Parameters<ConstructorParameters<typeof RoomSocketClient>[2]['onSync']>[0] | null = null;
    const hostChats: Array<{ text: string }> = [];

    const hostSocket = new RoomSocketClient(
      hostRoom.code,
      { name: hostProfile.username, avatarDataUrl: null },
      {
        onSync: (payload) => {
          hostLatestSync = payload;
        },
        onLobbyChat: (m) => hostChats.push(m),
        onTyping: () => {},
        onToasts: () => {},
        onError: () => {},
      },
    );

    const waitUntil = async (fn: () => boolean, label: string, timeoutMs = 4000) => {
      const end = Date.now() + timeoutMs;
      while (Date.now() < end) {
        if (fn()) return;
        await new Promise((r) => setTimeout(r, 40));
      }
      throw new Error(`Timed out waiting for: ${label}`);
    };

    await waitUntil(() => Boolean(hostLatestSync && hostLatestSync.room.players.length === 1), 'host WS sync');

    // 2. Guest joins via real listAvailablePublicRooms + joinRoomWithCode
    // Use separate token for peer guest over TestWsClient so guestSessionCache isn't overwritten
    const g2Res = await fetch(`${srv.baseUrl}/api/session/guest`, { method: 'POST' });
    const g2Creds = (await g2Res.json()) as { playerId: string; token: string };

    const publicList = await listAvailablePublicRooms();
    assert.ok(publicList.some((r) => r.code === hostRoom.code));

    const badCodeCheck = await joinRoomWithCode('BAD!@#');
    assert.ok(badCodeCheck.error);

    // Mount HomeScreen with live publicRooms and check rendered listing
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        React.createElement(HomeScreen, {
          profile: hostProfile,
          authBusy: false,
          authError: null,
          publicRooms: publicList,
          roomsLoading: false,
          rankedQueue: { status: 'idle' },
          matchmakingBusy: false,
          onUpdateProfile: () => {},
          onDiscordLogin: () => {},
          onDiscordLogout: () => {},
          onCreateRoom: () => {},
          onJoinRandomRoom: () => {},
          onJoinRankedQueue: () => {},
          onCancelRankedQueue: () => {},
          onJoinPublicRoom: () => {},
          onJoinRoomByCode: async () => null,
          onRefreshRooms: () => {},
        }),
      );
    });

    assert.ok(container.textContent?.includes(hostRoom.code), 'HomeScreen must display live public room code');
    assert.ok(container.textContent?.includes('Vào Ngẫu Nhiên'), 'HomeScreen must include Join Random button');
    assert.ok(container.textContent?.includes('Đấu Xếp Hạng'), 'HomeScreen must include Ranked Queue button');

    // Connect peer G2 via WebSocket
    const { TestWsClient } = await import('./serverTestHarness.ts');
    const wsPeer = await TestWsClient.connectAndAuth(srv.wsUrl, {
      token: g2Creds.token,
      roomCode: hostRoom.code,
      profile: { name: 'UiGuest', avatarDataUrl: 'data:image/png;base64,QUJD' },
    });

    await waitUntil(() => Boolean(hostLatestSync && hostLatestSync.room.players.length === 2), '2 players in lobby');

    // 3. Render LobbyPanel with live server sync & test UI controls (censor skin, chat, powerUps toggle)
    let configSent = false;
    await act(async () => {
      const synced = hostLatestSync!;
      root.render(
        React.createElement(LobbyPanel, {
          roomSession: toClientRoomSession(synced.room, hostCreds.playerId),
          localPlayerId: hostCreds.playerId,
          players: synced.room.players,
          roomConfig: synced.room.config,
          lobbyMessages: synced.lobbyChat ?? [],
          onChangeConfig: (cfg) => {
            configSent = true;
            hostSocket.updateConfig(cfg);
          },
          onChangePrivacy: (isPublic) => hostSocket.updateConfig({ isPublic }),
          onSendChat: (text) => hostSocket.sendLobbyChat(text),
          onToggleMutePlayer: (id) => hostSocket.toggleMutePlayer(id),
          onToggleCensorSkin: (id) => hostSocket.toggleCensorSkin(id),
          onKickPlayer: (id) => hostSocket.kickPlayer(id),
          onStartMatch: () => hostSocket.startMatch(),
          onBackHome: () => {},
        }),
      );
    });

    assert.ok(container.textContent?.includes('Chat Phòng Chờ'));
    assert.ok(
      container.querySelector('sakuga-toggle[label="Power Ups Enable"]'),
      'LobbyPanel must render <sakuga-toggle label="Power Ups Enable">',
    );
    assert.ok(
      container.querySelector('sakuga-toggle[label="Phòng riêng tư"]'),
      'LobbyPanel must render <sakuga-toggle label="Phòng riêng tư">',
    );

    // Click Censor Skin button in LobbyPanel DOM
    const censorBtn = container.querySelector(`button[aria-label*="Ẩn skin trắng"]`) as HTMLButtonElement | null;
    assert.ok(censorBtn, 'Host LobbyPanel should render censor skin button for non-host peer');
    await act(async () => {
      censorBtn.click();
    });

    await waitUntil(
      () => Boolean(hostLatestSync?.room.players.some((p) => p.id === g2Creds.playerId && p.skinCensored)),
      'censor skin sync after DOM click',
    );

    // Send Lobby Chat via LobbyPanel DOM form
    const chatInput = container.querySelector('input[aria-label="Tin nhắn phòng chờ"]') as HTMLInputElement;
    assert.ok(chatInput);
    await act(async () => {
      const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
      nativeSetter.call(chatInput, 'Chào từ E2E UI');
      chatInput.dispatchEvent(new window.Event('input', { bubbles: true }));
    });
    const chatForm = chatInput.closest('form')!;
    await act(async () => {
      chatForm.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    });
    await waitUntil(() => hostChats.some((c) => c.text === 'Chào từ E2E UI'), 'lobby chat echo via WS');

    // Disable powerUpsEnabled via RoomSocketClient & start match
    hostSocket.updateConfig({ ...DEFAULT_ROOM_OVERRIDES, powerUpsEnabled: false });
    await waitUntil(() => hostLatestSync?.room.config.powerUpsEnabled === false, 'powerUpsEnabled=false sync');
    assert.equal(configSent, false); // sanity check we called socket directly

    hostSocket.startMatch();
    await waitUntil(() => hostLatestSync?.matchState.phase === 'turn', 'match start turn phase');

    // 4. Render GameHud with powerUpsEnabled=false and verify HUD adapts (hides Grab/Ink/Skip, keeps HP heal & Sakuga card class)
    const liveMatch = hostLatestSync!.matchState;
    const liveCfg = resolveGameConfig(hostLatestSync!.room.config);
    assert.equal(liveCfg.powerUpsEnabled, false);

    await act(async () => {
      root.render(
        React.createElement(GameHud, {
          matchState: liveMatch,
          localPlayerId: hostCreds.playerId,
          config: liveCfg,
          answerInput: '',
          onAnswerInputChange: () => {},
          onSubmitAnswer: () => {},
          onEarlyTypePenalty: () => {},
          dragMode: 'none',
          grabActorId: null,
          inkActorId: null,
          grabBeatdown: null,
          onToggleDragMode: () => {},
          onSkipTurn: () => {},
          onQuitToLobby: () => {},
          onQuitToHome: () => {},
          toastQueue: [],
          muted: false,
          onToggleMute: () => {},
        }),
      );
    });

    assert.ok(container.querySelector('.sk-card-swap'), 'GameHud question card must use .sk-card-swap Sakuga transition');
    assert.ok(container.textContent?.includes('Hồi HP'), 'HP heal status must remain visible when powerUpsEnabled=false');
    assert.equal(container.querySelector('button[aria-label="Túm"]'), null, 'Grab button must hide when powerUpsEnabled=false');
    assert.equal(container.querySelector('button[aria-label="Mực"]'), null, 'Ink button must hide when powerUpsEnabled=false');
    assert.equal(container.querySelector('button[aria-label="Bỏ lượt"]'), null, 'Skip button must hide when powerUpsEnabled=false');

    // 5. Submit real answer from bank and verify VictoryScreen when peer leaves
    const realQ = SERVER_QUESTIONS.find((q) => q.id === liveMatch.currentQuestion?.id)!;
    hostSocket.submitAnswer(realQ.answers[0].canonical);
    await waitUntil(() => hostLatestSync?.matchState.phase === 'passing', 'passing phase after answer');

    wsPeer.send({ type: 'room:leave' });
    wsPeer.close();
    await waitUntil(() => hostLatestSync?.matchState.phase === 'victory', 'victory on last survivor');

    const victoryState = hostLatestSync!.matchState;
    await act(async () => {
      root.render(
        React.createElement(VictoryScreen, {
          matchState: victoryState,
          config: liveCfg,
          isHost: true,
          onPlayAgain: () => {},
          onBackToLobby: () => {},
          onBackHome: () => {},
        }),
      );
    });
    assert.ok(container.textContent?.includes('UiHost Chiến Thắng!'));
    assert.ok(!container.textContent?.includes('Túm'), 'VictoryScreen should hide Grab/Ink stats when powerUpsEnabled=false');

    await act(async () => {
      root.unmount();
    });
    container.remove();
    hostSocket.leave();
  });

  describe('[DISCONNECT PROBE] Frontend <-> Backend Contracts & Desync Checks', () => {
    it('[DISCONNECT PROBE] non-host GameHud Quit dialog exposes "Phòng chờ" button that sends match:back_to_lobby which server silently ignores', async () => {
      const React = await import('react');
      const { act } = React;
      const { createRoot } = await import('react-dom/client');
      const { GameHud } = await import('../../src/components/GameHud.tsx');
      const { resolveGameConfig } = await import('../../src/config/gameConfig.ts');
      const { createInitialMatch } = await import('../../server/gameEngine.ts');

      const cfg = resolveGameConfig();
      const match = createInitialMatch(
        [
          { id: 'host_id', name: 'Host', color: '#ff5fa8' },
          { id: 'guest_id', name: 'Guest', color: '#38bdf8', isGuest: true },
        ],
        cfg,
      );

      const container = document.createElement('div');
      document.body.appendChild(container);
      const root = createRoot(container);

      await act(async () => {
        root.render(
          React.createElement(GameHud, {
            matchState: match,
            localPlayerId: 'guest_id', // NON-HOST!
            config: cfg,
            answerInput: '',
            onAnswerInputChange: () => {},
            onSubmitAnswer: () => {},
            onEarlyTypePenalty: () => {},
            dragMode: 'none',
            grabActorId: null,
            inkActorId: null,
            grabBeatdown: null,
            onToggleDragMode: () => {},
            onSkipTurn: () => {},
            onQuitToLobby: () => {},
            onQuitToHome: () => {},
            toastQueue: [],
            muted: false,
            onToggleMute: () => {},
          }),
        );
      });

      const menuBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Menu'),
      );
      assert.ok(menuBtn);
      await act(async () => {
        menuBtn.click();
      });

      const lobbyQuitBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.trim() === 'Phòng chờ',
      );
      await act(async () => {
        root.unmount();
      });
      container.remove();

      assert.equal(
        Boolean(lobbyQuitBtn),
        false,
        `DISCONNECT DETECTED (src/components/GameHud.tsx:538-543 vs server/roomManager.ts:1132): ` +
          `Non-host players see an enabled "Phòng chờ" button inside GameHud Menu dialog that invokes match:back_to_lobby, ` +
          `which the server silently ignores for non-hosts with zero feedback.`,
      );
    });

    it('[DISCONNECT PROBE] GameHud should offer a cancel action when Grab targeting (dragMode="grab") is active, matching server', async () => {
      const React = await import('react');
      const { act } = React;
      const { createRoot } = await import('react-dom/client');
      const { GameHud } = await import('../../src/components/GameHud.tsx');
      const { resolveGameConfig } = await import('../../src/config/gameConfig.ts');
      const { createInitialMatch } = await import('../../server/gameEngine.ts');

      const cfg = resolveGameConfig({ powerUpsEnabled: true });
      const base = createInitialMatch(
        [
          { id: 'p1', name: 'P1', color: '#ff5fa8' },
          { id: 'p2', name: 'P2', color: '#38bdf8' },
        ],
        cfg,
      );
      base.players[1].power = 100;

      const container = document.createElement('div');
      document.body.appendChild(container);
      const root = createRoot(container);

      let toggleModeCalls = 0;
      await act(async () => {
        root.render(
          React.createElement(GameHud, {
            matchState: base,
            localPlayerId: 'p2',
            config: cfg,
            answerInput: '',
            onAnswerInputChange: () => {},
            onSubmitAnswer: () => {},
            onEarlyTypePenalty: () => {},
            dragMode: 'grab',
            grabActorId: 'p2',
            inkActorId: null,
            grabBeatdown: null,
            onToggleDragMode: () => {
              toggleModeCalls++;
            },
            onSkipTurn: () => {},
            onQuitToLobby: () => {},
            onQuitToHome: () => {},
            toastQueue: [],
            muted: false,
            onToggleMute: () => {},
          }),
        );
      });

      const cancelTextPresent = /hủy/i.test(container.textContent || '');
      await act(async () => {
        root.unmount();
      });
      container.remove();

      assert.equal(
        cancelTextPresent && toggleModeCalls >= 0,
        true,
        `DISCONNECT DETECTED (src/components/GameHud.tsx:405-414 & src/App.tsx:787 & server/roomManager.ts:1228-1261): ` +
          `Unlike Ink (which can be toggled off locally), Grab deducts 35 power immediately and has neither a Cancel button in GameHud nor a match:cancel_grab handler on the server.`,
      );
    });

    it('[DISCONNECT PROBE] RoomConfigOverrides fields exposed in shared contract must all be handled by room:update_config', () => {
      const roomMgrSrc = fs.readFileSync(path.resolve(process.cwd(), 'server/roomManager.ts'), 'utf8');
      const updateConfigBlock = roomMgrSrc.slice(
        roomMgrSrc.indexOf("case 'room:update_config':"),
        roomMgrSrc.indexOf("case 'lobby:chat':"),
      );
      const expectedConfigKeys = [
        'maxPlayers',
        'questionPacks',
        'powerUpsEnabled',
        'maxHealth',
        'baseTurnTimerSeconds',
        'earlyTypePenaltyEnabled',
        'autocorrectEnabled',
      ];
      const unhandled = expectedConfigKeys.filter((k) => !updateConfigBlock.includes(k));
      assert.deepEqual(
        unhandled,
        [],
        `DISCONNECT DETECTED (src/config/gameConfig.ts vs server/roomManager.ts:951-983): RoomConfigOverrides declares [${unhandled.join(', ')}] which room:update_config never reads or applies.`,
      );
    });

    it('[DISCONNECT PROBE] Ranked ELO must persist server-side or survive early disconnect before Victory screen', () => {
      const roomMgrSrc = fs.readFileSync(path.resolve(process.cwd(), 'server/roomManager.ts'), 'utf8');
      const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');

      const serverPersistsRankedOutcome =
        roomMgrSrc.includes('recordRankedMatchResults') &&
        roomMgrSrc.includes('disconnectedEarlyIds') &&
        roomMgrSrc.includes('setCachedElo');
      const clientOnlyWriteRemoved = !appSrc.includes('recordRankedEloResult');

      assert.equal(
        serverPersistsRankedOutcome && clientOnlyWriteRemoved,
        true,
        `Server must persist Ranked ELO outcomes (including early-disconnected participants) via UserRepository + Redis cache rather than relying on client-only victory callbacks.`,
      );
    });
  });

  describe('Spectator UI, Global Keyboard Shortcuts (Enter/Tab/Esc), and HomeScreen Spectate Actions', () => {
    it('supports HomeScreen spectate buttons, GameHud spectator camera switcher, Tab/Enter targeting, and Esc menu toggles', async () => {
      const React = await import('react');
      const { act } = React;
      const { createRoot } = await import('react-dom/client');
      const { HomeScreen } = await import('../../src/components/HomeScreen.tsx');
      const { GameHud } = await import('../../src/components/GameHud.tsx');
      const { LobbyPanel } = await import('../../src/components/LobbyPanel.tsx');
      const { loadCachedGuestProfile } = await import('../../src/data/multiplayerService.ts');
      const { DEFAULT_ROOM_OVERRIDES, resolveGameConfig } = await import('../../src/config/gameConfig.ts');
      const { createInitialMatch } = await import('../../server/gameEngine.ts');

      const container = document.createElement('div');
      document.body.appendChild(container);
      const root = createRoot(container);

      // 1. HomeScreen allows clicking "Xem (Đầy)" on a full room and passes { spectate: true }
      let spectateCall: { code: string; spectate?: boolean } | null = null;
      await act(async () => {
        root.render(
          React.createElement(HomeScreen, {
            profile: loadCachedGuestProfile(),
            authBusy: false,
            authError: null,
            publicRooms: [
              {
                code: 'FULL99',
                name: 'Phòng Đầy',
                hostName: 'Host99',
                maxPlayers: 2,
                powerUpsEnabled: true,
                questionPacks: [...DEFAULT_ROOM_OVERRIDES.questionPacks],
                status: 'in_progress',
                floor: 3,
                isRanked: false,
                canJoin: false,
                canSpectate: true,
                spectatorCount: 2,
                climbers: [
                  { id: 'p1', name: 'P1', color: '#ff5fa8' },
                  { id: 'p2', name: 'P2', color: '#38bdf8' },
                ],
              },
            ],
            roomsLoading: false,
            rankedQueue: { status: 'idle' },
            matchmakingBusy: false,
            onUpdateProfile: () => {},
            onDiscordLogin: () => {},
            onDiscordLogout: () => {},
            onCreateRoom: () => {},
            onJoinRandomRoom: () => {},
            onJoinRankedQueue: () => {},
            onCancelRankedQueue: () => {},
            onJoinPublicRoom: (listing, opts) => {
              spectateCall = { code: listing.code, spectate: opts?.spectate };
            },
            onJoinRoomByCode: async () => null,
            onRefreshRooms: () => {},
          }),
        );
      });

      const watchBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Xem (Đầy)'),
      );
      assert.ok(watchBtn && !watchBtn.disabled);
      await act(async () => {
        watchBtn.click();
      });
      assert.deepEqual(spectateCall, { code: 'FULL99', spectate: true });
      const createRoomSakugaBtn = container.querySelector('sakuga-button');
      assert.ok(createRoomSakugaBtn);
      assert.ok(createRoomSakugaBtn.textContent?.includes('Tạo Phòng'));
      assert.equal(createRoomSakugaBtn.getAttribute('variant'), null);

      // HomeScreen join-random / auth notice triggers <sakuga-toast> with error variant
      let homeToastShownText: string | null = null;
      let homeToastShownVariant: unknown = null;
      const homeToastEl = container.querySelector('sakuga-toast') as
        | (HTMLElement & { show?: (text?: string, opts?: unknown) => void })
        | null;
      assert.ok(homeToastEl, 'HomeScreen must render <sakuga-toast>');
      homeToastEl.show = (text?: string, opts?: unknown) => {
        homeToastShownText = text ?? null;
        homeToastShownVariant = opts ?? null;
      };
      await act(async () => {
        root.render(
          React.createElement(HomeScreen, {
            profile: loadCachedGuestProfile(),
            authBusy: false,
            authError: 'Chưa có phòng công khai nào đang mở để vào ngẫu nhiên.',
            homeNotice: {
              id: 99,
              text: 'Chưa có phòng công khai nào đang mở để vào ngẫu nhiên.',
              variant: 'error',
            },
            publicRooms: [],
            roomsLoading: false,
            rankedQueue: { status: 'idle' },
            matchmakingBusy: false,
            onUpdateProfile: () => {},
            onDiscordLogin: () => {},
            onDiscordLogout: () => {},
            onCreateRoom: () => {},
            onJoinRandomRoom: () => {},
            onJoinRankedQueue: () => {},
            onCancelRankedQueue: () => {},
            onJoinPublicRoom: () => {},
            onJoinRoomByCode: async () => null,
            onRefreshRooms: () => {},
          }),
        );
      });
      assert.equal(
        homeToastShownText,
        'Chưa có phòng công khai nào đang mở để vào ngẫu nhiên.',
      );
      assert.equal(homeToastShownVariant, 'error');
      assert.equal(homeToastEl.getAttribute('variant'), 'error');
      assert.equal(container.querySelector('[aria-label="Đóng thông báo"]'), null);

      // 2. GameHud Spectator Mode switches views via buttons & Tab/ArrowRight, and Esc toggles Menu
      const cfg = resolveGameConfig({ powerUpsEnabled: true });
      const match = createInitialMatch(
        [
          { id: 'p1', name: 'Alice', color: '#ff5fa8' },
          { id: 'p2', name: 'Bob', color: '#38bdf8' },
          { id: 'p3', name: 'Charlie', color: '#10b981' },
        ],
        cfg,
      );
      const seenSpectateTargets: string[] = [];

      await act(async () => {
        root.render(
          React.createElement(GameHud, {
            matchState: match,
            localPlayerId: 'spec_1',
            isSpectator: true,
            spectatorCount: 3,
            roomCode: 'FULL99',
            config: cfg,
            answerInput: '',
            onAnswerInputChange: () => {},
            onSubmitAnswer: () => {},
            onEarlyTypePenalty: () => {},
            dragMode: 'none',
            grabActorId: null,
            inkActorId: null,
            grabBeatdown: null,
            onToggleDragMode: () => {},
            onSpectateTargetChange: (id) => seenSpectateTargets.push(id),
            onSkipTurn: () => {},
            onQuitToLobby: () => {},
            onQuitToHome: () => {},
            toastQueue: [],
            muted: false,
            onToggleMute: () => {},
          }),
        );
      });

      assert.ok(container.textContent?.includes('Khán giả · 3 đang xem'));
      assert.equal(container.querySelector('input[aria-label="Đáp án"]'), null);
      const gameToastEl = container.querySelector('sakuga-toast');
      assert.ok(gameToastEl, 'GameHud must render <sakuga-toast>');

      await act(async () => {
        root.render(
          React.createElement(GameHud, {
            matchState: match,
            localPlayerId: 'spec_1',
            isSpectator: true,
            spectatorCount: 3,
            roomCode: 'FULL99',
            config: cfg,
            answerInput: '',
            onAnswerInputChange: () => {},
            onSubmitAnswer: () => {},
            onEarlyTypePenalty: () => {},
            dragMode: 'none',
            grabActorId: null,
            inkActorId: null,
            grabBeatdown: null,
            onToggleDragMode: () => {},
            onSpectateTargetChange: (id) => seenSpectateTargets.push(id),
            onSkipTurn: () => {},
            onQuitToLobby: () => {},
            onQuitToHome: () => {},
            toastQueue: [{ id: 1, text: 'Không khớp "abc" (-2s)' }],
            muted: false,
            onToggleMute: () => {},
          }),
        );
      });
      assert.equal(gameToastEl.getAttribute('variant'), 'error');

      await act(async () => {
        root.render(
          React.createElement(GameHud, {
            matchState: match,
            localPlayerId: 'spec_1',
            isSpectator: true,
            spectatorCount: 3,
            roomCode: 'FULL99',
            config: cfg,
            answerInput: '',
            onAnswerInputChange: () => {},
            onSubmitAnswer: () => {},
            onEarlyTypePenalty: () => {},
            dragMode: 'none',
            grabActorId: null,
            inkActorId: null,
            grabBeatdown: null,
            onToggleDragMode: () => {},
            onSpectateTargetChange: (id) => seenSpectateTargets.push(id),
            onSkipTurn: () => {},
            onQuitToLobby: () => {},
            onQuitToHome: () => {},
            toastQueue: [
              { id: 1, text: 'Không khớp "abc" (-2s)' },
              { id: 2, text: 'Qua Tầng 1! (5/5)' },
            ],
            muted: false,
            onToggleMute: () => {},
          }),
        );
      });
      assert.equal(gameToastEl.getAttribute('variant'), 'success');

      const bobBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Bob'),
      );
      assert.ok(bobBtn);
      await act(async () => {
        bobBtn.click();
      });
      assert.equal(seenSpectateTargets[seenSpectateTargets.length - 1], 'p2');

      await act(async () => {
        window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
      });
      assert.equal(seenSpectateTargets[seenSpectateTargets.length - 1], 'p3');

      await act(async () => {
        window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      assert.ok(container.querySelector('[aria-label="Menu Trận Đấu"]'));
      await act(async () => {
        window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 220));
      });
      assert.equal(container.querySelector('[aria-label="Menu Trận Đấu"]'), null);

      // 3. GameHud Targeting shortcuts: Tab cycles targets, Enter confirms target without submitting answer, Esc cancels targeting
      let grabCompletedId: string | null = null;
      let submitCount = 0;
      let toggleCalls = 0;
      await act(async () => {
        root.render(
          React.createElement(GameHud, {
            matchState: match,
            localPlayerId: 'p1',
            isSpectator: false,
            config: cfg,
            answerInput: 'hà nội',
            onAnswerInputChange: () => {},
            onSubmitAnswer: () => {
              submitCount++;
            },
            onEarlyTypePenalty: () => {},
            dragMode: 'grab',
            grabActorId: 'p1',
            inkActorId: null,
            grabBeatdown: null,
            onToggleDragMode: () => {
              toggleCalls++;
            },
            onCompleteGrab: (id) => {
              grabCompletedId = id;
            },
            onSkipTurn: () => {},
            onQuitToLobby: () => {},
            onQuitToHome: () => {},
            toastQueue: [],
            muted: false,
            onToggleMute: () => {},
          }),
        );
      });

      // Default highlight is first eligible target (p2), Tab advances to p3, Enter confirms p3
      await act(async () => {
        window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
      });
      await act(async () => {
        window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      });
      assert.equal(grabCompletedId, 'p3');
      assert.equal(submitCount, 0);

      // Esc cancels active targeting first rather than opening menu
      await act(async () => {
        window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      assert.equal(toggleCalls, 1);

      // With dragMode='none' on local turn, Enter submits answer cleanly
      await act(async () => {
        root.render(
          React.createElement(GameHud, {
            matchState: match,
            localPlayerId: 'p1',
            isSpectator: false,
            config: cfg,
            answerInput: 'hà nội',
            onAnswerInputChange: () => {},
            onSubmitAnswer: () => {
              submitCount++;
            },
            onEarlyTypePenalty: () => {},
            dragMode: 'none',
            grabActorId: null,
            inkActorId: null,
            grabBeatdown: null,
            onToggleDragMode: () => {},
            onSkipTurn: () => {},
            onQuitToLobby: () => {},
            onQuitToHome: () => {},
            toastQueue: [],
            muted: false,
            onToggleMute: () => {},
          }),
        );
      });
      await act(async () => {
        window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      });
      assert.equal(submitCount, 1);

      // 4. LobbyPanel Esc toggles Menu Phòng Chờ
      await act(async () => {
        root.render(
          React.createElement(LobbyPanel, {
            roomSession: {
              code: 'LOBB1',
              name: 'Phòng Test',
              hostId: 'p1',
              hostName: 'Alice',
              isHost: false,
              isPublic: true,
              isRanked: false,
              isSpectator: true,
              players: [{ id: 'p1', name: 'Alice', color: '#ff5fa8' }],
              spectators: [{ id: 'spec_1', name: 'Watcher', isGuest: true }],
              config: DEFAULT_ROOM_OVERRIDES,
            },
            localPlayerId: 'spec_1',
            players: [{ id: 'p1', name: 'Alice', color: '#ff5fa8' }],
            roomConfig: DEFAULT_ROOM_OVERRIDES,
            lobbyMessages: [],
            onChangeConfig: () => {},
            onChangePrivacy: () => {},
            onSendChat: () => {},
            onToggleMutePlayer: () => {},
            onToggleCensorSkin: () => {},
            onKickPlayer: () => {},
            onStartMatch: () => {},
            onBackHome: () => {},
          }),
        );
      });

      assert.equal(container.querySelector('[aria-label="Menu"]'), null);
      await act(async () => {
        window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      assert.ok(container.querySelector('[aria-label="Menu"]'));
      await act(async () => {
        window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      assert.equal(container.querySelector('[aria-label="Menu"]'), null);

      // Host LobbyPanel renders primary <sakuga-button> for Bắt Đầu Leo Tháp and Menu next to Kho đồ
      await act(async () => {
        root.render(
          React.createElement(LobbyPanel, {
            roomSession: {
              code: 'LOBB1',
              name: 'Phòng Test',
              hostId: 'p1',
              hostName: 'Alice',
              isHost: true,
              isPublic: true,
              isRanked: false,
              isSpectator: false,
              players: [
                { id: 'p1', name: 'Alice', color: '#ff5fa8' },
                { id: 'p2', name: 'Bob', color: '#38bdf8' },
              ],
              spectators: [],
              config: DEFAULT_ROOM_OVERRIDES,
            },
            localPlayerId: 'p1',
            players: [
              { id: 'p1', name: 'Alice', color: '#ff5fa8' },
              { id: 'p2', name: 'Bob', color: '#38bdf8' },
            ],
            roomConfig: DEFAULT_ROOM_OVERRIDES,
            lobbyMessages: [],
            onChangeConfig: () => {},
            onChangePrivacy: () => {},
            onSendChat: () => {},
            onToggleMutePlayer: () => {},
            onToggleCensorSkin: () => {},
            onKickPlayer: () => {},
            onStartMatch: () => {},
            onBackHome: () => {},
            canOpenInventory: true,
            onOpenInventory: () => {},
          }),
        );
      });
      const startMatchSakugaBtn = container.querySelector('sakuga-button');
      assert.ok(startMatchSakugaBtn);
      assert.ok(startMatchSakugaBtn.textContent?.includes('Bắt Đầu Leo Tháp'));
      assert.equal(startMatchSakugaBtn.getAttribute('variant'), null);
      const invButton = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Kho đồ'),
      );
      const menuButton = Array.from(container.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === 'Menu',
      );
      assert.ok(invButton && menuButton);
      assert.equal(invButton.parentElement, menuButton.parentElement);

      // Verify <sakuga-toast> web component variants swap icon SVG (X for error, checkmark for default/success)
      const toastDom = new JSDOM('<!doctype html><html><body></body></html>', {
        runScripts: 'dangerously',
      });
      Object.assign(toastDom.window, {
        requestAnimationFrame: () => 0,
        matchMedia: () => ({
          matches: true,
          addEventListener: () => {},
          removeEventListener: () => {},
        }),
      });
      const toastScript = fs.readFileSync(
        path.resolve(process.cwd(), 'public/sakuga-vfx/toast.js'),
        'utf8',
      );
      toastDom.window.eval(toastScript);
      const wcToast = toastDom.window.document.createElement('sakuga-toast') as HTMLElement & {
        show: (text: string, opts?: string | { variant?: string }) => void;
      };
      toastDom.window.document.body.appendChild(wcToast);

      const getIconPath = () =>
        wcToast.shadowRoot?.querySelector('.ic svg path')?.getAttribute('d') ?? '';
      const getDataVariant = () =>
        wcToast.shadowRoot?.querySelector('.toast')?.getAttribute('data-variant') ?? '';

      assert.equal(getDataVariant(), 'default');
      assert.equal(getIconPath(), 'M3.5 10.5l4.5 4.5 8.5-10');

      wcToast.show('Lỗi kết nối phòng', 'error');
      assert.equal(getDataVariant(), 'error');
      assert.equal(getIconPath(), 'M5 5l10 10M15 5L5 15');

      wcToast.show('Cảnh báo', { variant: 'warning' });
      assert.equal(getDataVariant(), 'warning');
      assert.equal(getIconPath(), 'M10 4.5v6.5M10 14.8v.4');

      wcToast.show('Đã lưu', 'success');
      assert.equal(getDataVariant(), 'success');
      assert.equal(getIconPath(), 'M3.5 10.5l4.5 4.5 8.5-10');

      wcToast.show('Thông tin', 'info');
      assert.equal(getDataVariant(), 'info');
      assert.equal(getIconPath(), 'M10 9v6M10 5v.4');

      toastDom.window.close();

      await act(async () => {
        root.unmount();
      });
      container.remove();
    });
  });
});
