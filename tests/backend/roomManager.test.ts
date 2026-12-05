import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { WebSocket } from 'ws';
import {
  RoomManager,
  REPLAY_HOST_GRACE_MS,
  isValidRoomCodeFormat,
  sanitizeAvatarDataUrl,
  sanitizeRoomCode,
  sanitizeUsername,
  type RoomManagerDeps,
  type RoomSessionState,
} from '../../server/roomManager.ts';
import { SERVER_QUESTION_PACK_IDS, SERVER_QUESTIONS } from '../../server/questionBank.ts';
import { computeTurnDuration } from '../../server/gameEngine.ts';
import { FIXTURES } from '../../server/lib/avatar.fixtures.ts';
import { DEFAULT_GAME_CONFIG, MAX_ROOM_NAME_LENGTH, resolveGameConfig } from '../../src/config/gameConfig.ts';
import type { AnswerChoicePrompt, MatchState, PlayerSetup } from '../../src/engine/gameTypes.ts';

class MockSocket {
  readyState = 1;
  sent: Array<Record<string, unknown>> = [];
  closed: { code?: number; reason?: string } | null = null;

  send(raw: string): void {
    this.sent.push(JSON.parse(raw) as Record<string, unknown>);
  }

  close(code?: number, reason?: string): void {
    this.readyState = 3;
    this.closed = { code, reason };
  }

  lastSync(): Record<string, unknown> | undefined {
    for (let i = this.sent.length - 1; i >= 0; i--) {
      if (this.sent[i].type === 'sync') return this.sent[i];
    }
    return undefined;
  }
}

describe('server/roomManager.ts', () => {
  const managers: RoomManager[] = [];

  function createManager(deps?: RoomManagerDeps): RoomManager {
    const rm = new RoomManager(deps);
    managers.push(rm);
    return rm;
  }

  function attachPlayer(
    rm: RoomManager,
    code: string,
    playerId: string,
    opts: { name?: string; avatarDataUrl?: string | null; isGuest?: boolean; elo?: number; rankedGames?: number } = {},
  ): MockSocket {
    const ws = new MockSocket();
    const res = rm.attachPlayerSocket(
      ws as unknown as WebSocket,
      code,
      playerId,
      {
        name: opts.name ?? playerId,
        avatarDataUrl: opts.avatarDataUrl ?? null,
        elo: opts.elo,
        rankedGames: opts.rankedGames,
      },
      opts.isGuest ?? false,
    );
    assert.equal(
      res.ok,
      true,
      `Expected attachPlayerSocket ok for ${playerId}, got: ${'error' in res ? res.error : ''}`,
    );
    return ws;
  }

  function cleanupRoomSockets(rm: RoomManager, sockets: MockSocket[]): void {
    for (const s of sockets) {
      if (s.readyState === 1) {
        rm.handleSocketMessage(s as unknown as WebSocket, JSON.stringify({ type: 'room:leave' }));
      }
    }
  }

  afterEach(() => {
    // Drain rooms created by tests cleanly
    for (const rm of managers) {
      const internal = rm as unknown as {
        rooms: Map<string, { players: Map<string, unknown>; simTimer?: NodeJS.Timeout; emptyCleanupTimer?: NodeJS.Timeout }>;
        rankedMatchTimer?: NodeJS.Timeout;
        destroyRoom: (room: unknown) => void;
      };
      if (internal.rankedMatchTimer) clearInterval(internal.rankedMatchTimer);
      for (const room of Array.from(internal.rooms.values())) {
        internal.destroyRoom(room);
      }
    }
    managers.length = 0;
  });

  describe('Input sanitizers & room code validation', () => {
    it('sanitizes usernames, avatars (blocking XSS/SVG & oversize), and room codes', () => {
      assert.equal(sanitizeUsername('   Alice   Bob   '), 'Alice Bob');
      assert.equal(sanitizeUsername(''), 'Người leo');
      assert.equal(sanitizeUsername('A'.repeat(40)).length, 24);

      assert.equal(sanitizeAvatarDataUrl(FIXTURES.PNG), FIXTURES.PNG);
      assert.equal(sanitizeAvatarDataUrl('data:image/png;base64,QUJDRA=='), null);
      assert.equal(sanitizeAvatarDataUrl('data:image/svg+xml;base64,PHN2Zz4='), null);
      assert.equal(sanitizeAvatarDataUrl('javascript:alert(1)'), null);
      assert.equal(sanitizeAvatarDataUrl('data:image/png;base64,' + 'A'.repeat(120001)), null);

      assert.equal(sanitizeRoomCode(' ab-c!1234 '), 'ABC123');
      assert.equal(isValidRoomCodeFormat('LANG77'), true);
      assert.equal(isValidRoomCodeFormat('AB12'), true);
      assert.equal(isValidRoomCodeFormat('AB-12'), false);
      assert.equal(isValidRoomCodeFormat('AB12345'), false);
      assert.equal(isValidRoomCodeFormat('AB1'), false);
    });
  });

  describe('Answer choice and match lifecycle', () => {
    it('applies pretyping to the typing player’s next turn, not the current holder', () => {
      const rm = createManager();
      const { code } = rm.createRoom('host', { name: 'Host' });
      const sockets = new Map([
        ['host', attachPlayer(rm, code, 'host')],
        ['peer', attachPlayer(rm, code, 'peer')],
        ['third', attachPlayer(rm, code, 'third')],
      ]);
      const send = (id: string, payload: Record<string, unknown>) =>
        rm.handleSocketMessage(sockets.get(id)! as unknown as WebSocket, JSON.stringify(payload));
      send('host', { type: 'match:start' });
      const internal = rm as unknown as {
        rooms: Map<string, { matchState: MatchState }>;
        stepRoomSimulation: (room: unknown) => void;
      };
      const room = internal.rooms.get(code)!;
      const start = room.matchState;
      const ids = [0, 1, 2].map((offset) => start.players[(start.activePlayerIndex + offset) % 3].id);
      const [holder, next, afterNext] = ids;
      const config = resolveGameConfig();
      const report = (id: string) => send(id, { type: 'match:early_type_penalty' });
      const finishPass = () => {
        assert.equal(room.matchState.phase, 'passing');
        room.matchState.phaseDelayRemainingMs = 0;
        internal.stepRoomSimulation(room);
        assert.equal(room.matchState.phase, 'turn');
      };
      const pass = (id: string) => {
        room.matchState.players[room.matchState.activePlayerIndex].power = config.abilityCosts.skip;
        send(id, { type: 'match:skip_turn' });
      };

      report(holder); // Already on turn: no penalty.
      report(afterNext); // Not the next recipient either.
      assert.equal(room.matchState.earlyTypePenalized, false);
      pass(holder);
      report(next); // Typing during the pass also counts.
      finishPass();
      assert.equal(room.matchState.players[room.matchState.activePlayerIndex].id, next);
      assert.equal(room.matchState.earlyTypePenalized, true);
      assert.equal(room.matchState.turnDuration, computeTurnDuration(start.floorBaseTurnTimer, 0, true, config));
      pass(next);
      finishPass();
      assert.equal(room.matchState.players[room.matchState.activePlayerIndex].id, afterNext);
      assert.equal(room.matchState.earlyTypePenalized, true);
      pass(afterNext);
      finishPass();
      assert.equal(room.matchState.earlyTypePenalized, false);
      pass(holder);
      finishPass();
      assert.equal(room.matchState.earlyTypePenalized, false, 'the penalty is consumed after one turn');
    });

    it('shares sanitized live chat with players and spectators and restores history on reconnect', () => {
      const rm = createManager();
      const { code } = rm.createRoom('host', { name: 'Host' });
      const host = attachPlayer(rm, code, 'host');
      const peer = attachPlayer(rm, code, 'peer');
      const viewer = new MockSocket();
      assert.equal(rm.attachPlayerSocket(viewer as unknown as WebSocket, code, 'viewer', {}, true, { spectate: true }).ok, true);
      const send = (socket: MockSocket, payload: Record<string, unknown>) =>
        rm.handleSocketMessage(socket as unknown as WebSocket, JSON.stringify(payload));
      const chat = (socket: MockSocket, text: string) => send(socket, { type: 'lobby:chat', text });
      send(host, { type: 'match:start' });
      chat(peer, '  Xin \u202e chào!  ');
      for (const socket of [host, peer, viewer]) {
        const message = socket.sent.filter((m) => m.type === 'lobby:chat').at(-1)?.message as { senderId: string; text: string };
        assert.equal(message.senderId, 'peer');
        assert.equal(message.text, 'Xin chào!');
      }
      send(host, { type: 'room:toggle_mute', targetId: 'peer', muted: true });
      const before = host.sent.filter((msg) => msg.type === 'lobby:chat').length;
      chat(peer, 'Muted');
      chat(viewer, 'Spectator');
      assert.equal(host.sent.filter((msg) => msg.type === 'lobby:chat').length, before);
      assert.equal(peer.sent.at(-1)?.type, 'toast');

      const reconnected = attachPlayer(rm, code, 'peer');
      const history = reconnected.sent.find((m) => m.type === 'room:chat_history')?.messages as Array<{ text: string }>;
      assert.ok(history.some((message) => message.text === 'Xin chào!'));
    });

    it('offers a private score-free prompt, then scores only a valid choice from the active player', () => {
      const rm = createManager();
      const { code } = rm.createRoom('host', { name: 'Host' });
      const host = attachPlayer(rm, code, 'host');
      const peer = attachPlayer(rm, code, 'peer');
      const send = (socket: MockSocket, payload: Record<string, unknown>) =>
        rm.handleSocketMessage(socket as unknown as WebSocket, JSON.stringify(payload));
      send(host, { type: 'match:start' });
      const room = (rm as unknown as { rooms: Map<string, { matchState: MatchState }> }).rooms.get(code)!;
      room.matchState.currentQuestion = {
        ...room.matchState.currentQuestion!,
        answers: [
          { id: 'sesame', canonical: 'Hạt mè', aliases: ['Hạt mé'], rarity: 1.36 },
          { id: 'tamarind', canonical: 'Hạt me', aliases: [], rarity: 1.90 },
        ],
      };
      const before = room.matchState;
      const actor = before.players[before.activePlayerIndex].id === 'host' ? host : peer;
      const observer = actor === host ? peer : host;
      send(actor, { type: 'match:submit_answer', answer: 'Hat me' });
      const prompt = actor.lastSync()?.answerChoice as AnswerChoicePrompt;
      assert.ok(prompt);
      assert.deepEqual(prompt, { id: prompt.id, options: ['Hạt me', 'Hạt mè'] });
      assert.equal(observer.lastSync()?.answerChoice, undefined);
      assert.equal(room.matchState, before);
      const choice = { type: 'match:choose_answer', promptId: prompt.id, option: 1 };
      send(observer, choice);
      send(actor, { ...choice, promptId: 'stale' });
      send(actor, { ...choice, option: 99 });
      assert.equal(room.matchState, before);
      send(actor, choice);
      assert.equal(room.matchState.claimedAnswers[0]?.answerId, 'sesame');
      assert.equal(room.matchState.claimedAnswers[0]?.inputText, 'Hat me');
      assert.equal(actor.lastSync()?.answerChoice, undefined);
      send(actor, choice);
      assert.equal(room.matchState.claimedAnswers.length, 1);
    });

    it('publishes a hidden directory snapshot when an answer ends the game and relists the replay lobby', () => {
      const snapshots: Array<ReturnType<RoomManager['listRoomSnapshots']>[number]> = [];
      const rm = createManager({ onRoomUpsert: (snapshot) => snapshots.push(snapshot) });
      const { code } = rm.createRoom('host', { name: 'Host' });
      const host = attachPlayer(rm, code, 'host');
      attachPlayer(rm, code, 'peer');
      const send = (payload: Record<string, unknown>) =>
        rm.handleSocketMessage(host as unknown as WebSocket, JSON.stringify(payload));
      send({ type: 'match:start' });
      assert.equal(rm.listPublicRooms()[0]?.status, 'in_progress');
      const room = (rm as unknown as { rooms: Map<string, { matchState: MatchState }> }).rooms.get(code)!;
      room.matchState.activePlayerIndex = room.matchState.players.findIndex((p) => p.id === 'host');
      room.matchState.players.find((p) => p.id === 'peer')!.alive = false;
      send({ type: 'match:submit_answer', answer: room.matchState.currentQuestion!.answers[0].canonical });
      assert.equal(room.matchState.winnerId, 'host');
      assert.deepEqual(rm.listPublicRooms(), []);
      assert.equal(snapshots.at(-1)?.listing, null);
      assert.equal(snapshots.at(-1)?.canJoin, false);
      send({ type: 'match:play_again' });
      assert.equal(rm.listPublicRooms()[0]?.status, 'waiting');
      assert.equal(snapshots.at(-1)?.listing?.status, 'waiting');
    });
  });

  describe('Room creation, privacy & Floor-1 public joining', () => {
    it('creates public vs private rooms and exposes only public unranked rooms in listings', () => {
      const rm = createManager();
      const pub = rm.createRoom('u1', { name: 'HostPub' }, { isPublic: true, isGuest: true });
      const priv = rm.createRoom('u2', { name: 'HostPriv' }, { isPublic: false, isGuest: true });
      const ranked = rm.createRoom('u3', { name: 'HostRank' }, { isPublic: true, isRanked: true, isGuest: false });

      assert.equal(pub.isPublic, true);
      assert.equal(priv.isPublic, false);
      assert.equal(ranked.isPublic, false); // Ranked forces non-public
      assert.equal(ranked.isRanked, true);
      assert.equal(pub.name, 'Phòng của HostPub');
      assert.equal(priv.name, 'Phòng của HostPriv');
      assert.equal(ranked.name, `Xếp Hạng #${ranked.code}`);

      const list = rm.listPublicRooms();
      assert.equal(list.length, 1);
      assert.equal(list[0].code, pub.code);
      assert.equal(list[0].name, pub.name);
    });

    it('cleans explicit room names at creation and uses the host name when no usable title is provided', () => {
      const rm = createManager();
      const named = rm.createRoom('host1', { name: 'Hà' }, { name: '  Phòng \u202e vui  ' });
      const unnamed = rm.createRoom('host2', { name: '  An  ' }, { name: ' \u200b ' });
      assert.equal(named.name, 'Phòng vui');
      assert.equal(unnamed.name, 'Phòng của An');
    });

    it('lets guests & authed players join public waiting or Floor-1 active rooms via random matchmaking, but blocks Floor >= 2', () => {
      const rm = createManager();
      const pub = rm.createRoom('host1', { name: 'Host' }, { isPublic: true, isGuest: false });
      const wsHost = attachPlayer(rm, pub.code, 'host1', { name: 'Host' });
      const wsP2 = attachPlayer(rm, pub.code, 'p2', { name: 'P2', isGuest: true });

      // Start match -> Floor 1 active
      rm.handleSocketMessage(wsHost as unknown as WebSocket, JSON.stringify({ type: 'match:start' }));
      assert.equal(rm.listPublicRooms()[0].canJoin, true);

      // Random matchmaking puts guest P3 into active Floor-1 room
      const randRes = rm.joinOrCreateRandomPublicRoom('p3', { name: 'LateGuest' }, true);
      assert.equal(randRes.ok, true);
      assert.equal(randRes.joinedExisting, true);
      if (!randRes.ok) return;
      assert.equal(randRes.room.code, pub.code);
      const wsP3 = attachPlayer(rm, pub.code, 'p3', { name: 'LateGuest', isGuest: true });
      const syncP3 = wsP3.lastSync() as { matchState: { players: unknown[]; floor: number } };
      assert.equal(syncP3.matchState.players.length, 3);
      assert.equal(syncP3.matchState.floor, 1);

      // Advance room to Floor 2 -> no longer joinable as player, but allows spectating
      const internal = rm as unknown as {
        rooms: Map<string, { matchState: { floor: number } }>;
      };
      internal.rooms.get(pub.code)!.matchState.floor = 2;
      assert.equal(rm.listPublicRooms()[0].canJoin, false);
      assert.equal(rm.listPublicRooms()[0].canSpectate, true);

      const joinPlayerOnly = rm.validateJoinRoom(pub.code, 'p4', true, { allowSpectate: false });
      assert.equal(joinPlayerOnly.ok, false);
      if (!joinPlayerOnly.ok) {
        assert.equal(joinPlayerOnly.status, 409);
      }

      const joinAsSpectator = rm.validateJoinRoom(pub.code, 'p4', true);
      assert.equal(joinAsSpectator.ok, true);
      if (joinAsSpectator.ok) {
        assert.equal(joinAsSpectator.joinedAs, 'spectator');
        assert.equal(joinAsSpectator.room.players.length, 3);
        assert.equal(joinAsSpectator.room.spectators.length, 1);
      }

      cleanupRoomSockets(rm, [wsHost, wsP2, wsP3]);
    });

    it('returns 404 from joinOrCreateRandomPublicRoom without creating a room when no open public room exists', () => {
      const rm = createManager();
      const emptyRes = rm.joinOrCreateRandomPublicRoom('p1', { name: 'Lonely' }, true);
      assert.equal(emptyRes.ok, false);
      assert.equal(emptyRes.joinedExisting, false);
      if (!emptyRes.ok) {
        assert.equal(emptyRes.status, 404);
      }
      assert.equal(rm.getRoomCount(), 0);

      // Private or full rooms also should not be joined or trigger creation
      const priv = rm.createRoom('h1', { name: 'Priv' }, { isPublic: false, isGuest: true });
      attachPlayer(rm, priv.code, 'h1');
      const stillEmpty = rm.joinOrCreateRandomPublicRoom('p2', { name: 'Seeker' }, true);
      assert.equal(stillEmpty.ok, false);
      assert.equal(rm.getRoomCount(), 1);
    });
  });

  describe('Host controls, lobby chat, mute, censor skin & kick', () => {
    it('lets only the host rename an unranked room in the lobby and syncs the clean title', () => {
      const snapshots: Array<ReturnType<RoomManager['listRoomSnapshots']>[number]> = [];
      const rm = createManager({ onRoomUpsert: (snapshot) => snapshots.push(snapshot) });
      const room = rm.createRoom('host', { name: 'Host' }, { isGuest: true });
      const host = attachPlayer(rm, room.code, 'host', { name: 'Host', isGuest: true });
      const peer = attachPlayer(rm, room.code, 'peer');
      const spectator = new MockSocket();
      assert.deepEqual(rm.attachPlayerSocket(spectator as unknown as WebSocket, room.code, 'viewer',
        { name: 'Viewer' }, true, { spectate: true }), { ok: true, joinedAs: 'spectator' });

      const rename = (socket: MockSocket, name: unknown) =>
        rm.handleSocketMessage(socket as unknown as WebSocket, JSON.stringify({ type: 'room:rename', name }));
      const readName = (socket: MockSocket) => (socket.lastSync()?.room as RoomSessionState | undefined)?.name;

      rename(peer, 'Tên của người chơi');
      rename(spectator, 'Tên của khán giả');
      rename(host, ' \u202e ');
      rename(host, 42);
      assert.equal(readName(host), room.name);
      assert.equal(rm.listPublicRooms()[0]?.name, room.name);
      assert.equal(host.sent.at(-1)?.type, 'toast');

      const title = `Phòng ${'🎮'.repeat(MAX_ROOM_NAME_LENGTH - 6)}`;
      rename(host, `  Pho\u0300ng \u202e ${'🎮'.repeat(MAX_ROOM_NAME_LENGTH)}  `);
      for (const socket of [host, peer, spectator]) {
        assert.equal(readName(socket), title);
      }
      assert.equal(rm.listPublicRooms()[0]?.name, title);
      assert.equal(snapshots.at(-1)?.listing?.name, title);
      assert.equal(snapshots.at(-1)?.code, room.code);

      rm.handleSocketMessage(host as unknown as WebSocket, JSON.stringify({ type: 'match:start' }));
      assert.equal(rm.listPublicRooms()[0]?.status, 'in_progress');
      rename(host, 'Tên khi đang chơi');
      assert.equal(readName(host), title);
      assert.equal(rm.listPublicRooms()[0]?.name, title);

      const ranked = rm.createRoom('ranked', { name: 'Ranked' }, { isRanked: true });
      const rankedHost = attachPlayer(rm, ranked.code, 'ranked');
      rename(rankedHost, 'Tên xếp hạng mới');
      assert.equal(readName(rankedHost), ranked.name);
    });

    it('defaults to discovered packs and only accepts IDs from that catalog', () => {
      const rm = createManager();
      const room = rm.createRoom('host', { name: 'Host' });
      const ws = attachPlayer(rm, room.code, 'host', { name: 'Host' });
      const readSelection = () => (ws.lastSync()!.room as { config: { questionPacks: string[] } }).config.questionPacks;
      assert.deepEqual(readSelection(), [...SERVER_QUESTION_PACK_IDS]);

      const selected = SERVER_QUESTION_PACK_IDS.at(-1)!;
      const unknown = `${selected} invalid`;
      const select = (questionPacks: string[]) => rm.handleSocketMessage(
        ws as unknown as WebSocket,
        JSON.stringify({ type: 'room:update_config', questionPacks }),
      );
      select([unknown, selected, selected]);
      assert.deepEqual(readSelection(), [selected]);
      select([unknown]);
      assert.deepEqual(readSelection(), [selected]);
      cleanupRoomSockets(rm, [ws]);
    });

    it('validates seconds per answer in the lobby and applies it to the live floor', () => {
      const rm = createManager();
      const room = rm.createRoom('host', { name: 'Host' });
      const host = attachPlayer(rm, room.code, 'host');
      const guest = attachPlayer(rm, room.code, 'guest');
      const read = () => (host.lastSync()!.room as { config: { secondsPerAnswer: number } }).config.secondsPerAnswer;
      const set = (value: unknown, socket = host) => rm.handleSocketMessage(
        socket as unknown as WebSocket,
        JSON.stringify({ type: 'room:update_config', secondsPerAnswer: value }),
      );

      assert.equal(read(), 7);
      set(10, guest);
      assert.equal(read(), 7);
      set(0);
      assert.equal(read(), 3);
      set(45);
      assert.equal(read(), 15);
      set(8.6);
      assert.equal(read(), 9);
      set('12');
      set(Infinity); // Serialized to null by the socket client.
      set(undefined);
      assert.equal(read(), 9);

      rm.handleSocketMessage(host as unknown as WebSocket, JSON.stringify({ type: 'match:start' }));
      const state = host.lastSync()!.matchState as { requiredAnswers: number; floorDuration: number; hpLossPenalty: number };
      assert.equal(state.floorDuration, state.requiredAnswers * 9);
      assert.equal(state.hpLossPenalty, state.floorDuration / 2);
      set(12);
      assert.equal(read(), 9);
      cleanupRoomSockets(rm, [host, guest]);
    });

    it('enforces config clamping, chat sanitization/mute, skin censorship into match, and kick blocklist', () => {
      const rm = createManager();
      const session = rm.createRoom('host', { name: 'Host' }, { isPublic: true, isGuest: false });
      const wsHost = attachPlayer(rm, session.code, 'host', { name: 'Host' });
      const wsGuest = attachPlayer(rm, session.code, 'guest1', {
        name: 'Guest',
        isGuest: true,
        avatarDataUrl: 'data:image/png;base64,AVATAR',
      });

      // Non-host cannot update config
      rm.handleSocketMessage(
        wsGuest as unknown as WebSocket,
        JSON.stringify({ type: 'room:update_config', powerUpsEnabled: false }),
      );
      assert.equal((wsHost.lastSync()!.room as { config: { powerUpsEnabled: boolean } }).config.powerUpsEnabled, true);

      // Host disables powerUps & shrinks maxPlayers below limit (clamped to min 2)
      rm.handleSocketMessage(
        wsHost as unknown as WebSocket,
        JSON.stringify({ type: 'room:update_config', powerUpsEnabled: false, maxPlayers: 1, questionPacks: ['tech'] }),
      );
      const updatedRoom = wsHost.lastSync()!.room as {
        config: { powerUpsEnabled: boolean; maxPlayers: number; questionPacks: string[] };
      };
      assert.equal(updatedRoom.config.powerUpsEnabled, false);
      assert.equal(updatedRoom.config.maxPlayers, 2);
      assert.deepEqual(updatedRoom.config.questionPacks, ['tech']);

      // Lobby chat works for unmuted guest
      rm.handleSocketMessage(wsGuest as unknown as WebSocket, JSON.stringify({ type: 'lobby:chat', text: '  Xin   chào!  ' }));
      assert.ok(wsHost.sent.some((m) => m.type === 'lobby:chat' && (m.message as { text: string }).text === 'Xin chào!'));

      // Host mutes guest -> guest chat blocked + toast
      rm.handleSocketMessage(wsHost as unknown as WebSocket, JSON.stringify({ type: 'room:toggle_mute', targetId: 'guest1', muted: true }));
      const guestSentBefore = wsGuest.sent.length;
      rm.handleSocketMessage(wsGuest as unknown as WebSocket, JSON.stringify({ type: 'lobby:chat', text: 'Blocked?' }));
      assert.ok(wsGuest.sent.slice(guestSentBefore).some((m) => m.type === 'toast'));

      // Host censors guest skin -> avatarDataUrl masked to null and stays censored when match starts
      rm.handleSocketMessage(wsHost as unknown as WebSocket, JSON.stringify({ type: 'room:toggle_censor_skin', targetId: 'guest1', censored: true }));
      const censoredLobby = (wsHost.lastSync()!.room as { players: Array<{ id: string; avatarDataUrl: string | null; skinCensored: boolean }> }).players.find((p) => p.id === 'guest1');
      assert.equal(censoredLobby?.skinCensored, true);
      assert.equal(censoredLobby?.avatarDataUrl, null);

      rm.handleSocketMessage(wsHost as unknown as WebSocket, JSON.stringify({ type: 'match:start' }));
      const matchPlayers = (wsHost.lastSync()!.matchState as { players: Array<{ id: string; avatarDataUrl: string | null; skinCensored: boolean; muted: boolean }> }).players;
      const gMatch = matchPlayers.find((p) => p.id === 'guest1');
      assert.equal(gMatch?.skinCensored, true);
      assert.equal(gMatch?.avatarDataUrl, null);
      assert.equal(gMatch?.muted, true);

      // Muted active/turn player's typing is NOT broadcast to peers
      const hostSentBeforeType = wsHost.sent.length;
      rm.handleSocketMessage(wsGuest as unknown as WebSocket, JSON.stringify({ type: 'match:typing', text: 'secret' }));
      assert.equal(wsHost.sent.slice(hostSentBeforeType).some((m) => m.type === 'typing'), false);

      // Back to lobby then kick guest -> closes with 4003 & permanently blocks rejoin
      rm.handleSocketMessage(wsHost as unknown as WebSocket, JSON.stringify({ type: 'match:back_to_lobby' }));
      rm.handleSocketMessage(wsHost as unknown as WebSocket, JSON.stringify({ type: 'room:kick_player', targetId: 'guest1' }));
      assert.equal(wsGuest.closed?.code, 4003);
      const rejoin = rm.validateJoinRoom(session.code, 'guest1', true);
      assert.equal(rejoin.ok, false);
      assert.equal(!rejoin.ok ? rejoin.status : 0, 403);

      cleanupRoomSockets(rm, [wsHost]);
    });

    it('lets only the host mute chat and hide skins during a match, and reverses both in-game', () => {
      const rm = createManager();
      const { code } = rm.createRoom('host', { name: 'Host' });
      const host = attachPlayer(rm, code, 'host');
      const peer = attachPlayer(rm, code, 'peer', { avatarDataUrl: FIXTURES.PNG });
      const observer = attachPlayer(rm, code, 'observer');
      const send = (socket: MockSocket, message: Record<string, unknown>) =>
        rm.handleSocketMessage(socket as unknown as WebSocket, JSON.stringify(message));
      send(host, { type: 'match:start' });
      const state = () => host.lastSync()!.matchState as MatchState;
      const player = (id: string) => state().players.find((p) => p.id === id)!;
      assert.equal(state().phase, 'turn');
      assert.ok(player('peer').avatarHash);

      send(peer, { type: 'room:toggle_mute', targetId: 'observer' });
      send(peer, { type: 'room:toggle_censor_skin', targetId: 'observer' });
      assert.equal(player('observer').muted, false);
      assert.equal(player('observer').skinCensored, false);

      send(host, { type: 'room:toggle_mute', targetId: 'peer' });
      send(host, { type: 'room:toggle_censor_skin', targetId: 'peer' });
      assert.equal(player('peer').muted, true);
      assert.equal(player('peer').skinCensored, true);
      assert.equal(player('peer').avatarHash, null);
      send(peer, { type: 'lobby:chat', text: 'Hidden chat message' });
      assert.ok(!observer.sent.some((m) => m.type === 'lobby:chat' && (m.message as { text: string }).text === 'Hidden chat message'));

      send(host, { type: 'room:toggle_mute', targetId: 'peer' });
      send(host, { type: 'room:toggle_censor_skin', targetId: 'peer' });
      assert.equal(player('peer').muted, false);
      assert.equal(player('peer').skinCensored, false);
      assert.ok(player('peer').avatarHash);
      send(peer, { type: 'lobby:chat', text: 'Visible chat message' });
      assert.ok(observer.sent.some((m) => m.type === 'lobby:chat' && (m.message as { text: string }).text === 'Visible chat message'));
    });

    it('transfers host role and clears mute when host leaves', () => {
      const rm = createManager();
      const session = rm.createRoom('host', { name: 'Host' }, { isPublic: true });
      const wsHost = attachPlayer(rm, session.code, 'host', { name: 'Host' });
      const wsP2 = attachPlayer(rm, session.code, 'p2', { name: 'P2' });

      rm.handleSocketMessage(wsHost as unknown as WebSocket, JSON.stringify({ type: 'room:toggle_mute', targetId: 'p2', muted: true }));
      rm.handleSocketMessage(wsHost as unknown as WebSocket, JSON.stringify({ type: 'room:leave' }));

      const syncRoom = wsP2.lastSync()!.room as { hostId: string; players: Array<{ id: string; muted: boolean }> };
      assert.equal(syncRoom.hostId, 'p2');
      assert.equal(syncRoom.players[0].muted, false);
    });
  });

  describe('Return to the same room after results', () => {
    function setupReplay() {
      const rm = createManager();
      const room = rm.createRoom('host', { name: 'Host' }, { isPublic: false, isGuest: true });
      const attach = (id: string) => attachPlayer(rm, room.code, id, { isGuest: true });
      const sockets = { host: attach('host'), peer: attach('peer'), third: attach('third'), fourth: attach('fourth') };
      const send = (socket: MockSocket, type: string) => rm.handleSocketMessage(socket as unknown as WebSocket, JSON.stringify({ type }));
      const state = (socket: MockSocket) => socket.lastSync() as unknown as {
        room: { code: string; hostId: string; players: PlayerSetup[] }; matchState: MatchState;
      };
      send(sockets.host, 'match:start');
      const internal = (rm as unknown as { rooms: Map<string, { matchState: MatchState }> }).rooms.get(room.code)!;
      internal.matchState = { ...internal.matchState, phase: 'victory', winnerId: 'peer' };
      const watch = new MockSocket();
      assert.deepEqual(rm.attachPlayerSocket(watch as unknown as WebSocket, room.code, 'watch', { name: 'Watch' }, true, { spectate: true }),
        { ok: true, joinedAs: 'spectator' });
      send(watch, 'match:play_again');
      assert.equal(state(sockets.peer).matchState.phase, 'victory');
      return { rm, room, sockets, state, send, attach };
    }

    it('lets non-hosts return independently and keeps a host who returns before the deadline', (t) => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const { room, sockets: { host, peer, third }, state, send } = setupReplay();
      send(peer, 'match:play_again');
      assert.equal(state(peer).matchState.phase, 'lobby');
      assert.equal(state(peer).room.code, room.code);
      assert.equal(state(peer).room.hostId, 'host');
      assert.equal(state(host).matchState.phase, 'victory');
      assert.equal(state(third).matchState.winnerId, 'peer');
      send(peer, 'match:start');
      assert.equal(state(peer).matchState.phase, 'lobby');
      t.mock.timers.tick(REPLAY_HOST_GRACE_MS - 1);
      send(host, 'match:play_again');
      t.mock.timers.tick(2);
      assert.equal(state(peer).room.hostId, 'host');
      assert.equal(state(host).matchState.phase, 'lobby');
      send(host, 'match:start');
      assert.deepEqual(state(host).matchState.players.map(({ id }) => id), ['host', 'peer']);
      assert.equal(state(third).matchState.phase, 'victory');
      send(third, 'match:play_again');
      assert.equal(state(third).matchState.phase, 'lobby');
      assert.equal(state(third).room.players.find(({ id }) => id === 'third')?.waitingForNextMatch, true);
      send(host, 'match:back_to_lobby');
      assert.equal(state(third).room.players.find(({ id }) => id === 'third')?.waitingForNextMatch, false);
    });

    it('promotes only a connected returned player and does not let a late host take back the role', (t) => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const { room, sockets: { host, peer, third, fourth }, state, send } = setupReplay();
      send(third, 'match:play_again');
      t.mock.timers.tick(REPLAY_HOST_GRACE_MS);
      assert.equal(state(third).room.hostId, 'third');
      send(third, 'match:start');
      assert.equal(state(third).matchState.phase, 'lobby');
      send(host, 'match:play_again');
      assert.equal(state(host).room.hostId, 'third');
      assert.equal(state(host).room.code, room.code);
      assert.equal(state(peer).matchState.phase, 'victory');
      assert.equal(state(fourth).matchState.phase, 'victory');
      send(third, 'match:start');
      assert.deepEqual(state(third).matchState.players.map(({ id }) => id), ['host', 'third']);
    });

    it('allows the host to reconnect during the replay window without early eviction', (t) => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const { rm, sockets: { host, peer }, state, send, attach } = setupReplay();
      rm.handleSocketDisconnect(host as unknown as WebSocket);
      t.mock.timers.tick(REPLAY_HOST_GRACE_MS - 100);
      send(peer, 'match:play_again');
      t.mock.timers.tick(101);
      assert.equal(state(peer).room.hostId, 'host');
      const reconnected = attach('host');
      assert.equal(state(reconnected).matchState.phase, 'victory');
      send(reconnected, 'match:play_again');
      assert.equal(state(peer).room.hostId, 'host');
      assert.equal(state(reconnected).matchState.phase, 'lobby');
    });

    it('evicts a still disconnected host at the deadline and keeps the returning players in their room', (t) => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const { rm, room, sockets: { host, peer }, state, send } = setupReplay();
      rm.handleSocketDisconnect(host as unknown as WebSocket);
      send(peer, 'match:play_again');
      t.mock.timers.tick(REPLAY_HOST_GRACE_MS);
      assert.equal(state(peer).room.hostId, 'peer');
      assert.equal(state(peer).room.code, room.code);
      assert.equal(state(peer).matchState.phase, 'lobby');
      assert.ok(!state(peer).room.players.some(({ id }) => id === 'host'));
    });
  });

  describe('Ranked Queue & ELO matchmaking', () => {
    it('pairs close ELO players immediately within ±300 window and widens / never hangs after >=6s', () => {
      const rm = createManager();
      const internal = rm as unknown as {
        userEloStore: Map<string, { elo: number; rankedGames: number }>;
        rankedQueue: Map<string, { enqueuedAt: number }>;
      };
      internal.userEloStore.set('r1', { elo: 1000, rankedGames: 10 });
      internal.userEloStore.set('r_far', { elo: 2000, rankedGames: 10 });
      internal.userEloStore.set('r2', { elo: 1200, rankedGames: 10 });

      const q1 = rm.joinRankedQueue('r1', { name: 'R1' });
      assert.equal(q1.status, 'waiting');

      // Far ELO (2000 vs 1000 = 1000 diff) does not pair immediately
      const qFar = rm.joinRankedQueue('r_far', { name: 'RFar' });
      assert.equal(qFar.status, 'waiting');

      // Close ELO (1200 vs 1000 = 200 <= 300) pairs immediately!
      const qClose = rm.joinRankedQueue('r2', { name: 'R2' });
      assert.equal(qClose.status, 'matched');
      const r1Poll = rm.pollRankedQueue('r1');
      assert.equal(r1Poll.status, 'matched');
      if (qClose.status === 'matched' && r1Poll.status === 'matched') {
        assert.equal(qClose.room.code, r1Poll.room.code);
        assert.equal(qClose.room.isRanked, true);
      }

      // Backdate r_far enqueuedAt by 7s -> falls back so player isn't left hanging
      internal.rankedQueue.get('r_far')!.enqueuedAt = Date.now() - 7000;
      const pollFar = rm.pollRankedQueue('r_far');
      assert.equal(pollFar.status, 'matched');
    });

    it('persists Ranked ELO changes server-side to UserRepository and Redis cache even when loser leaves early', async () => {
      const { InMemoryUserRepository } = await import('../../server/db/userRepository.ts');
      const { createRedisStore } = await import('../../server/redis.ts');
      const repo = new InMemoryUserRepository();
      const redis = createRedisStore();
      await repo.upsertDiscordUser({ discordId: '1001', username: 'Winner' });
      await repo.upsertDiscordUser({ discordId: '1002', username: 'Leaver' });

      const rm = new RoomManager({ userRepository: repo, redisStore: redis });
      managers.push(rm);

      await rm.preloadPlayerStats('discord:1001', false);
      await rm.preloadPlayerStats('discord:1002', false);

      rm.joinRankedQueue('discord:1001', { name: 'Winner' });
      const matched = rm.joinRankedQueue('discord:1002', { name: 'Leaver' });
      assert.equal(matched.status, 'matched');
      if (matched.status !== 'matched') return;

      const ws1 = attachPlayer(rm, matched.room.code, 'discord:1001', { name: 'Winner' });
      const ws2 = attachPlayer(rm, matched.room.code, 'discord:1002', { name: 'Leaver' });

      rm.handleSocketMessage(ws1 as unknown as WebSocket, JSON.stringify({ type: 'match:start' }));
      // Leaver disconnects early mid-match -> triggers victory for Winner + immediate server persistence
      rm.handleSocketMessage(ws2 as unknown as WebSocket, JSON.stringify({ type: 'room:leave' }));
      await rm.flushPendingPersistence();

      const p1 = await repo.getProfile('discord:1001');
      const p2 = await repo.getProfile('discord:1002');
      assert.ok(p1 && p2);
      assert.equal(p1.rankedGames, 1);
      assert.equal(p1.rankedWins, 1);
      assert.ok(p1.elo > 500);
      assert.equal(p2.rankedGames, 1);
      assert.equal(p2.rankedWins, 0);
      assert.ok(p2.elo < 500);

      const cachedP2 = await redis.getCachedElo('discord:1002');
      assert.deepEqual(cachedP2, { elo: p2.elo, rankedGames: 1 });
    });
  });

  describe('In-match Ink masking of typing indicators', () => {
    it('masks typing with •••• until Ink expires after 15 seconds', (t) => {
      t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() });
      const rm = createManager();
      const session = rm.createRoom('p1', { name: 'P1' }, { isPublic: true });
      const ws1 = attachPlayer(rm, session.code, 'p1', { name: 'P1' });
      const ws2 = attachPlayer(rm, session.code, 'p2', { name: 'P2' });
      rm.handleSocketMessage(ws1 as unknown as WebSocket, JSON.stringify({ type: 'match:start' }));

      // Give players power and ink P1
      const internal = rm as unknown as {
        rooms: Map<string, { matchState: MatchState }>;
      };
      const room = internal.rooms.get(session.code)!;
      room.matchState.turnTimeRemaining = 20;
      room.matchState.players.forEach((p) => (p.power = DEFAULT_GAME_CONFIG.powerBarMax));

      rm.handleSocketMessage(ws2 as unknown as WebSocket, JSON.stringify({ type: 'match:use_ink', targetId: 'p1' }));
      rm.handleSocketMessage(ws1 as unknown as WebSocket, JSON.stringify({ type: 'match:typing', text: 'secret answer' }));

      const typingEvt = ws2.sent.find((m) => m.type === 'typing');
      assert.ok(typingEvt);
      assert.equal(typingEvt.text, '••••');

      for (let i = 0; i < 299; i++) t.mock.timers.tick(50);
      assert.ok(room.matchState.players[0].inkRemaining > 0);
      // Allow one additional simulation tick for floating-point countdown rounding.
      t.mock.timers.tick(50);
      t.mock.timers.tick(50);
      assert.equal(room.matchState.players[0].inkRemaining, 0);
      assert.equal(room.matchState.players[0].inkStyleId, null);
      rm.handleSocketMessage(ws1 as unknown as WebSocket, JSON.stringify({ type: 'match:typing', text: 'visible answer' }));
      assert.equal(ws2.sent.filter((m) => m.type === 'typing').at(-1)?.text, 'visible answer');
    });
  });

  it('rejects a 1-HP Grab target without consuming the pending selection', () => {
    const rm = createManager();
    const { code } = rm.createRoom('p1', { name: 'P1' });
    const ws1 = attachPlayer(rm, code, 'p1');
    const ws2 = attachPlayer(rm, code, 'p2');
    attachPlayer(rm, code, 'p3');
    const send = (socket: MockSocket, type: string, targetId?: string) =>
      rm.handleSocketMessage(socket as unknown as WebSocket, JSON.stringify({ type, targetId }));
    send(ws1, 'match:start');

    const room = (rm as unknown as { rooms: Map<string, {
      matchState: MatchState;
      grabTargetingActorId: string | null;
      grabBeatdown: { targetId: string } | null;
    }> }).rooms.get(code)!;
    room.matchState.players.find((p) => p.id === 'p1')!.health = 1;
    room.matchState.players.find((p) => p.id === 'p2')!.power = DEFAULT_GAME_CONFIG.powerBarMax;
    send(ws2, 'match:activate_grab');
    assert.equal(room.grabTargetingActorId, 'p2');
    send(ws2, 'match:select_grab_target', 'p1');
    assert.equal(room.grabTargetingActorId, 'p2');
    assert.equal(room.grabBeatdown, null);

    send(ws2, 'match:select_grab_target', 'p3');
    assert.equal(room.grabTargetingActorId, null);
    assert.equal((room.grabBeatdown as { targetId: string } | null)?.targetId, 'p3');
  });

  describe('[BUG PROBE] RoomManager Security, Concurrency & Gameplay Bugs', () => {
    it('[BUG PROBE] server must NOT trust arbitrary client-supplied ELO/rankedGames on first sighting', () => {
      const rm = createManager();
      const session = rm.createRoom('spoof_uid', { name: 'Spoofer', elo: 4999, rankedGames: 250 }, { isPublic: true });
      const host = session.players.find((p) => p.id === 'spoof_uid');
      assert.equal(
        host?.elo,
        500,
        `BUG DETECTED (server/roomManager.ts:326-346): resolveRankedStats seeded userEloStore with client-supplied elo=${host?.elo} instead of authoritative baseline/DB.`,
      );
    });

    it('[BUG PROBE] Grab targeting lock (grabTargetingActorId) should clear on floor advance or timeout rather than staying locked for the entire match', () => {
      const rm = createManager();
      const session = rm.createRoom('p1', { name: 'P1' }, { isPublic: true });
      const ws1 = attachPlayer(rm, session.code, 'p1', { name: 'P1' });
      const ws2 = attachPlayer(rm, session.code, 'p2', { name: 'P2' });
      rm.handleSocketMessage(ws1 as unknown as WebSocket, JSON.stringify({ type: 'match:start' }));

      const internal = rm as unknown as {
        rooms: Map<
          string,
          {
            grabTargetingActorId: string | null;
            matchState: {
              phase: string;
              floor: number;
              requiredAnswers: number;
              currentQuestion: { id: string } | null;
              players: Array<{ power: number }>;
            };
          }
        >;
      };
      const room = internal.rooms.get(session.code)!;
      room.matchState.players.forEach((p) => (p.power = 100));

      // P2 activates Grab off-turn and never selects a target
      rm.handleSocketMessage(ws2 as unknown as WebSocket, JSON.stringify({ type: 'match:activate_grab' }));
      assert.equal(room.grabTargetingActorId, 'p2');

      // P1 clears the floor -> moves to floorEnd -> advances to Floor 2
      const q = SERVER_QUESTIONS.find((entry) => entry.id === room.matchState.currentQuestion?.id)!;
      room.matchState.requiredAnswers = 1;
      rm.handleSocketMessage(ws1 as unknown as WebSocket, JSON.stringify({ type: 'match:submit_answer', answer: q.answers[0].canonical }));
      assert.equal(room.matchState.phase, 'floorEnd');

      // Advance simulation past floorTransitionMs
      const stepFn = (rm as unknown as { stepRoomSimulation: (r: unknown) => void }).stepRoomSimulation.bind(rm);
      (room as unknown as { matchState: { phaseDelayRemainingMs: number } }).matchState.phaseDelayRemainingMs = 5;
      stepFn(room);
      assert.equal(room.matchState.floor, 2);

      // Expected: grabTargetingActorId should be cleared on floor advance so Grab isn't permanently deadlocked!
      assert.equal(
        room.grabTargetingActorId,
        null,
        `BUG DETECTED (server/roomManager.ts:1230,1461): grabTargetingActorId remained "${room.grabTargetingActorId}" across floor advance, permanently locking Grab for ALL players.`,
      );
    });

    it('[BUG PROBE] concurrent random-join or code-join validation on a 1-slot-left room should not both report available', () => {
      const rm = createManager();
      const session = rm.createRoom('host', { name: 'Host' }, { isPublic: true });
      const wsHost = attachPlayer(rm, session.code, 'host');
      rm.handleSocketMessage(
        wsHost as unknown as WebSocket,
        JSON.stringify({ type: 'room:update_config', maxPlayers: 2 }),
      );

      // Two concurrent players ask to join before WS handshake completes
      const joinA = rm.joinOrCreateRandomPublicRoom('pA', { name: 'A' }, true);
      const joinB = rm.joinOrCreateRandomPublicRoom('pB', { name: 'B' }, true);

      // If both joinedExisting into the same maxPlayers=2 room, the second will fail WS auth with 4004!
      const bothAssignedSame2CapRoom =
        joinA.joinedExisting && joinB.joinedExisting && joinA.room.code === joinB.room.code;
      assert.equal(
        bothAssignedSame2CapRoom,
        false,
        `BUG DETECTED: joinOrCreateRandomPublicRoom assigned both pA and pB to 2-cap room #${joinA.ok ? joinA.room.code : 'none'} without reserving a slot.`,
      );
    });

    it('[BUG PROBE] unqueued player should NOT bypass Ranked matchmaking using 6-char room code', () => {
      const rm = createManager();
      const ranked = rm.createRoom('r1', { name: 'R1', elo: 500 }, { isRanked: true, isPublic: false });
      attachPlayer(rm, ranked.code, 'r1', { elo: 500 });

      const hijack = rm.validateJoinRoom(ranked.code, 'unmatched_high_elo', false);
      assert.equal(
        hijack.ok,
        false,
        `BUG DETECTED (server/roomManager.ts:696-733): Ranked room #${ranked.code} allows direct join by code without queue assignment.`,
      );
    });

    it('[BUG PROBE] host must NOT be able to kick opponent mid-match for instant Ranked Victory + ELO gain', () => {
      const rm = createManager();
      rm.joinRankedQueue('r1', { name: 'R1' });
      const matched = rm.joinRankedQueue('r2', { name: 'R2' });
      assert.equal(matched.status, 'matched');
      if (matched.status !== 'matched') return;
      const ws1 = attachPlayer(rm, matched.room.code, 'r1');
      attachPlayer(rm, matched.room.code, 'r2');

      rm.handleSocketMessage(ws1 as unknown as WebSocket, JSON.stringify({ type: 'match:start' }));
      rm.handleSocketMessage(ws1 as unknown as WebSocket, JSON.stringify({ type: 'room:kick_player', targetId: 'r2' }));

      const last = ws1.lastSync()!.matchState as { phase: string; winnerId: string | null };
      assert.notEqual(
        last.phase,
        'victory',
        `BUG DETECTED (server/roomManager.ts:1072-1095): Host kicked opponent r2 during live Ranked match and received instant victory (winnerId=${last.winnerId}) and ELO gain!`,
      );
    });

    it('[BUG PROBE] Ranked room host should NOT be able to alter Ranked rules (maxPlayers / powerUpsEnabled) or kick queued opponents in lobby', () => {
      const rm = createManager();
      rm.joinRankedQueue('r1', { name: 'R1' });
      const matched = rm.joinRankedQueue('r2', { name: 'R2' });
      assert.equal(matched.status, 'matched');
      if (matched.status !== 'matched') return;
      const ws1 = attachPlayer(rm, matched.room.code, 'r1');
      attachPlayer(rm, matched.room.code, 'r2');

      rm.handleSocketMessage(
        ws1 as unknown as WebSocket,
        JSON.stringify({ type: 'room:update_config', powerUpsEnabled: false, maxPlayers: 2 }),
      );
      rm.handleSocketMessage(
        ws1 as unknown as WebSocket,
        JSON.stringify({ type: 'room:kick_player', targetId: 'r2' }),
      );
      const roomAfter = ws1.lastSync()!.room as {
        config: { powerUpsEnabled: boolean };
        players: unknown[];
      };
      assert.equal(
        roomAfter.config.powerUpsEnabled,
        true,
        `BUG DETECTED (server/roomManager.ts:951-983): Host disabled powerUpsEnabled in an official Ranked room.`,
      );
      assert.equal(
        roomAfter.players.length,
        2,
        `BUG DETECTED (server/roomManager.ts:1072-1095): Host kicked queued opponent in an official Ranked lobby.`,
      );
    });
  });

  describe('Spectator mode & server-side read-only enforcement', () => {
    it('attaches spectators to full/ongoing rooms without taking a player slot, blocks gameplay writes, and allows promotion when a lobby slot opens', () => {
      const rm = createManager();
      const session = rm.createRoom('host', { name: 'Host' }, { isPublic: true });
      const wsHost = attachPlayer(rm, session.code, 'host', { name: 'Host' });
      rm.handleSocketMessage(
        wsHost as unknown as WebSocket,
        JSON.stringify({ type: 'room:update_config', maxPlayers: 2 }),
      );
      const wsP2 = attachPlayer(rm, session.code, 'p2', { name: 'P2' });

      // Room is full (2/2) -> 3rd user attaches as spectator
      const joinSpec = rm.validateJoinRoom(session.code, 'spec1', true);
      assert.equal(joinSpec.ok, true);
      if (joinSpec.ok) {
        assert.equal(joinSpec.joinedAs, 'spectator');
        assert.equal(joinSpec.room.players.length, 2);
      }

      const wsSpec = new MockSocket();
      const attached = rm.attachPlayerSocket(
        wsSpec as unknown as WebSocket,
        session.code,
        'spec1',
        { name: 'Watcher' },
        true,
      );
      assert.equal(attached.ok, true);
      if (attached.ok) assert.equal(attached.joinedAs, 'spectator');

      // Start match -> spectator receives sync & cannot submit answers, chat, or kick
      rm.handleSocketMessage(wsHost as unknown as WebSocket, JSON.stringify({ type: 'match:start' }));
      const syncSpec = wsSpec.lastSync() as {
        room: { players: unknown[]; spectators: Array<{ id: string }> };
        matchState: { phase: string; claimedAnswers: unknown[]; currentQuestion: { id: string } };
      };
      assert.equal(syncSpec.matchState.phase, 'turn');
      assert.equal(syncSpec.room.players.length, 2);
      assert.equal(syncSpec.room.spectators.length, 1);

      const q = SERVER_QUESTIONS.find((entry) => entry.id === syncSpec.matchState.currentQuestion.id)!;
      rm.handleSocketMessage(
        wsSpec as unknown as WebSocket,
        JSON.stringify({ type: 'match:submit_answer', answer: q.answers[0].canonical }),
      );
      rm.handleSocketMessage(
        wsSpec as unknown as WebSocket,
        JSON.stringify({ type: 'room:kick_player', targetId: 'p2' }),
      );
      rm.handleSocketMessage(
        wsSpec as unknown as WebSocket,
        JSON.stringify({ type: 'lobby:chat', text: 'Spectator chat attempt' }),
      );

      const afterSpecAttempts = wsHost.lastSync() as {
        room: { players: unknown[] };
        matchState: { claimedAnswers: unknown[] };
      };
      assert.equal(afterSpecAttempts.matchState.claimedAnswers.length, 0);
      assert.equal(afterSpecAttempts.room.players.length, 2);
      assert.equal(
        wsHost.sent.some((m) => m.type === 'lobby:chat' && (m.message as { text: string }).text === 'Spectator chat attempt'),
        false,
      );

      // Back to lobby, P2 leaves -> spec1 can promote into player slot
      rm.handleSocketMessage(wsHost as unknown as WebSocket, JSON.stringify({ type: 'match:back_to_lobby' }));
      rm.handleSocketMessage(wsP2 as unknown as WebSocket, JSON.stringify({ type: 'room:leave' }));
      rm.handleSocketMessage(wsSpec as unknown as WebSocket, JSON.stringify({ type: 'room:join_as_player' }));

      const promotedSync = wsSpec.lastSync() as {
        room: { players: Array<{ id: string }>; spectators: unknown[] };
      };
      assert.equal(promotedSync.room.players.some((p) => p.id === 'spec1'), true);
      assert.equal(promotedSync.room.spectators.length, 0);

      cleanupRoomSockets(rm, [wsHost, wsSpec]);
    });
  });
});
