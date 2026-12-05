import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  activateGrabAbility,
  addLateJoinerAtFloorOne,
  advanceToNextFloor,
  completeGrabBeatdown,
  computeFloorBaseTurnTimer,
  computePowerGain,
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
} from '../../server/gameEngine.ts';
import type { QuestionSourceProvider } from '../../server/questionBank.ts';
import { resolveGameConfig } from '../../src/config/gameConfig.ts';
import { computeFloorRules, getOffTurnGrabActor } from '../../src/engine/gameLogic.ts';
import type { PlayerSetup, QuestionEntry } from '../../src/engine/gameTypes.ts';

const TEST_QUESTION: QuestionEntry = {
  id: 'q_engine_1',
  prompt: 'Test Elements',
  category: 'Science',
  pack: 'science-nature',
  hint: 'Elements',
  answers: Array.from({ length: 12 }, (_, i) => ({
    id: `ans_${i}`,
    canonical: `Answer${i}`,
    aliases: [`Alias${i}`],
    rarity: i === 11 ? 2.8 : 1.4,
  })),
};

const TEST_PROVIDER: QuestionSourceProvider = {
  getQuestions: () => [TEST_QUESTION],
};

const LARGE_SET_PROVIDER: QuestionSourceProvider = {
  getQuestions: () => [{
    ...TEST_QUESTION,
    id: 'q_large',
    answers: Array.from({ length: 100 }, (_, i) => ({
      id: `ans_${i}`,
      canonical: `Answer${i}`,
      aliases: [`Alias${i}`],
      rarity: 1.4,
    })),
  }],
};

function makePlayers(count = 2): PlayerSetup[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `p${i + 1}`,
    name: `Player ${i + 1}`,
    color: '#ff5fa8',
    isGuest: i > 0,
    avatarDataUrl: i === 0 ? 'data:image/png;base64,AAA' : null,
  }));
}

describe('server/gameEngine.ts', () => {
  const cfg = resolveGameConfig({ maxPlayers: 4, powerUpsEnabled: true });

  describe('Core scaling formulas', () => {
    for (const [alive, answers, requiredAnswers, floorDuration, hpLossPenalty] of [
      [2, 100, 5, 35, 17.5],
      [4, 100, 7, 49, 12.25],
      [10, 100, 13, 91, 9.1],
      [10, 20, 12, 84, 8.4],
      [10, 11, 7, 49, 4.9], // Round the answer share up.
      [2, 0, 1, 7, 3.5], // Keep at least one required answer.
    ]) {
      it(`scales a floor with ${alive} alive players and ${answers} available answers`, () => {
        assert.deepEqual(computeFloorRules(alive, answers, cfg), { requiredAnswers, floorDuration, hpLossPenalty });
      });
    }

    it('keeps turn duration and power gain scaling unchanged', () => {
      assert.equal(computeFloorBaseTurnTimer(1, cfg), 15);
      assert.equal(computeFloorBaseTurnTimer(20, cfg), cfg.minFloorBaseTurnTimerSeconds);

      assert.equal(computeTurnDuration(15, 2.5, false, cfg), 12.5);
      assert.equal(computeTurnDuration(15, 0, true, cfg), 10); // earlyTypeBaseTimerSeconds
      assert.equal(computeTurnDuration(15, 20, true, cfg), cfg.minTurnTimerSeconds);

      const gain = computePowerGain(2.0, 2, cfg);
      assert.ok(gain > cfg.powerBaseFill);
    });
  });

  describe('Match initialization & Floor 1 late join', () => {
    it('initializes match in turn phase at Floor 1 with skinCensored masking avatar', () => {
      const setups = makePlayers(2);
      setups[1].skinCensored = true;
      setups[1].avatarDataUrl = 'data:image/png;base64,SECRET';

      const state = createInitialMatch(setups, cfg, TEST_PROVIDER, { isRanked: false });
      assert.equal(state.phase, 'turn');
      assert.equal(state.floor, 1);
      assert.equal(state.players.length, 2);
      assert.equal(state.players[0].health, cfg.startingHealth);
      assert.equal(state.players[1].avatarDataUrl, null);
      assert.equal(state.players[1].skinCensored, true);
      assert.equal(state.requiredAnswers, 5);
      assert.equal(state.floorDuration, 35);
      assert.equal(state.floorTimeRemaining, 35);
      assert.equal(state.hpLossPenalty, 17.5);
    });

    it('extends a live floor 1 on late join without resetting elapsed time, HP cuts, claims or the turn', () => {
      const start = createInitialMatch(makePlayers(2), cfg, LARGE_SET_PROVIDER);
      const passing = submitAnswerAction(start, 'p1', 'Answer0', cfg).state;
      const turn = finishPotPass(passing, cfg);
      const played = { ...turn, floorTimeRemaining: 32, turnTimeRemaining: 11.25 };
      const cut = completeGrabBeatdown(played, 'p1', 'p2', cfg).state;
      assert.equal(cut.floorTimeRemaining, 14.5);

      const joined = addLateJoinerAtFloorOne(cut, makePlayers(3)[2], cfg);
      assert.equal(joined.requiredAnswers, 6);
      assert.equal(joined.floorDuration, 42);
      assert.equal(joined.floorTimeRemaining, 21.5);
      assert.equal(joined.hpLossPenalty, 14);
      assert.equal(joined.claimedAnswers, cut.claimedAnswers);
      assert.equal(joined.phase, cut.phase);
      assert.equal(joined.activePlayerIndex, cut.activePlayerIndex);
      assert.equal(joined.turnDuration, cut.turnDuration);
      assert.equal(joined.turnTimeRemaining, cut.turnTimeRemaining);
      assert.equal(joined.accumulatedTurnReduction, cut.accumulatedTurnReduction);
    });

    it('keeps the ended floor unchanged if a late joiner arrives during its transition', () => {
      const start = createInitialMatch(makePlayers(2), cfg, TEST_PROVIDER);
      const ended = enterFloorEnd({ ...start, floorTimeRemaining: 0 }, 'Timer', cfg);
      const joined = addLateJoinerAtFloorOne(ended, makePlayers(3)[2], cfg);
      assert.deepEqual(joined, { ...ended, players: [...ended.players, joined.players[2]] });
      assert.equal(joined.players[2].alive, true);

      const next = advanceToNextFloor(joined, cfg, TEST_PROVIDER).state;
      assert.equal(next.requiredAnswers, 6);
      assert.equal(next.floorTimeRemaining, 42);
      assert.equal(next.hpLossPenalty, 14);
    });

    it('recomputes from the alive count on late join even after someone disconnected', () => {
      const start = createInitialMatch(makePlayers(3), cfg, TEST_PROVIDER);
      const left = eliminateDisconnectedPlayer(start, 'p2', cfg).state;
      const joined = addLateJoinerAtFloorOne(left, makePlayers(4)[3], cfg);
      assert.equal(joined.players.length, 4);
      assert.equal(joined.requiredAnswers, 6);
      assert.equal(joined.floorDuration, 42);
      assert.equal(joined.floorTimeRemaining, left.floorTimeRemaining);
      assert.equal(joined.hpLossPenalty, 14);
    });

    it('allows late joiners on Floor 1 only, rejects duplicates and Floor >= 2 or victory', () => {
      let state = createInitialMatch(makePlayers(2), cfg, TEST_PROVIDER);
      const late: PlayerSetup = { id: 'p3', name: 'Late', color: '#38bdf8', isGuest: true };

      state = addLateJoinerAtFloorOne(state, late, cfg);
      assert.equal(state.players.length, 3);
      assert.equal(state.players[2].slotIndex, 2);

      // Duplicate ignored
      const dup = addLateJoinerAtFloorOne(state, late, cfg);
      assert.equal(dup.players.length, 3);

      // Floor 2 rejected
      const floor2 = { ...state, floor: 2 };
      assert.equal(
        addLateJoinerAtFloorOne(floor2, { id: 'p4', name: 'P4', color: '#10b981' }, cfg).players.length,
        3,
      );

      // Victory rejected
      const victory = { ...state, phase: 'victory' as const };
      assert.equal(
        addLateJoinerAtFloorOne(victory, { id: 'p4', name: 'P4', color: '#10b981' }, cfg).players.length,
        3,
      );
    });
  });

  describe('Answer submission, penalties, burn, healing & floor end priority', () => {
    it('accepts valid answer, updates stats/claimedAnswers, and transitions to passing', () => {
      const state = createInitialMatch(makePlayers(2), cfg, TEST_PROVIDER);
      const outcome = submitAnswerAction(state, 'p1', 'Answer0', cfg);
      assert.equal(outcome.accepted, true);
      assert.equal(outcome.resolvedCanonical, 'Answer0');
      assert.equal(outcome.state.phase, 'passing');
      assert.equal(outcome.state.activePlayerIndex, 1);
      assert.equal(outcome.state.claimedAnswers.length, 1);
      assert.equal(outcome.state.players[0].correctAnswers, 1);
      assert.equal(outcome.state.players[0].streak, 1);
      assert.ok(outcome.state.players[0].power > 0);
    });

    it('ignores submissions from non-active player or outside turn phase', () => {
      const state = createInitialMatch(makePlayers(2), cfg, TEST_PROVIDER);
      const wrongPlayer = submitAnswerAction(state, 'p2', 'Answer0', cfg);
      assert.equal(wrongPlayer.state, state);
      assert.equal(wrongPlayer.accepted, undefined);

      const passingOutcome = submitAnswerAction(state, 'p1', 'Answer0', cfg);
      const duringPassing = submitAnswerAction(passingOutcome.state, 'p2', 'Answer1', cfg);
      assert.equal(duringPassing.state, passingOutcome.state);
    });

    it('penalizes wrong answer and triggers burn when turnTimeRemaining drops to 0', () => {
      const state = {
        ...createInitialMatch(makePlayers(2), cfg, TEST_PROVIDER),
        turnTimeRemaining: 0.8,
      };
      const wrong = submitAnswerAction(state, 'p1', 'NotARealAnswer', cfg);
      assert.equal(wrong.accepted, false);
      assert.equal(wrong.state.phase, 'burn');
      assert.equal(wrong.state.players[0].health, cfg.startingHealth - 1);
    });

    it('heals +1 HP once per floor when powerBarMax reached; leaves full when powerUpsEnabled=true vs resets to 0 when false', () => {
      const base = createInitialMatch(makePlayers(2), cfg, TEST_PROVIDER);
      const hurtPlayers = base.players.map((p, idx) =>
        idx === 0 ? { ...p, health: 1, power: cfg.powerBarMax - 5 } : p,
      );

      const withPowerUps = submitAnswerAction({ ...base, players: hurtPlayers }, 'p1', 'Answer0', cfg);
      assert.equal(withPowerUps.state.players[0].health, 2);
      assert.equal(withPowerUps.state.players[0].healedThisFloor, true);
      assert.equal(withPowerUps.state.players[0].power, cfg.powerBarMax);

      const noPowerCfg = resolveGameConfig({ maxPlayers: 4, powerUpsEnabled: false });
      const withoutPowerUps = submitAnswerAction(
        { ...base, players: hurtPlayers },
        'p1',
        'Answer0',
        noPowerCfg,
      );
      assert.equal(withoutPowerUps.state.players[0].health, 2);
      assert.equal(withoutPowerUps.state.players[0].healedThisFloor, true);
      assert.equal(withoutPowerUps.state.players[0].power, 0);
    });

    it('resets healedThisFloor ONLY on floors divisible by healResetIntervalFloors (5, 10, 15)', () => {
      let state = createInitialMatch(makePlayers(2), cfg, TEST_PROVIDER);
      state = {
        ...state,
        floor: 3,
        players: state.players.map((p, i) => (i === 0 ? { ...p, healedThisFloor: true } : p)),
      };

      const toFloor4 = advanceToNextFloor(state, cfg, TEST_PROVIDER);
      assert.equal(toFloor4.state.floor, 4);
      assert.equal(toFloor4.state.players[0].healedThisFloor, true);

      const toFloor5 = advanceToNextFloor(toFloor4.state, cfg, TEST_PROVIDER);
      assert.equal(toFloor5.state.floor, 5);
      assert.equal(toFloor5.state.players[0].healedThisFloor, false);
    });

    for (const [left, afterCut] of [[35, 17.5], [20, 5], [4, 4]]) {
      it(`cuts ${left}s to ${afterCut}s after a 17.5s HP penalty from timeout or Grab`, () => {
        const base = createInitialMatch(makePlayers(2), cfg, TEST_PROVIDER);
        const state = { ...base, floorTimeRemaining: left };
        const burn = triggerTimeoutBurn(state, cfg).state;
        assert.equal(burn.floorTimeRemaining, afterCut);
        assert.equal(burn.phase, 'burn');
        assert.equal(burn.players[0].health, state.players[0].health - 1);

        const grabbed = completeGrabBeatdown(state, 'p2', 'p1', cfg).state;
        assert.equal(grabbed.floorTimeRemaining, afterCut);
        assert.equal(grabbed.phase, 'turn');
        assert.equal(grabbed.turnTimeRemaining, state.turnTimeRemaining);
        assert.equal(grabbed.players[0].health, state.players[0].health - 1);
      });
    }

    it('continues the floor after three different players lose HP and the next answer is correct', () => {
      let state = createInitialMatch(makePlayers(4), cfg, TEST_PROVIDER);
      for (const remaining of [36.75, 24.5, 12.25]) {
        const res = triggerTimeoutBurn(state, cfg);
        assert.equal(res.state.floorTimeRemaining, remaining);
        assert.equal(res.state.phase, 'burn');
        assert.equal(res.floorEnded, undefined);
        state = finishPotPass(finishBurnAndPassPot(res.state, cfg), cfg);
      }
      const answer = submitAnswerAction(state, 'p4', 'Answer0', cfg);
      assert.equal(answer.accepted, true);
      assert.equal(answer.floorEnded, undefined);
      assert.equal(answer.state.phase, 'passing');
    });

    it('uses the same penalty after eliminating a player, then rescales on the next floor', () => {
      const smallQuestion = { ...TEST_QUESTION, id: 'q_small', answers: TEST_QUESTION.answers.slice(0, 4) };
      const nextProvider: QuestionSourceProvider = { getQuestions: () => [smallQuestion] };
      const base = createInitialMatch(makePlayers(4), { ...cfg, startingHealth: 1 }, TEST_PROVIDER);
      const burn = triggerTimeoutBurn(base, cfg).state;
      assert.equal(burn.players[0].alive, false);
      assert.equal(burn.floorTimeRemaining, 36.75);
      assert.equal(burn.floorDuration, 49);
      assert.equal(burn.requiredAnswers, 7);
      assert.equal(burn.hpLossPenalty, 12.25);

      const disconnected = eliminateDisconnectedPlayer(burn, 'p2', cfg).state;
      assert.equal(disconnected.players[1].alive, false);
      assert.equal(disconnected.floorTimeRemaining, burn.floorTimeRemaining);
      assert.equal(disconnected.floorDuration, burn.floorDuration);
      assert.equal(disconnected.requiredAnswers, burn.requiredAnswers);
      assert.equal(disconnected.hpLossPenalty, burn.hpLossPenalty);

      const next = advanceToNextFloor(disconnected, cfg, nextProvider).state;
      assert.equal(next.floor, 2);
      assert.equal(next.requiredAnswers, 3);
      assert.equal(next.floorDuration, 21);
      assert.equal(next.floorTimeRemaining, 21);
      assert.equal(next.hpLossPenalty, 10.5);
    });

    it('does not scale the floor rules with floor number or interrupt ordinary Timer expiry', () => {
      const base = createInitialMatch(makePlayers(2), cfg, TEST_PROVIDER);
      const expired = triggerTimeoutBurn({ ...base, floorTimeRemaining: 0 }, cfg);
      assert.equal(expired.floorEnded, 'Timer');
      assert.equal(expired.state.floorTimeRemaining, 0);
      assert.equal(expired.state.phaseDelayRemainingMs, cfg.floorTransitionMs);
      const next = advanceToNextFloor(expired.state, cfg, TEST_PROVIDER).state;
      assert.equal(next.requiredAnswers, base.requiredAnswers);
      assert.equal(next.floorDuration, base.floorDuration);
      assert.equal(next.hpLossPenalty, base.hpLossPenalty);
      assert.ok(next.floorBaseTurnTimer < base.floorBaseTurnTimer);
    });

    it('ends floor with Clear when requiredAnswers is met', () => {
      const twoCfg = resolveGameConfig({ maxPlayers: 2 }); // requiredAnswers = 5
      let state = createInitialMatch(makePlayers(2), twoCfg, TEST_PROVIDER);

      for (let i = 0; i < 4; i++) {
        const actorId = state.players[state.activePlayerIndex].id;
        const out = submitAnswerAction(state, actorId, `Answer${i}`, twoCfg);
        assert.equal(out.state.phase, 'passing');
        state = finishPotPass(out.state, twoCfg);
      }

      const actorId = state.players[state.activePlayerIndex].id;
      const clearOut = submitAnswerAction(state, actorId, 'Answer4', twoCfg);
      assert.equal(clearOut.floorEnded, 'Clear');
      assert.equal(clearOut.state.phase, 'floorEnd');
      assert.equal(clearOut.state.lastFloorEndReason, 'Clear');
    });
  });

  describe('Power-ups, Grab beatdown & Disconnect elimination', () => {
    it('blocks all power-up actions when powerUpsEnabled is false', () => {
      const disabledCfg = resolveGameConfig({ powerUpsEnabled: false });
      const base = createInitialMatch(makePlayers(2), disabledCfg, TEST_PROVIDER);
      const rich = { ...base, players: base.players.map((p) => ({ ...p, power: 100 })) };

      assert.equal(useInkAbility(rich, 'p1', 'p2', disabledCfg).state, rich);
      assert.equal(activateGrabAbility(rich, 'p2', disabledCfg).activated, false);
      assert.equal(useSkipTurnAbility(rich, 'p1', disabledCfg).state, rich);
    });

    it('protects 1-HP Grab targets while allowing Ink and Skip as usual', () => {
      const base = createInitialMatch(makePlayers(3), cfg, TEST_PROVIDER);
      const rich = {
        ...base,
        players: base.players.map((p, idx) => ({
          ...p,
          power: cfg.powerBarMax,
          health: idx === 0 ? 1 : 2,
        })),
      };

      // Active player cannot Grab during their own turn
      assert.equal(activateGrabAbility(rich, 'p1', cfg).activated, false);

      // Off-turn player P2 can Grab
      const grabRes = activateGrabAbility(rich, 'p2', cfg);
      assert.equal(grabRes.activated, true);
      assert.equal(grabRes.outcome.state.players[1].power, cfg.powerBarMax - cfg.abilityCosts.grab);

      // Ink can still target the 1-HP holder and lasts only 15 seconds.
      const inkRes = useInkAbility(grabRes.outcome.state, 'p3', 'p1', cfg);
      assert.equal(inkRes.state.players[0].inkRemaining, 15);

      assert.equal(completeGrabBeatdown(inkRes.state, 'p2', 'p1', cfg).state, inkRes.state);
      const beatRes = completeGrabBeatdown(inkRes.state, 'p2', 'p3', cfg);
      assert.equal(beatRes.state.players[2].health, 1);
      assert.equal(beatRes.state.players[2].alive, true);
      assert.equal(beatRes.state.players[1].grabsLanded, 1);
      assert.equal(beatRes.state.activePlayerIndex, 0);

      // Skip turn when active
      const skipRes = useSkipTurnAbility(beatRes.state, 'p1', cfg);
      assert.equal(skipRes.state.phase, 'passing');
      assert.equal(skipRes.state.activePlayerIndex, 1);
    });

    it('does not activate Grab or charge power when all opponents have 1 HP', () => {
      const base = createInitialMatch(makePlayers(2), cfg, TEST_PROVIDER);
      const state = {
        ...base,
        players: base.players.map((p) => ({ ...p, health: 1, power: cfg.powerBarMax })),
      };
      assert.equal(getOffTurnGrabActor(state, cfg, 'p2'), null);
      const result = activateGrabAbility(state, 'p2', cfg);
      assert.equal(result.activated, false);
      assert.equal(result.outcome.state, state);
    });

    it('eliminates disconnected player and triggers Victory when 1 survivor remains', () => {
      const state = createInitialMatch(makePlayers(2), cfg, TEST_PROVIDER);
      const elim = eliminateDisconnectedPlayer(state, 'p1', cfg);
      assert.equal(elim.floorEnded, 'LastSurvivor');
      assert.equal(elim.state.phase, 'victory');
      assert.equal(elim.state.winnerId, 'p2');
    });

    it('sanitizeMatchStateForClient strips secret answer arrays from MatchState', () => {
      const state = createInitialMatch(makePlayers(2), cfg, TEST_PROVIDER);
      const clientSafe = sanitizeMatchStateForClient(state);
      assert.deepEqual(clientSafe.currentQuestion?.answers, []);
      assert.equal(clientSafe.currentQuestion?.answerCount, TEST_QUESTION.answers.length);
      assert.equal(clientSafe.requiredAnswers, state.requiredAnswers);
      assert.equal(clientSafe.floorDuration, state.floorDuration);
      assert.equal(clientSafe.floorTimeRemaining, state.floorTimeRemaining);
    });
  });

  describe('Floor end Timer transition', () => {
    it('enterFloorEnd transitions to floorEnd with reason and banner', () => {
      const state = createInitialMatch(makePlayers(2), cfg, TEST_PROVIDER);
      const ended = enterFloorEnd(state, 'Timer', cfg);
      assert.equal(ended.phase, 'floorEnd');
      assert.equal(ended.lastFloorEndReason, 'Timer');
    });
  });
});
