import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act, useState } from 'react';
import { PerspectiveCamera } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createInitialMatch } from '../../server/gameEngine.ts';
import { GameHud } from '../../src/components/GameHud.tsx';
import { resolveGameConfig } from '../../src/config/gameConfig.ts';
import type { MatchState } from '../../src/engine/gameTypes.ts';
import { trackCameraGestures } from '../../src/scene/cameraGestures.ts';

test('the HUD keeps input focus and drafts, and displays changes to the server floor clock', async (t) => {
  const { window } = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true });
  const globals = { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = Object.fromEntries(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value });
  t.after(() => {
    for (const [key, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    window.close();
  });

  const config = resolveGameConfig();
  // Model the ink field's focus and value bridge without requiring a canvas.
  class CensorInput extends window.HTMLElement {
    inp = window.document.createElement('input');
    connectedCallback() { this.attachShadow({ mode: 'open' }).append(this.inp); }
    get value() { return this.inp.value; }
    set value(value: string) { this.inp.value = value; }
  }
  window.customElements.define('sakuga-censor', CensorInput);
  const base = createInitialMatch([
    { id: 'peer', name: 'Peer', color: '#112233' },
    { id: 'local', name: 'Local', color: '#445566' },
  ], config);
  const initial = {
    ...base,
    requiredAnswers: 5,
    floorDuration: 35,
    floorTimeRemaining: 35,
    currentQuestion: { ...base.currentQuestion!, answers: [], answerCount: 0 },
  };
  let penalties = 0;
  let answers = 0;
  const messages: string[] = [];
  const moderation: string[] = [];
  const noop = () => {};
  function Hud({ state, cameraHintDismissed, isHost }: { state: MatchState; cameraHintDismissed: boolean; isHost: boolean }) {
    const [draft, setDraft] = useState('');
    return React.createElement(GameHud, {
      matchState: state, localPlayerId: 'local', isHost, config, answerInput: draft,
      onAnswerInputChange: setDraft, onSubmitAnswer: () => { answers++; }, onEarlyTypePenalty: () => { penalties++; },
      chatMessages: [], onSendChat: (text) => messages.push(text), chatDisabled: false, cameraHintDismissed,
      onToggleMutePlayer: (id) => moderation.push(`mute:${id}`), onToggleCensorSkin: (id) => moderation.push(`skin:${id}`),
      dragMode: 'none', grabActorId: null, inkActorId: null, grabBeatdown: null, onToggleDragMode: noop,
      onSkipTurn: noop, onQuitToLobby: noop, onQuitToHome: noop, toastQueue: [], muted: false, onToggleMute: noop,
    });
  }
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(window.document.getElementById('root')!);

  const render = (state: MatchState, cameraHintDismissed = false, isHost = true) =>
    act(() => root.render(React.createElement(Hud, { state, cameraHintDismissed, isHost })));
  const findInput = (label: string) => window.document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  const typeDraft = (element: HTMLInputElement, value: string) => act(() => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(element, value);
    element.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
  const pressEnter = (element: HTMLElement) => act(() => {
    element.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  });

  try {
    await render(initial);
    const answer = findInput('Đáp án');
    assert.equal(window.document.activeElement, answer);
    await typeDraft(answer, 'Hà Nội');
    assert.equal(penalties, 1);
    await pressEnter(answer);
    assert.equal(answers, 0, 'pretyping must not submit early');

    const localTurn = { ...initial, activePlayerIndex: 1 };
    answer.setSelectionRange(2, 2);
    for (const state of [{ ...initial, phase: 'burn' as const }, { ...localTurn, phase: 'passing' as const }, localTurn]) {
      await render(state);
      assert.equal(findInput('Đáp án'), answer);
      assert.equal(window.document.activeElement, answer);
      assert.equal(answer.value, 'Hà Nội');
      assert.equal(answer.selectionStart, 2);
    }
    await pressEnter(answer);
    assert.equal(answers, 1);
    assert.equal(penalties, 1);

    await render(initial);
    const soundButton = window.document.querySelector<HTMLButtonElement>('[aria-label="Tắt âm thanh"]')!;
    soundButton.focus();
    await render(localTurn);
    assert.equal(window.document.activeElement, answer, 'refocus from a non-editor control when the turn starts');
    assert.equal(answer.value, 'Hà Nội');

    await render({ ...localTurn, players: localTurn.players.map((p) => p.id === 'local' ? { ...p, inkRemaining: 3, inkStyleId: 'ink_steam' } : p) });
    const covered = window.document.querySelector<CensorInput>('sakuga-censor')!;
    assert.equal(window.document.activeElement, covered);
    assert.equal(covered.value, 'Hà Nội');
    await render(localTurn);
    const uncovered = findInput('Đáp án');
    assert.equal(window.document.activeElement, uncovered);
    assert.equal(uncovered.value, 'Hà Nội');

    const chatToggle = window.document.querySelector<HTMLButtonElement>('[data-room-chat] button')!;
    await act(() => chatToggle.click());
    const chat = findInput('Soạn tin nhắn');
    chat.focus();
    await typeDraft(chat, '  Xin chào  ');
    await render({ ...initial, phase: 'passing', activePlayerIndex: 1 });
    await render(localTurn);
    assert.equal(window.document.activeElement, chat);
    assert.equal(chat.value, '  Xin chào  ');
    await pressEnter(chat);
    assert.equal(answers, 1, 'chat Enter must not submit an answer');
    await act(() => chat.form!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })));
    assert.deepEqual(messages, ['Xin chào']);
    assert.equal(uncovered.value, 'Hà Nội');
    const cameraHint = Array.from(window.document.querySelectorAll('p')).find((p) => p.textContent?.includes('Kéo chuột'))!;
    assert.ok(cameraHint.classList.contains('opacity-100'));
    await render(localTurn, true);
    assert.ok(cameraHint.classList.contains('opacity-0'));
    assert.equal(cameraHint.getAttribute('aria-hidden'), 'true');

    const clock = window.document.querySelector<HTMLProgressElement>('progress')!;
    const clockText = window.document.querySelector('[role="timer"]')!;
    assert.equal(clock.value, 35);
    assert.equal(clock.max, 35);
    assert.equal(clockText.textContent, '35s / 35s');
    assert.match(window.document.body.textContent ?? '', /Đáp án: 0\/5/);

    const cutState = { ...localTurn, floorTimeRemaining: 17.5, phase: 'burn' as const };
    await render(cutState);
    assert.equal(clock.value, 17.5);
    assert.equal(clockText.textContent, '18s / 35s');

    await render({ ...cutState, requiredAnswers: 6, floorDuration: 42, floorTimeRemaining: 24.5 });
    assert.equal(clock.value, 24.5);
    assert.equal(clock.max, 42);
    assert.equal(clockText.textContent, '25s / 42s');
    assert.match(window.document.body.textContent ?? '', /Đáp án: 0\/6/);

    const menu = [...window.document.querySelectorAll('button')].find((button) => button.textContent === 'Menu')!;
    await act(() => menu.click());
    const findAction = (label: string) => window.document.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);
    await act(() => findAction('Tắt chat: Peer')!.click());
    await act(() => findAction('Ẩn skin: Peer')!.click());
    assert.deepEqual(moderation, ['mute:peer', 'skin:peer']);
    assert.equal(findAction('Tắt chat: Local'), null);
    const moderated = { ...localTurn, players: localTurn.players.map((p) => p.id === 'peer' ? { ...p, muted: true, skinCensored: true } : p) };
    await render(moderated);
    assert.ok(findAction('Mở chat: Peer'));
    assert.ok(findAction('Hiện skin: Peer'));
    await render(moderated, false, false);
    assert.equal(findAction('Quản lý người chơi'), null);
  } finally {
    await act(() => root.unmount());
  }
});

test('camera gestures ignore clicks and automatic framing but recognize orbit and zoom', () => {
  const { window } = new JSDOM('<canvas></canvas>');
  const canvas = window.document.querySelector('canvas')!;
  Object.defineProperty(canvas, 'clientHeight', { value: 480 });
  canvas.setPointerCapture = () => {};
  canvas.releasePointerCapture = () => {};
  const camera = new PerspectiveCamera();
  camera.position.set(-4, 8, 13);
  const controls = new OrbitControls(camera, canvas);
  const startDistance = controls.getDistance();
  let adjustments = 0;
  const gestures = trackCameraGestures(controls, () => { adjustments++; });
  const pointer = (target: EventTarget, type: string, x: number) => {
    const event = new window.MouseEvent(type, { bubbles: true, clientX: x });
    Object.assign(event, { pointerId: 1, pointerType: 'mouse' });
    target.dispatchEvent(event);
  };

  try {
    pointer(canvas, 'pointerdown', 10);
    camera.position.x += 0.2;
    gestures.updateFrame();
    pointer(window.document, 'pointerup', 10);
    assert.equal(adjustments, 0);
    assert.equal(gestures.hasManualCamera(), false);

    pointer(canvas, 'pointerdown', 10);
    pointer(window.document, 'pointermove', 50);
    pointer(window.document, 'pointerup', 50);
    assert.equal(adjustments, 1);
    assert.equal(gestures.hasManualCamera(), true);

    gestures.resetManualCamera();
    canvas.dispatchEvent(new window.WheelEvent('wheel', { deltaY: -100, cancelable: true }));
    assert.equal(adjustments, 2);
    assert.ok(controls.getDistance() < startDistance);
  } finally {
    gestures.dispose();
    controls.dispose();
    window.close();
  }
});