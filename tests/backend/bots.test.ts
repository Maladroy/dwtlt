import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { WebSocket } from 'ws';
import { BotMatchController, compileBotProfile, type BotAction } from '../../server/bots.ts';
import { createInitialMatch, finishPotPass } from '../../server/gameEngine.ts';
import { RoomManager } from '../../server/roomManager.ts';
import { resolveGameConfig } from '../../src/config/gameConfig.ts';
import type { MatchState, QuestionEntry } from '../../src/engine/gameTypes.ts';

const QUESTION: QuestionEntry = {
  id: 'bot-test-question', prompt: 'Name something', category: 'Test', pack: 'test', hint: '',
  answers: [
    { id: 'common', canonical: 'Alpha', aliases: [], rarity: 1 },
    { id: 'rare', canonical: 'Bánh Rang', aliases: [], rarity: 3 },
    { id: 'middle', canonical: 'Delta', aliases: [], rarity: 2 },
  ],
};
const config = resolveGameConfig();

function fixture(): MatchState {
  return createInitialMatch(['bot', 'human', 'peer'].map((id) => ({ id, name: id, color: '#abc' })),
    config, { getQuestions: () => [QUESTION] });
}

test('compiled behaviors type visible prefixes and choose a high-value unclaimed answer', () => {
  const state = fixture();
  state.currentQuestion = { ...QUESTION, answers: [...QUESTION.answers, { id: 'claimed', canonical: 'Claimed', aliases: [], rarity: 3 }] };
  state.claimedAnswers = [{ answerId: 'claimed', canonical: 'Claimed', inputText: 'Claimed', autocorrected: false,
    confidence: 1, rarity: 3, playerId: 'peer', playerName: 'peer', powerGained: 18 }];
  const profile = compileBotProfile('slow-typer', 'smart-ass', 'stumper');
  const controller = new BotMatchController(() => 0.2);
  const actions: BotAction[] = [];
  const emit = (_id: string, action: BotAction) => actions.push(action);
  for (let now = 0; now <= 5000; now += 50) controller.step(state, config, now, () => profile, false, emit);
  const frames = actions.flatMap((a) => a.type === 'match:typing' ? [a.text] : []);
  assert.ok(frames.length >= 3);
  assert.equal(frames.at(-1), 'Bánh Rang');
  assert.ok(frames.every((text, i) => 'Bánh Rang'.startsWith(text) && (!i || text.length > frames[i - 1].length)));
  assert.deepEqual(actions.filter((a) => a.type === 'match:submit_answer'), [{ type: 'match:submit_answer', answer: 'Bánh Rang' }]);
});

test('preppers use the existing timer penalty during a pass only with three connected living players', () => {
  const profile = compileBotProfile('prepper', 'spammer');
  for (const eligible of [true, false]) {
    const controller = new BotMatchController(() => 0.2);
    let state = { ...fixture(), phase: 'passing' as const, phaseDelayRemainingMs: config.potPassDelayMs };
    state.players[2].connected = eligible;
    const actions: BotAction[] = [];
    for (let now = 0; now < config.potPassDelayMs; now += 50) {
      controller.step(state, config, now, () => profile, false, (_id, action) => {
        actions.push(action);
        if (action.type === 'match:early_type_penalty') state = { ...state, earlyTypePenalized: true };
      });
    }
    assert.equal(actions[0]?.type, eligible ? 'match:early_type_penalty' : undefined);
    assert.equal(actions.filter((a) => a.type === 'match:early_type_penalty').length, eligible ? 1 : 0);
    assert.equal(actions.some((a) => a.type === 'match:typing'), eligible);
    assert.equal(actions.some((a) => a.type === 'match:submit_answer'), false);
    assert.equal(finishPotPass(state, config).turnDuration, eligible ? 10 : 15);
  }
});

test('skippers stay quiet, stumpers type a fallback, and abilities respect targets and configuration', () => {
  const state = fixture();
  state.players[1].power = config.abilityCosts.grab;
  const collect = (profile: ReturnType<typeof compileBotProfile>, random: number, options = { enabled: true, busy: false }) => {
    const controller = new BotMatchController(() => random);
    const actions: BotAction[] = [];
    for (let now = 0; now <= 5000; now += 50) {
      controller.step(state, { ...config, powerUpsEnabled: options.enabled }, now,
        (id) => id === 'peer' ? undefined : profile, options.busy, (_id, action) => actions.push(action));
    }
    return actions;
  };
  assert.deepEqual(collect(compileBotProfile('skipper', 'stumper'), 0.1), []);
  const fallback = collect(compileBotProfile('stumper'), 0.99).at(-1);
  assert.ok(fallback?.type === 'match:submit_answer');
  assert.match(fallback.answer, /^(chiu|gg|(?:ko|eo|khong) biet)$/);
  const grabber = compileBotProfile('grab-user');
  assert.deepEqual(collect(grabber, 0.1)[0], { type: 'bot:grab', targetId: 'bot' });
  assert.equal(collect(grabber, 0.1, { enabled: false, busy: false }).some((a) => a.type === 'bot:grab'), false);
  assert.equal(collect(grabber, 0.1, { enabled: true, busy: true }).some((a) => a.type === 'bot:grab'), false);
  state.players[0].inkRemaining = 2;
  assert.deepEqual(collect(compileBotProfile('ink-user'), 0.1)[0], { type: 'match:use_ink', targetId: 'peer' });
});

class Socket {
  readyState = 1;
  sent: Array<{ type: string; text?: string; room?: { hostId: string; autoStartInMs?: number }; matchState?: MatchState }> = [];
  send(raw: string): void { this.sent.push(JSON.parse(raw)); }
  close(): void { this.readyState = 3; }
  get ws(): WebSocket { return this as unknown as WebSocket; }
  lastSync() { return this.sent.filter((message) => message.type === 'sync').at(-1); }
}

test('the bounded pool fills gradually, never simulates its waiting rooms, and expires even with a spectator', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: Date.now() });
  const deleted: string[] = [];
  const manager = new RoomManager({ maxRooms: 2, onRoomDelete: (code) => deleted.push(code) });
  t.after(() => manager.dispose());
  manager.startBotRooms(2);
  const [first] = manager.listPublicRooms();
  const viewer = new Socket();
  assert.equal(first.climbers.length, 1);
  assert.equal(manager.attachPlayerSocket(viewer.ws, first.code, 'viewer', { name: 'Viewer' }, true, { spectate: true }).ok, true);
  manager.handleSocketMessage(viewer.ws, JSON.stringify({ type: 'match:start' }));
  t.mock.timers.tick(4000);
  assert.equal(manager.listPublicRooms()[0].climbers.length, 2);
  t.mock.timers.tick(4000);
  const [filled] = manager.listPublicRooms();
  assert.ok(filled.canJoin);
  assert.equal(filled.climbers.length, 3);
  assert.ok(filled.climbers.every((p) => p.isBot === undefined && !/\[Bot\]/.test(p.name)));
  assert.equal(manager.validateJoinRoom(first.code, filled.climbers[0].id).ok, false);
  assert.equal(manager.attachPlayerSocket(new Socket().ws, first.code, filled.climbers[0].id, {}).ok, false);
  assert.equal(viewer.lastSync()?.matchState?.phase, 'lobby');
  assert.equal(viewer.lastSync()?.room?.autoStartInMs, undefined);
  assert.equal(viewer.sent.some((message) => message.type === 'typing'), false);
  assert.equal(manager.getRoomCount(), 1);
  for (let i = 0; i < 13; i++) t.mock.timers.tick(4000);
  assert.deepEqual(deleted, [first.code]);
  assert.equal(viewer.readyState, 3);
  assert.equal(manager.hasRoom(first.code), false);
  assert.equal(manager.listPublicRooms()[0].climbers.length, 1);
});

test('an abandoned join reservation reopens the last seat in the room directory', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: Date.now() });
  const joinability: boolean[] = [];
  const manager = new RoomManager({ onRoomUpsert: ({ canJoin }) => joinability.push(canJoin) });
  t.after(() => manager.dispose());
  manager.startBotRooms(1);
  const [{ code }] = manager.listPublicRooms();
  t.mock.timers.tick(4000);
  t.mock.timers.tick(4000);
  assert.equal(manager.validateJoinRoom(code, 'reserved', true).ok, true);
  assert.equal(joinability.at(-1), false);
  t.mock.timers.tick(15_000);
  assert.equal(joinability.at(-1), true);
});

test('a bot stays host, starts 12 seconds after reaching near-full, and sends typing and answers', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: Date.now() });
  t.mock.method(Math, 'random', () => 0.2);
  const manager = new RoomManager();
  t.after(() => manager.dispose());
  manager.startBotRooms(1);
  const [{ code, climbers }] = manager.listPublicRooms();
  const botHostId = climbers[0].id;
  const host = new Socket();
  assert.equal(manager.validateJoinRoom(code, 'host', true).ok, true);
  assert.equal(manager.attachPlayerSocket(host.ws, code, 'host', { name: 'Host' }, true).ok, true);
  assert.equal(host.lastSync()?.room?.hostId, botHostId);
  assert.equal(host.lastSync()?.matchState?.phase, 'lobby');
  manager.handleSocketMessage(host.ws, JSON.stringify({ type: 'match:start' }));
  assert.equal(host.lastSync()?.matchState?.phase, 'lobby');
  assert.equal(host.lastSync()?.room?.autoStartInMs, undefined);
  t.mock.timers.tick(4000);
  assert.equal(host.lastSync()?.room?.autoStartInMs, 12_000);
  t.mock.timers.tick(4000);
  assert.equal(host.lastSync()?.room?.autoStartInMs, 8000, 'becoming full does not restart the countdown');
  t.mock.timers.tick(7999);
  assert.equal(host.lastSync()?.matchState?.phase, 'lobby');
  t.mock.timers.tick(1);
  assert.equal(host.lastSync()?.matchState?.phase, 'turn');
  assert.equal(host.lastSync()?.room?.autoStartInMs, undefined);

  const internal = manager as unknown as { rooms: Map<string, { matchState: MatchState }>; activeSimCodes: Set<string> };
  const room = internal.rooms.get(code)!;
  room.matchState.currentQuestion = QUESTION;
  room.matchState.requiredAnswers = 3;
  for (let i = 0; i < 36; i++) t.mock.timers.tick(50);
  const frames = host.sent.filter((message) => message.type === 'typing').map((message) => message.text);
  assert.deepEqual(frames, ['A', 'Al', 'Alp', 'Alph', 'Alpha', '']);
  const synced = host.lastSync()?.matchState;
  assert.equal(synced?.players[0]?.id, botHostId);
  assert.equal(synced?.players[0]?.isBot, undefined);
  assert.equal(synced?.currentQuestion?.answers.length, 0);
  assert.equal(synced?.claimedAnswers[0]?.answerId, 'common');

  manager.handleSocketDisconnect(host.ws);
  assert.equal(internal.activeSimCodes.has(code), false);
  const paused = room.matchState;
  t.mock.timers.tick(5000);
  assert.equal(room.matchState, paused);
  const reconnected = new Socket();
  assert.equal(manager.attachPlayerSocket(reconnected.ws, code, 'host', { name: 'Host' }, true).ok, true);
  assert.equal(internal.activeSimCodes.has(code), true);
  assert.equal(reconnected.lastSync()?.room?.hostId, botHostId);
  manager.handleSocketMessage(reconnected.ws, JSON.stringify({ type: 'room:leave' }));
  assert.equal(manager.hasRoom(code), false);
  assert.equal(internal.activeSimCodes.size, 0);
});

test('bots are ready for a rematch and the room closes after the last player disconnects', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: Date.now() });
  const manager = new RoomManager();
  t.after(() => manager.dispose());
  manager.startBotRooms(1);
  const [{ code, climbers }] = manager.listPublicRooms();
  const botHostId = climbers[0].id;
  t.mock.timers.tick(4000);
  const host = new Socket();
  assert.equal(manager.attachPlayerSocket(host.ws, code, 'host', { name: 'Host' }, true).ok, true);
  const send = (type: string) => manager.handleSocketMessage(host.ws, JSON.stringify({ type }));
  t.mock.timers.tick(4000);
  t.mock.timers.tick(4000);
  t.mock.timers.tick(4000);
  const internal = manager as unknown as { rooms: Map<string, { matchState: MatchState }> };
  const room = internal.rooms.get(code)!;
  // End this match on the next tick so the test exercises the public replay flow.
  for (const player of room.matchState.players.slice(1)) player.alive = player.id === 'host';
  room.matchState.players[0].health = 1;
  room.matchState.turnTimeRemaining = 0.01;
  t.mock.timers.tick(50);
  assert.equal(host.lastSync()?.matchState?.phase, 'victory');
  send('match:play_again');
  assert.equal(host.lastSync()?.matchState?.phase, 'lobby');
  assert.equal(host.lastSync()?.room?.hostId, botHostId);
  assert.equal(host.lastSync()?.room?.autoStartInMs, 12_000);
  for (let i = 0; i < 3; i++) t.mock.timers.tick(4000);
  assert.equal(host.lastSync()?.matchState?.players.length, 4);
  manager.handleSocketDisconnect(host.ws);
  t.mock.timers.tick(12_000);
  assert.equal(manager.hasRoom(code), false);
});

test('a full room cancels its countdown with no connected humans, and restarts it on reconnect', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: Date.now() });
  t.mock.method(Math, 'random', () => 0);
  const manager = new RoomManager();
  t.after(() => manager.dispose());
  manager.startBotRooms(2);
  const [{ code }] = manager.listPublicRooms();
  t.mock.timers.tick(4000);
  t.mock.timers.tick(4000);
  const names = manager.listPublicRooms().map((r) => r.name);
  assert.equal(new Set(names).size, 2, 'active room names are distinct even if the random draw repeats');
  const spectator = new Socket();
  assert.equal(manager.attachPlayerSocket(spectator.ws, code, 'viewer', { name: 'Viewer' }, true, { spectate: true }).ok, true);
  const human = new Socket();
  manager.attachPlayerSocket(human.ws, code, 'human', { name: 'Human' }, true);
  assert.equal(spectator.lastSync()?.room?.autoStartInMs, 12_000);
  t.mock.timers.tick(6000);
  manager.handleSocketDisconnect(human.ws);
  assert.equal(spectator.lastSync()?.room?.autoStartInMs, undefined);
  t.mock.timers.tick(1000);
  const reconnected = new Socket();
  manager.attachPlayerSocket(reconnected.ws, code, 'human', { name: 'Human' }, true);
  assert.equal(spectator.lastSync()?.room?.autoStartInMs, 12_000);
  t.mock.timers.tick(11_999);
  assert.equal(spectator.lastSync()?.matchState?.phase, 'lobby');
  t.mock.timers.tick(1);
  assert.equal(spectator.lastSync()?.matchState?.phase, 'turn');
});