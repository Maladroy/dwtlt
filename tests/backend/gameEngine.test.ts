import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  activateGrabAbility,
  addLateJoinerAtFloorOne,
  advanceToNextFloor,
  completeGrabBeatdown,
  computeFloorBaseTurnTimer,
  computeFloorDuration,
  computePowerGain,
  computeRequiredAnswers,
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
import { getOffTurnGrabActor } from '../../src/engine/gameLogic.ts';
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
    it('computes required answers, floor duration, turn duration, and power gain cleanly', () => {
      assert.equal(computeRequiredAnswers(1, cfg, 12), 9); // 5 + (4-2)*2 + 0 = 9
      assert.equal(computeRequiredAnswers(10, cfg, 10), 10); // capped at availableAnswerCount
      assert.equal(computeFloorDuration(1, cfg), 61); // 45 + 16 = 61
      assert.equal(computeFloorDuration(20, cfg), cfg.minFloorTimerSeconds);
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

    it('triggers Rushed floor end & Rushed overload on 3rd distinct player losing HP', () => {
      let state = createInitialMatch(makePlayers(4), cfg, TEST_PROVIDER);

      // P1 burns (1st player losing HP)
      let res = triggerTimeoutBurn(state, cfg);
      assert.equal(res.state.phase, 'burn');
      assert.equal(res.state.rushedArmed, false);
      state = finishPotPass(finishBurnAndPassPot(res.state, cfg), cfg);

      // P2 burns (2nd player losing HP -> arms Rushed)
      res = triggerTimeoutBurn(state, cfg);
      assert.equal(res.state.rushedArmed, true);
      state = finishPotPass(finishBurnAndPassPot(res.state, cfg), cfg);

      // P3 burns (3rd distinct player -> Rushed overload immediate floorEnd)
      res = triggerTimeoutBurn(state, cfg);
      assert.equal(res.floorEnded, 'Rushed');
      assert.equal(res.state.phase, 'floorEnd');
      assert.equal(res.state.rushedOverload, true);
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
