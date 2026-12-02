import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { createInitialMatch } from '../../server/gameEngine.ts';
import { resolveGameConfig } from '../../src/config/gameConfig.ts';

test('the active player can pick an answer chip without seeing rarity scores', async (t) => {
  const dom = new JSDOM('<div id="root"></div>');
  const previous = { window: globalThis.window, document: globalThis.document, HTMLElement: globalThis.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: Reflect.get(globalThis, 'IS_REACT_ACT_ENVIRONMENT') };
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: true });
  const React = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { GameHud } = await import('../../src/components/GameHud.tsx');
  const container = document.querySelector('#root')!;
  const root = createRoot(container);
  t.after(async () => {
    await React.act(() => root.unmount());
    Object.assign(globalThis, previous);
    dom.window.close();
  });

  const config = resolveGameConfig({ powerUpsEnabled: false });
  const matchState = createInitialMatch([
    { id: 'host', name: 'Host', color: '#ff5fa8' },
    { id: 'peer', name: 'Peer', color: '#7a67e8' },
  ], config);
  const pickedAnswers: [string, number][] = [];
  const render = (localPlayerId: string) => React.act(() => root.render(React.createElement(GameHud, {
    matchState, localPlayerId, config,
    answerInput: '', onAnswerInputChange: () => {}, onSubmitAnswer: () => {},
    answerChoice: { id: 'prompt', options: ['Hạt mè', 'Hạt me'] },
    onChooseAnswer: (promptId, option) => pickedAnswers.push([promptId, option]),
    onEarlyTypePenalty: () => {}, dragMode: 'none', grabActorId: null, inkActorId: null, grabBeatdown: null,
    onToggleDragMode: () => {}, onSkipTurn: () => {}, onQuitToLobby: () => {}, onQuitToHome: () => {},
    toastQueue: [], muted: false, onToggleMute: () => {},
  })));

  const activeId = matchState.players[matchState.activePlayerIndex].id;
  await render(activeId);
  const prompt = container.querySelector('[aria-labelledby="answer-choice-label"]');
  assert.ok(prompt);
  assert.equal(prompt.querySelector('p')?.textContent, 'Bạn muốn chọn đáp án nào?');
  const choices = [...prompt.querySelectorAll('button')];
  assert.deepEqual(choices.map((chip) => chip.textContent), ['Hạt mè', 'Hạt me']);
  assert.equal(document.activeElement, choices[0]);
  await React.act(() => choices[1].click());
  assert.deepEqual(pickedAnswers, [['prompt', 1]]);
  await render(activeId === 'host' ? 'peer' : 'host');
  assert.equal(container.querySelector('[aria-labelledby="answer-choice-label"]'), null);
});