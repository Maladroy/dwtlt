import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { JSDOM } from 'jsdom';

describe('Inventory & Sakuga Censor Target-Only E2E (React DOM)', () => {
  let cleanupGlobals: (() => void) | null = null;

  before(() => {
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://127.0.0.1:3000',
      pretendToBeVisual: true,
    });

    const origValues = {
      window: globalThis.window,
      document: globalThis.document,
      localStorage: globalThis.localStorage,
      HTMLElement: globalThis.HTMLElement,
      Event: globalThis.Event,
      CustomEvent: globalThis.CustomEvent,
      IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
    };

    Object.assign(globalThis, {
      window: dom.window,
      document: dom.window.document,
      localStorage: dom.window.localStorage,
      HTMLElement: dom.window.HTMLElement,
      Event: dom.window.Event,
      CustomEvent: dom.window.CustomEvent,
      IS_REACT_ACT_ENVIRONMENT: true,
    });

    cleanupGlobals = () => {
      Object.assign(globalThis, origValues);
      dom.window.close();
    };
  });

  after(() => {
    cleanupGlobals?.();
  });

  it('HomeScreen enables Inventory button for authenticated Discord users and disables it for guests', async () => {
    const React = await import('react');
    const { act } = React;
    const { createRoot } = await import('react-dom/client');
    const { HomeScreen } = await import('../../src/components/HomeScreen.tsx');
    const { loadCachedGuestProfile } = await import('../../src/data/multiplayerService.ts');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    const guestProfile = { ...loadCachedGuestProfile(), isAuthenticated: false };
    let opened = 0;

    await act(async () => {
      root.render(
        React.createElement(HomeScreen, {
          profile: guestProfile,
          authBusy: false,
          authError: null,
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
          onOpenInventory: () => {
            opened += 1;
          },
        }),
      );
    });

    const guestInvBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Kho đồ'),
    );
    assert.ok(guestInvBtn);
    assert.equal(guestInvBtn.disabled, true, 'Guest Inventory button must be disabled');

    await act(async () => {
      root.render(
        React.createElement(HomeScreen, {
          profile: {
            ...guestProfile,
            id: 'discord:123456',
            username: 'DiscordVip',
            isAuthenticated: true,
          },
          authBusy: false,
          authError: null,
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
          onOpenInventory: () => {
            opened += 1;
          },
        }),
      );
    });

    const authInvBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Kho đồ'),
    );
    assert.ok(authInvBtn);
    assert.equal(authInvBtn.disabled, false, 'Authenticated Discord Inventory button must be enabled');
    await act(async () => {
      authInvBtn.click();
    });
    assert.equal(opened, 1);

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('InventoryModal renders <sakuga-censor> preview and invokes onEquip when equipping Ink & Grab items', async () => {
    const React = await import('react');
    const { act } = React;
    const { createRoot } = await import('react-dom/client');
    const { InventoryModal } = await import('../../src/components/InventoryModal.tsx');
    const { loadCachedGuestProfile } = await import('../../src/data/multiplayerService.ts');
    const { STARTER_COSMETIC_IDS } = await import('../../src/config/cosmetics.ts');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    const equippedCalls: Array<{ slot: string; itemId: string }> = [];
    const profile = {
      ...loadCachedGuestProfile(),
      id: 'discord:123',
      username: 'CosmeticUser',
      isAuthenticated: true,
      equippedInkId: 'ink_steam' as const,
      equippedGrabId: 'grab_classic' as const,
      inventoryItems: [...STARTER_COSMETIC_IDS],
    };

    await act(async () => {
      root.render(
        React.createElement(InventoryModal, {
          open: true,
          profile,
          busyItemId: null,
          error: null,
          onEquip: (slot, itemId) => {
            equippedCalls.push({ slot, itemId });
          },
          onClose: () => {},
        }),
      );
    });

    const censorEl = container.querySelector('sakuga-censor');
    assert.ok(censorEl, 'InventoryModal Ink preview should render <sakuga-censor> for ink_steam');
    assert.equal(censorEl.getAttribute('cover'), 'steam');

    // Click equip on one of the non-equipped Ink items (first enabled "Trang bị" button)
    const equipBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Trang bị' && !b.disabled,
    );
    assert.ok(equipBtn, 'An unequipped Ink item should have an enabled "Trang bị" button');
    await act(async () => {
      equipBtn.click();
    });
    assert.equal(equippedCalls.length, 1);
    assert.equal(equippedCalls[0].slot, 'ink');

    // Switch to Grab tab and verify Grab preview banner renders
    const grabTabBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Hiệu Ứng Túm'),
    );
    assert.ok(grabTabBtn);
    await act(async () => {
      grabTabBtn.click();
    });
    assert.ok(container.textContent?.includes('ĐANG TÚM: CosmeticUser'));

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('GameHud applies <sakuga-censor cover="steam" peek="none"> ONLY to inked victim and styles Grab banner by attacker styleId', async () => {
    const React = await import('react');
    const { act } = React;
    const { createRoot } = await import('react-dom/client');
    const { GameHud } = await import('../../src/components/GameHud.tsx');
    const { createInitialMatch, useInkAbility } = await import('../../server/gameEngine.ts');
    const { resolveGameConfig } = await import('../../src/config/gameConfig.ts');

    const cfg = resolveGameConfig({ maxPlayers: 2, powerUpsEnabled: true });
    const base = createInitialMatch(
      [
        {
          id: 'p_caster',
          name: 'Caster',
          color: '#ff5fa8',
          isGuest: false,
          equippedInkId: 'ink_steam',
          equippedGrabId: 'grab_cyclone',
        },
        {
          id: 'p_victim',
          name: 'Victim',
          color: '#38bdf8',
          isGuest: false,
          equippedInkId: 'ink_classic',
          equippedGrabId: 'grab_classic',
        },
      ],
      cfg,
    );
    const charged = {
      ...base,
      players: base.players.map((p) => ({ ...p, power: 100 })),
    };
    const afterInk = useInkAbility(charged, 'p_caster', 'p_victim', cfg).state;

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    // Render from Victim's perspective -> <sakuga-censor cover="steam" peek="none"> MUST appear
    await act(async () => {
      root.render(
        React.createElement(GameHud, {
          matchState: afterInk,
          localPlayerId: 'p_victim',
          config: cfg,
          answerInput: 'secret',
          onAnswerInputChange: () => {},
          onSubmitAnswer: () => {},
          onEarlyTypePenalty: () => {},
          dragMode: 'none',
          grabActorId: null,
          inkActorId: null,
          grabBeatdown: {
            actorId: 'p_caster',
            targetId: 'p_victim',
            remainingMs: 3000,
            styleId: 'grab_cyclone',
          },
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

    const victimCensor = container.querySelector('sakuga-censor');
    assert.ok(victimCensor, 'Targeted inked victim must render <sakuga-censor>');
    assert.equal(victimCensor.getAttribute('cover'), 'steam');
    assert.equal(victimCensor.getAttribute('peek'), 'none');
    assert.ok(
      container.textContent?.includes('Caster · CUỒNG PHONG') &&
        container.textContent?.includes('Đang tung lốc xoáy đấm đá Victim!'),
      'Grab banner must reflect attacker equipped Grab cosmetic (grab_cyclone)',
    );

    // Render from Caster's perspective -> NO <sakuga-censor> on caster's input!
    await act(async () => {
      root.render(
        React.createElement(GameHud, {
          matchState: afterInk,
          localPlayerId: 'p_caster',
          config: cfg,
          answerInput: 'clear',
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

    assert.equal(
      container.querySelector('sakuga-censor'),
      null,
      'Caster must NOT receive their own Ink censor overlay',
    );

    // Verify Ink targeting banner displays Caster's equipped Ink shortLabel and Cancel button
    let inkToggled = 0;
    await act(async () => {
      root.render(
        React.createElement(GameHud, {
          matchState: afterInk,
          localPlayerId: 'p_caster',
          config: cfg,
          answerInput: 'clear',
          onAnswerInputChange: () => {},
          onSubmitAnswer: () => {},
          onEarlyTypePenalty: () => {},
          dragMode: 'ink',
          grabActorId: null,
          inkActorId: 'p_caster',
          grabBeatdown: null,
          onToggleDragMode: (m) => {
            if (m === 'ink') inkToggled += 1;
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
    assert.ok(container.textContent?.includes('NÉM MỰC (Hơi Nước)'));
    const cancelInkBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Hủy',
    );
    assert.ok(cancelInkBtn, 'Ink targeting banner should expose a Cancel button');
    await act(async () => {
      cancelInkBtn.click();
    });
    assert.equal(inkToggled, 1);

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('LobbyPanel shows Kho đồ button and equipped Ink/Grab labels for Discord players', async () => {
    const React = await import('react');
    const { act } = React;
    const { createRoot } = await import('react-dom/client');
    const { LobbyPanel } = await import('../../src/components/LobbyPanel.tsx');
    const { DEFAULT_ROOM_OVERRIDES } = await import('../../src/config/gameConfig.ts');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    let openedFromLobby = 0;
    const players = [
      {
        id: 'discord:111',
        name: 'VipLobby',
        color: '#ff5fa8',
        isGuest: false,
        equippedInkId: 'ink_mosaic' as const,
        equippedGrabId: 'grab_phantom' as const,
      },
      {
        id: 'guest_222',
        name: 'GuestPeer',
        color: '#38bdf8',
        isGuest: true,
      },
    ];

    await act(async () => {
      root.render(
        React.createElement(LobbyPanel, {
          roomSession: {
            code: 'INV888',
            name: 'Phòng Test Kho Đồ',
            hostId: 'discord:111',
            hostName: 'VipLobby',
            isHost: true,
            isPublic: true,
            isRanked: false,
            isSpectator: false,
            players,
            spectators: [],
            config: DEFAULT_ROOM_OVERRIDES,
          },
          localPlayerId: 'discord:111',
          players,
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
          onOpenInventory: () => {
            openedFromLobby += 1;
          },
        }),
      );
    });

    assert.ok(container.textContent?.includes('Mực: Mosaic · Túm: Tốc Biến'));
    const invBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Kho đồ'),
    );
    assert.ok(invBtn && !invBtn.disabled);
    await act(async () => {
      invBtn.click();
    });
    assert.equal(openedFromLobby, 1);

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });
});
