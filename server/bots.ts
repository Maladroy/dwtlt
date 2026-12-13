import type { ResolvedConfig } from '../src/config/gameConfig.ts';
import { isValidGrabTarget } from '../src/engine/gameLogic.ts';
import type { MatchState, PlayerState, QuestionAnswer } from '../src/engine/gameTypes.ts';
import { evaluateEffectiveRarity } from './rarityEvaluator.ts';

type Random = () => number;
type AbilityAction = { type: 'match:use_ink' | 'bot:grab'; targetId: string };
export type BotAction = AbilityAction
  | { type: 'match:early_type_penalty' }
  | { type: 'match:typing'; text: string }
  | { type: 'match:submit_answer'; answer: string };

type Question = NonNullable<MatchState['currentQuestion']>;

interface Draft {
  thinkMs: number;
  stepMs: number;
  prep: boolean;
  skip: boolean;
  /** Added to the "does this bot know an answer" chance (-0.2 = dumber, +0.05 = sharper). */
  knowledge: number;
  /** Chance (0-1) that the submitted answer gets a typo. */
  typo: number;
  /** Chance (0-1) that the bot just mashes the keyboard instead of attempting a real answer. */
  smash: number;
  /**
   * Chance (0-1) that the bot flexes a top-tier (tier 6) answer on an attempt. Default 0: top-tier
   * answers are excluded from every bot's pool. Even with a chance, it only fires on a specialty
   * (affinity > 0) and never before TOP_TIER_MIN_CLAIMS answers have been claimed.
   */
  topTierChance: number;
  /**
   * Picks an answer from the available (unclaimed, non-top-tier) ones. May return undefined when
   * nothing suitable is left (the bot is then stumped). If unset, the BASELINE table is used.
   */
  choose?: (answers: QuestionAnswer[]) => QuestionAnswer | undefined;
  fallback?: string;
}

interface TurnContext {
  state: MatchState;
  config: ResolvedConfig;
  random: Random;
}

/** Stable "who this bot is", derived from its id so it never changes mid-match. */
interface Persona {
  /** -0.1..+0.1 recall offset: some bots are simply better than others. */
  skill: number;
  /** 0.8..1.35 multiplier on thinking time: some bots are simply slower than others. */
  pace: number;
  /** 0.25..0.75 chance to throw in a wrong guess when stumped instead of staying silent. */
  guessRate: number;
}

interface BotMemory {
  persona: Persona;
  /** >0: consecutive real answer attempts (on a roll). <0: consecutive opportunities with nothing typed. */
  streak: number;
}

interface DraftContext extends TurnContext {
  bot: BotMemory;
  /** +1 = this bot's specialty (home pack / familiar question), negative = weak spot, 0 = neutral. */
  affinity: number;
}

interface AbilityContext extends TurnContext {
  actor: PlayerState;
  active: PlayerState;
  grabBusy: boolean;
}

interface Behavior {
  draft?: (draft: Draft, ctx: DraftContext) => void;
  ability?: (ctx: AbilityContext) => AbilityAction | undefined;
}

const STUMPED = [
  // Original ones
  'chiu', 'gg', 'ko biet', 'eo biet', 'wtf', '???', 'ai biet dc', '????', 'ggggg', 'ff', 'sad', 'khong biet',

  // Vietnamese shorthand & slang (no diacritics)
  'chiu thua', 'chiu roi', 'chiu luon', 'chiu chet', 'k biet', 'kbiet', 'ko bjet',
  'bo tay', 'botay', 'toang', 'toang roi', 'het cuu', 'het cuu roi', 'kho qua',
  'kho the', 'kho vcl', 'kho vai', 'ao ma', 'ao that day', 'bi roi', 'tịt',
  'tit luon', 'dau hang', 'xin thua', 'em chiu', 'tui chiu', 'chịu', 'k biết',
  'bó tay', 'khó quá', 'chịu luôn', 'hết cứu', 'ko nho', 'quen mat',
  'quen roi', 'ko nho noi', 'chua gap bao h', 'chua nghe bao h', 'gi vay troi',
  'cai gi vay', 'sao ma biet', 'ai ma biet', 'chiu thoi', 'thua', 'thua luon',

  // English gamer reactions & keyboard smashes
  'idk', 'no idea', 'rip', 'bruh', 'bro', 'huh', 'wut', 'what', 'welp', 'oof',
  'pass', 'skip', 'next', 'give up', 'surrender', 'ggwp', 'ez', 'hard', 'too hard',
  'asdfgh', '...', '.....', '?!', '??!', ':(', ':((', 'T_T', '._.', '-_-', 'x_x'
];
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

// ---------------------------------------------------------------------------
// Persona + flair (stable per bot, so bots feel like individuals)
// ---------------------------------------------------------------------------

/** Deterministic string -> [0, 1). */
function hash01(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  h ^= h >>> 15;
  h = Math.imul(h, 2246822507);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

function createPersona(botId: string): Persona {
  return {
    skill: (hash01(`${botId}|skill`) - 0.5) * 0.2,
    pace: 0.8 + hash01(`${botId}|pace`) * 0.55,
    guessRate: 0.25 + hash01(`${botId}|guess`) * 0.5,
  };
}

/**
 * Flair: what this bot is "good at".
 * - Several packs in the match: each bot has home pack(s) (about a third of them, at least one).
 * - Single pack: each bot is simply familiar with ~25% of the questions and blank on ~12%.
 */
function affinityFor(botId: string, question: Question, packs: readonly string[]): number {
  if (packs.length > 1) {
    const homes = Math.max(1, Math.round(packs.length / 3));
    const ranked = [...packs].sort((a, b) => hash01(`${botId}|pack|${b}`) - hash01(`${botId}|pack|${a}`));
    return ranked.slice(0, homes).includes(question.pack) ? 1 : -0.3;
  }
  const u = hash01(`${botId}|question|${question.id}`);
  if (u < 0.25) return 1;
  return u > 0.88 ? -0.6 : 0;
}

// ---------------------------------------------------------------------------
// Rarity tiers
// ---------------------------------------------------------------------------

/**
 * ASSUMPTION: evaluateEffectiveRarity() returns a value on the 1-6 rarity-tier scale
 * (1 = most common, 6 = rarest; fractions allowed). If it returns something else
 * (e.g. 0-100), only this function needs to change.
 */
const MIN_TIER = 1;
const MAX_TIER = 6;
const tierOf = (score: number) => clamp(Math.round(score), MIN_TIER, MAX_TIER);

function tierOfAnswer({ state, config }: TurnContext, answer: QuestionAnswer): number {
  return tierOf(evaluateEffectiveRarity(
    state.currentQuestion!, answer, state.claimedAnswers.length, state.requiredAnswers, config,
  ));
}

/** tier -> relative weight (does not need to sum to 1). */
type TierWeights = Record<number, number>;

/**
 * Tier 6 is deliberately absent from every table below: it is never part of the normal pool
 * (see the top-tier gate in planDraft) so a bot can't open a question with the rarest answer.
 *
 * The highest tier in a table is also its CEILING: answers rarer than that are never picked from
 * that table. If only rarer answers remain, the bot is simply stumped instead of "settling" for one.
 */
const TIER_WEIGHTS = {
  // Used by every bot that has no explicit picking style. Obvious answers; tier 4 is a rare slip.
  baseline: { 1: 0.45, 2: 0.32, 3: 0.18, 4: 0.05 },
  // Obvious answers only.
  common: { 1: 0.55, 2: 0.3, 3: 0.15 },
  // Mostly the "safe middle", sometimes a bit rarer.
  casual: { 1: 0.2, 2: 0.35, 3: 0.3, 4: 0.15 },
  // Tiers 2-5. Never the dull tier 1 unless nothing else exists.
  clever: { 2: 0.25, 3: 0.28, 4: 0.28, 5: 0.19 },
  // Anything below the top tier.
  wild: { 1: 0.2, 2: 0.28, 3: 0.28, 4: 0.24, 5: 0.11 },
} satisfies Record<string, TierWeights>;

/** Top-tier flexes need at least this many answers already claimed on the question. */
const TOP_TIER_MIN_CLAIMS = 3;

/** On a specialty (affinity > 0) rarer answers come out more often; on a weak spot, commoner ones. */
function skewWeights(weights: TierWeights, affinity: number): TierWeights {
  const out: TierWeights = {};
  for (const [tier, weight] of Object.entries(weights)) {
    out[Number(tier)] = weight * Math.max(0.1, 1 + 0.4 * affinity * (Number(tier) - 3.5));
  }
  return out;
}

function rollTier(weights: TierWeights, random: Random): number {
  const entries = Object.entries(weights).map(([tier, weight]) => [Number(tier), weight] as const);
  let roll = random() * entries.reduce((sum, [, weight]) => sum + weight, 0);
  for (const [tier, weight] of entries) {
    roll -= weight;
    if (roll <= 0) return tier;
  }
  return entries[entries.length - 1][0];
}

interface PickOptions {
  /**
   * Let a specialty (affinity > 0) push the bot toward rarer tiers. Off by default: only the
   * "clever" behavior wants that. Weak spots (affinity < 0) always push toward commoner tiers.
   */
  rareOnSpecialty?: boolean;
}

/**
 * Rolls a target tier from `weights` (skewed by the bot's affinity), then picks a random answer from that tier.
 * Answers rarer than the table's ceiling (its highest tier) are never considered. If the rolled tier has no
 * unclaimed answer, falls back to the closest tier among the remaining ones. If nothing is left under the
 * ceiling, returns undefined (the bot is stumped).
 */
function pickByTier(
  answers: QuestionAnswer[],
  ctx: DraftContext,
  weights: TierWeights,
  { rareOnSpecialty = false }: PickOptions = {},
): QuestionAnswer | undefined {
  const { random, affinity } = ctx;
  const ceiling = Math.max(...Object.keys(weights).map(Number));
  const scored = answers
    .map((answer) => ({ answer, tier: tierOfAnswer(ctx, answer) }))
    .filter((entry) => entry.tier <= ceiling);
  if (scored.length === 0) return undefined;

  const effectiveAffinity = rareOnSpecialty ? affinity : Math.min(affinity, 0);
  const target = rollTier(skewWeights(weights, effectiveAffinity), random);
  const gap = Math.min(...scored.map((entry) => Math.abs(entry.tier - target)));
  const pool = scored.filter((entry) => Math.abs(entry.tier - target) === gap);
  return pool[Math.floor(random() * pool.length)].answer;
}

/** Drops or swaps a character somewhere in the middle of the word. */
function addTypo(text: string, random: Random): string {
  const chars = Array.from(text);
  if (chars.length < 4) return text;
  const i = 1 + Math.floor(random() * (chars.length - 2));
  if (random() < 0.5) [chars[i], chars[i - 1]] = [chars[i - 1], chars[i]];
  else chars.splice(i, 1);
  return chars.join('');
}

const KEYBOARD_ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];

/** Gibberish that looks like fingers dragged across one keyboard row (e.g. "asdkkjhgf", "jjkfdd"). */
function keyboardSmash(random: Random): string {
  const row = KEYBOARD_ROWS[Math.floor(random() * KEYBOARD_ROWS.length)];
  let i = Math.floor(random() * row.length);
  const length = 4 + Math.floor(random() * 6);
  let out = '';
  for (let k = 0; k < length; k++) {
    out += row[i];
    // Step -2..+2 keys: sometimes repeats a key, sometimes skips one.
    i = clamp(i + Math.floor(random() * 5) - 2, 0, row.length - 1);
  }
  return out;
}

/** A classic human mistake: typing something somebody already said. */
function claimedGuess(state: MatchState, random: Random): string | undefined {
  const question = state.currentQuestion;
  if (!question || state.claimedAnswers.length === 0) return undefined;
  const claim = state.claimedAnswers[Math.floor(random() * state.claimedAnswers.length)];
  return question.answers.find((answer) => answer.id === claim.answerId)?.canonical;
}

// ---------------------------------------------------------------------------
// Behaviors
//
// Hooks run in the order the ids are passed to compileBotProfile(), so when two behaviors
// write the same Draft field (thinkMs, stepMs, choose), the LAST one wins. Avoid combining
// behaviors that set the same field (e.g. spammer + slow-typer + panicker all set timing).
// ---------------------------------------------------------------------------

const behaviors = {
  // Fast and impatient: mostly smashes the keyboard, and only occasionally lands a (common) valid answer.
  spammer: {
    draft: (draft, ctx) => {
      draft.thinkMs = 500 + ctx.random() * 500;
      draft.stepMs = 150;
      draft.smash = 0.55;
      draft.choose = (answers) => pickByTier(answers, ctx, TIER_WEIGHTS.common);
    },
  },
  // Starts typing during the passing phase to get a head start (risking the early-type penalty).
  prepper: {
    draft: (draft, { state, config, random }) => {
      draft.prep = state.phase === 'passing' && config.earlyTypePenaltyEnabled &&
        state.phaseDelayRemainingMs >= 450 && state.floorTimeRemaining > 2 &&
        state.players.filter((p) => p.alive && p.connected).length >= 3 && random() < 0.65;
    },
  },
  'slow-typer': {
    draft: (draft, { random }) => {
      draft.thinkMs = 1900 + random() * 1300;
      draft.stepMs = 360;
    },
  },
  // Thinks for ages, then types frantically at the last moment.
  panicker: {
    draft: (draft, { random }) => {
      draft.thinkMs = 2600 + random() * 1400;
      draft.stepMs = 130;
    },
  },
  // Picks tier 2-5. Tier 6 is a very rare flex: specialty only, never as the opener (see TOP_TIER_MIN_CLAIMS).
  // The only behavior whose specialty questions skew toward rarer answers.
  'smart-ass': {
    draft: (draft, ctx) => {
      draft.knowledge += 0.04;
      draft.topTierChance = 0.04;
      draft.choose = (answers) => pickByTier(answers, ctx, TIER_WEIGHTS.clever, { rareOnSpecialty: true });
    },
  },
  // Plays it safe: common-ish answers, but forgets answers a lot and types slowly.
  newbie: {
    draft: (draft, ctx) => {
      draft.knowledge -= 0.2;
      draft.stepMs = Math.max(draft.stepMs, 320);
      draft.choose = (answers) => pickByTier(answers, ctx, TIER_WEIGHTS.casual);
    },
  },
  // No strategy at all: any tier is fair game.
  gambler: {
    draft: (draft, ctx) => {
      draft.choose = (answers) => pickByTier(answers, ctx, TIER_WEIGHTS.wild);
    },
  },
  // Fat fingers: occasionally mistypes the answer.
  sloppy: {
    draft: (draft) => {
      draft.typo = 0.18;
    },
  },
  // Says something when stumped instead of staying silent.
  stumper: {
    draft: (draft, { random }) => {
      draft.fallback = STUMPED[Math.floor(random() * STUMPED.length)];
    },
  },
  // Sometimes just doesn't answer.
  skipper: {
    draft: (draft, { random }) => {
      draft.skip = random() < 0.12;
    },
  },
  'ink-user': {
    ability: ({ actor, active, state, config }) => {
      if (actor.power < config.abilityCosts.ink) return;
      const target = active.id !== actor.id && active.alive && active.connected && active.inkRemaining <= 0
        ? active
        : state.players.find((p) => p.id !== actor.id && p.alive && p.connected && p.inkRemaining <= 0);
      if (target) return { type: 'match:use_ink', targetId: target.id };
    },
  },
  'grab-user': {
    ability: ({ actor, active, state, config, grabBusy }) => {
      if (grabBusy || actor.id === active.id || actor.power < config.abilityCosts.grab) return;
      const target = state.players.find((p) => p.connected && isValidGrabTarget(actor.id, p));
      if (target) return { type: 'bot:grab', targetId: target.id };
    },
  },
} satisfies Record<string, Behavior>;

type BehaviorId = keyof typeof behaviors;
export interface BotProfile {
  drafts: NonNullable<Behavior['draft']>[];
  abilities: NonNullable<Behavior['ability']>[];
}

export function compileBotProfile(...ids: BehaviorId[]): BotProfile {
  const profile: BotProfile = { drafts: [], abilities: [] };
  for (const id of ids) {
    const behavior: Behavior = behaviors[id];
    if (behavior.draft) profile.drafts.push(behavior.draft);
    if (behavior.ability) profile.abilities.push(behavior.ability);
  }
  return profile;
}

export const BOT_PROFILES = [
  // Hothead: fast, mostly keyboard-smashes (sometimes lands a common answer), jumps the gun, inks people.
  compileBotProfile('spammer', 'prepper', 'ink-user', 'stumper'),
  // Nerd: slow but clever (tier 2-5, tier 6 only as a rare specialty flex), grabs. Stays silent rather than flaming.
  compileBotProfile('slow-typer', 'grab-user'),
  // Sweat: clever picks + head starts + uses every ability.
  compileBotProfile('prepper', 'ink-user', 'grab-user'),
  // Rookie: forgets a lot, slow, says "ko biet" when lost.
  compileBotProfile('newbie', 'slow-typer', 'stumper'),
  // Chaos goblin: random tiers, typos, spam, trolls with ink.
  compileBotProfile('gambler', 'spammer', 'sloppy', 'stumper', 'ink-user'),
  // Sneaky: preps, sometimes skips, harasses with ink.
  compileBotProfile('prepper', 'skipper', 'ink-user', 'stumper'),
  // Choker: overthinks, then fumbles the answer at the buzzer.
  compileBotProfile('panicker', 'sloppy', 'stumper'),
  // Speedrunner: impatient and early, mashes keys and occasionally gets lucky.
  compileBotProfile('spammer', 'prepper'),
  // Griefer: here for the abilities; answers are an afterthought.
  compileBotProfile('gambler', 'skipper', 'ink-user', 'grab-user'),
  // Specialist: clever picks, preps, and sometimes flexes a top-tier answer.
  compileBotProfile('prepper', 'smart-ass'),
  // Casual: baseline bot with no quirks.
  compileBotProfile(),
];

interface PlanInput extends TurnContext {
  botId: string;
  bot: BotMemory;
  /** Packs in play for this match (see BotMatchController.setPacks). */
  packs: readonly string[];
}

function planDraft(input: PlanInput, profile: BotProfile) {
  const { state, random, bot } = input;
  const question = state.currentQuestion;
  if (!question) return null;

  const { persona } = bot;
  const ctx: DraftContext = { ...input, affinity: affinityFor(input.botId, question, input.packs) };
  const { affinity } = ctx;

  const draft: Draft = {
    thinkMs: 950 + random() * 850, stepMs: 240, prep: false, skip: false, knowledge: 0, typo: 0, smash: 0, topTierChance: 0,
  };
  for (const hook of profile.drafts) hook(draft, ctx);
  if (draft.skip) return null;

  // Humanize timing: every bot has its own pace, every attempt has jitter, and knowing the
  // answer (specialty) comes out faster than a blank.
  const thinkMs = draft.thinkMs * persona.pace * (0.85 + random() * 0.3) *
    (affinity > 0 ? 0.8 : affinity < 0 ? 1.25 : 1);

  // Keyboard smash: gibberish, no real answer attempted (can still jump the gun if the bot preps).
  if (random() < draft.smash) {
    return { text: keyboardSmash(random), thinkMs, stepMs: draft.stepMs, prep: draft.prep, real: false };
  }

  // Don't behave like an answer key: bots get stumped more often as common guesses run out.
  // On top of that: each bot's own skill, flair (specialty vs weak spot) and momentum
  // (hot hand after a real attempt, "snaps out of it" after sitting idle).
  const baseChance = Math.max(0.58, 0.94 - state.claimedAnswers.length * 0.045);
  const flair = affinity > 0 ? 0.3 * affinity : 0.35 * affinity;
  const momentum = bot.streak > 0 ? 0.05 * Math.min(bot.streak, 4) : 0.12 * Math.min(-bot.streak, 3);
  const answerChance = clamp(baseChance + draft.knowledge + persona.skill + flair + momentum, 0.15, 0.98);

  let answer: QuestionAnswer | undefined;
  if (random() < answerChance) {
    const claimed = new Set(state.claimedAnswers.map((claim) => claim.answerId));
    const unclaimed = question.answers.filter((entry) => !claimed.has(entry.id));
    const top = unclaimed.filter((entry) => tierOfAnswer(ctx, entry) >= MAX_TIER);
    // Top tier is a deliberate flex: specialty only, never as an opener, and only for bots that opt in.
    // Everyone else never sees it, so a question whose remaining answers are all top tier just stumps them.
    const flex = top.length > 0 && affinity > 0 && state.claimedAnswers.length >= TOP_TIER_MIN_CLAIMS &&
      random() < draft.topTierChance;
    if (flex) {
      answer = top[Math.floor(random() * top.length)];
    } else {
      const available = unclaimed.filter((entry) => tierOfAnswer(ctx, entry) < MAX_TIER);
      if (available.length > 0) {
        // Bots without an explicit picking style use the baseline (common-leaning) table,
        // never a uniform pick over every tier.
        const choose = draft.choose ?? ((list: QuestionAnswer[]) => pickByTier(list, ctx, TIER_WEIGHTS.baseline));
        answer = choose(available);
      }
    }
  }

  // Stumped: a human throws in a wrong guess (often something already said) rather than going silent.
  const guess = !answer && random() < persona.guessRate ? claimedGuess(state, random) : undefined;
  let text = (answer?.canonical ?? guess ?? draft.fallback)?.trim();
  if (!text) return null;
  if (answer && random() < draft.typo) text = addTypo(text, random);
  return { text, thinkMs, stepMs: draft.stepMs, prep: draft.prep && Boolean(answer), real: Boolean(answer) };
}

type Emit = (id: string, action: BotAction) => void;

interface TypingPlan {
  text: string;
  chars: string[];
  stride: number;
  thinkMs: number;
  stepMs: number;
  prep: boolean;
  length: number;
  nextAt: number;
  startedTurn: boolean;
}

export class BotMatchController {
  private holder: string | undefined;
  private floor = 0;
  private phase: MatchState['phase'] = 'lobby';
  private typing: TypingPlan | null = null;
  private nextAbilityAt = 0;
  private readonly random: () => number;
  private readonly memory = new Map<string, BotMemory>();
  private readonly packs = new Set<string>();
  private packsFixed = false;

  constructor(random = Math.random) {
    this.random = random;
  }

  /**
   * Tell the bots which packs are in play (the match's selected pack ids). With 2+ packs every bot gets
   * home pack(s); with a single pack they get familiar questions instead. If never called, the
   * controller learns the packs from the questions it sees, so flair is only fully reliable after
   * the second pack shows up.
   */
  setPacks(packIds: readonly string[]): void {
    this.packs.clear();
    for (const id of packIds) this.packs.add(id);
    this.packsFixed = this.packs.size > 0;
  }

  reset(emit: Emit): void {
    this.clearTyping(emit);
    this.holder = undefined;
    this.phase = 'lobby';
    this.nextAbilityAt = 0;
    this.memory.clear();
  }

  private memoryFor(id: string): BotMemory {
    let bot = this.memory.get(id);
    if (!bot) {
      bot = { persona: createPersona(id), streak: 0 };
      this.memory.set(id, bot);
    }
    return bot;
  }

  private clearTyping(emit: Emit): void {
    if (this.typing?.length && this.holder) emit(this.holder, { type: 'match:typing', text: '' });
    this.typing = null;
  }

  step(
    state: MatchState,
    config: ResolvedConfig,
    now: number,
    getProfile: (id: string) => BotProfile | undefined,
    grabBusy: boolean,
    emit: Emit,
  ): void {
    if (!this.packsFixed && state.currentQuestion) this.packs.add(state.currentQuestion.pack);

    const active = state.players[state.activePlayerIndex];
    const playable = state.phase === 'turn' || state.phase === 'passing';
    const holder = playable && active?.alive ? active.id : undefined;
    const newOpportunity = this.holder !== holder || this.floor !== state.floor ||
      (state.phase === 'passing' && this.phase !== 'passing');
    const enteredTurn = state.phase === 'turn' && (newOpportunity || this.phase !== 'turn');
    this.phase = state.phase;

    if (newOpportunity) {
      this.clearTyping(emit);
      this.holder = holder;
      this.floor = state.floor;
      const profile = holder ? getProfile(holder) : undefined;
      if (holder && profile) {
        const bot = this.memoryFor(holder);
        const planned = planDraft(
          { state, config, random: this.random, botId: holder, bot, packs: [...this.packs] },
          profile,
        );
        // Momentum: real attempts build a streak, silence builds an idle streak, anything else resets it.
        bot.streak = !planned ? Math.min(bot.streak, 0) - 1 : planned.real ? Math.max(bot.streak, 0) + 1 : 0;
        if (planned) {
          const { real: _real, ...draft } = planned;
          const chars = Array.from(draft.text).slice(0, 64);
          this.typing = {
            ...draft, chars, stride: Math.ceil(chars.length / 6),
            length: 0, nextAt: now + 200, startedTurn: false
          };
        }
      }
    }

    if (enteredTurn && config.powerUpsEnabled && now >= this.nextAbilityAt) {
      for (const actor of state.players) {
        if (!actor.alive || !actor.connected) continue;
        const abilities = getProfile(actor.id)?.abilities;
        if (!abilities?.length || this.random() >= 0.45) continue;
        let action: AbilityAction | undefined;
        for (const ability of abilities) {
          action = ability({ state, config, active, actor, grabBusy, random: this.random });
          if (action) break;
        }
        if (action) {
          this.nextAbilityAt = now + 6000;
          emit(actor.id, action);
          break;
        }
      }
    }

    const typing = this.typing;
    if (!holder || !typing || (state.phase === 'passing' && !typing.prep)) return;
    const remainingMs = Math.min(state.turnTimeRemaining, state.floorTimeRemaining) * 1000;
    if (state.phase === 'turn' && !typing.startedTurn) {
      typing.startedTurn = true;
      const delay = typing.length > 0 ? 180 : Math.min(typing.thinkMs, remainingMs * 0.48);
      const frames = Math.ceil((typing.chars.length - typing.length) / typing.stride) + 1;
      typing.nextAt = now + delay;
      typing.stepMs = Math.max(100, Math.min(typing.stepMs, (remainingMs - delay - 180) / frames));
    }
    if (now < typing.nextAt && !(state.phase === 'turn' && remainingMs <= 220)) return;

    if (state.phase === 'turn' && (typing.length >= typing.chars.length || remainingMs <= 220)) {
      // The shared submission handler clears the typing bubble.
      this.typing = null;
      emit(holder, { type: 'match:submit_answer', answer: typing.text });
    } else if (typing.length < typing.chars.length) {
      if (state.phase === 'passing' && typing.length === 0) {
        if (!config.earlyTypePenaltyEnabled || state.players.filter((p) => p.alive && p.connected).length < 3) {
          typing.prep = false;
          return;
        }
        emit(holder, { type: 'match:early_type_penalty' });
      }
      typing.length = Math.min(typing.length + typing.stride, typing.chars.length);
      typing.nextAt = now + typing.stepMs;
      emit(holder, { type: 'match:typing', text: typing.chars.slice(0, typing.length).join('') });
    }
  }
}