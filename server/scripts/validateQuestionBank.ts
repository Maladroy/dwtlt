/**
 * Strict, fail-closed validation of the assembled question pack bank.
 *
 * The bank is served by the game server and compiled into questions.pb for
 * deployment. This runs on source loads and in the build so bad entries fail
 * before they can reach players.
 *
 * Assembled schema (also used by the Protobuf build):
 *   { packs:     [{ id, label, description }],
 *     questions: [{ id, prompt, category, pack, hint,
 *                   answers: [{ id?, canonical, aliases?, rarity }] }] }
 *
 * The limits below are first guesses. If your real data is legitimately larger,
 * raise the relevant limit here, in a reviewed commit, rather than deleting the check.
 */
import { UNICODE_SPACES, UNSAFE_CHARS } from '../lib/textSafety.ts';

export interface ValidationResult {
  errors: string[];
  warnings: string[];
}

export const LIMITS = {
  maxPacks: 100,
  maxQuestions: 200_000,
  maxAnswersPerQuestion: 500,
  maxAliasesPerAnswer: 50,
  maxIdLength: 64,
  maxLabelLength: 80,
  maxDescriptionLength: 400,
  maxCategoryLength: 60,
  maxPromptLength: 500,
  maxHintLength: 300,
  maxAnswerLength: 120,
  rarityMin: 0,
  rarityMax: 1000,
} as const;

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/;
/** Ids can end up as object keys in server code; never allow names that collide with Object.prototype. */
const FORBIDDEN_IDS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'hasOwnProperty',
  'toString',
  'valueOf',
]);
/** Looks like an HTML tag/comment. Plain "<" or ">" in prose is fine. */
const HTML_LIKE_RE = /<\s*\/?\s*[a-zA-Z!?]/;
const URL_LIKE_RE = /\b(?:https?|ftp|javascript|data):/i;

const PACK_KEYS = new Set(['id', 'label', 'description']);
const QUESTION_KEYS = new Set(['id', 'prompt', 'category', 'pack', 'hint', 'answers']);
const ANSWER_KEYS = new Set(['id', 'canonical', 'aliases', 'rarity']);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Case-, accent- and punctuation-insensitive key used to spot ambiguous answers. */
function matchKey(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/đ/g, 'd')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

class Report {
  errors: string[] = [];
  warnings: string[] = [];
  error(path: string, message: string): void {
    this.errors.push(`${path}: ${message}`);
  }
  warn(path: string, message: string): void {
    this.warnings.push(`${path}: ${message}`);
  }
}

interface StringOptions {
  max: number;
  allowEmpty?: boolean;
}

/** Validates one text field. Returns the string if it is usable for further checks. */
function checkText(r: Report, path: string, value: unknown, opts: StringOptions): string | undefined {
  if (typeof value !== 'string') {
    r.error(path, `must be a string (got ${value === null ? 'null' : typeof value})`);
    return undefined;
  }
  if (value.length === 0) {
    if (!opts.allowEmpty) r.error(path, 'must not be empty');
    return value;
  }
  if (Array.from(value).length > opts.max) {
    r.error(path, `is longer than ${opts.max} characters`);
  }
  if (UNSAFE_CHARS.test(value)) {
    r.error(path, 'contains control, invisible or text-direction characters');
  }
  if (UNICODE_SPACES.test(value)) {
    r.error(path, 'contains a non-standard space character (use a normal space)');
  }
  if (value !== value.trim()) {
    r.error(path, 'has leading or trailing whitespace');
  }
  if (value !== value.normalize('NFC')) {
    r.error(path, 'is not NFC-normalised (mixed composed/decomposed accents break answer matching)');
  }
  if (HTML_LIKE_RE.test(value)) {
    r.error(path, 'looks like HTML/markup; content must be plain text');
  }
  if (URL_LIKE_RE.test(value)) {
    r.warn(path, 'contains a URL-like scheme; check this is intended');
  }
  return value;
}

function checkId(r: Report, path: string, value: unknown): string | undefined {
  if (typeof value !== 'string') {
    r.error(path, `must be a string (got ${value === null ? 'null' : typeof value})`);
    return undefined;
  }
  if (value.length === 0 || value.length > LIMITS.maxIdLength || !ID_RE.test(value)) {
    r.error(
      path,
      `invalid id "${value.slice(0, 40)}" (use 1-${LIMITS.maxIdLength} chars: letters, digits, _ . : -; must start with a letter or digit)`,
    );
    return undefined;
  }
  if (FORBIDDEN_IDS.has(value)) {
    r.error(path, `id "${value}" is reserved`);
    return undefined;
  }
  return value;
}

function checkKeys(r: Report, path: string, obj: Record<string, unknown>, allowed: Set<string>): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      r.error(path, `unexpected field "${key.slice(0, 40)}" (allowed: ${[...allowed].join(', ')})`);
    }
  }
}

function checkAnswers(r: Report, qPath: string, qId: string | undefined, answers: unknown): void {
  const path = `${qPath}.answers`;
  if (!Array.isArray(answers)) {
    r.error(path, 'must be an array');
    return;
  }
  if (answers.length < 1) r.error(path, 'must contain at least one answer');
  if (answers.length > LIMITS.maxAnswersPerQuestion) {
    r.error(path, `has more than ${LIMITS.maxAnswersPerQuestion} answers`);
    return;
  }

  const finalIds = new Set<string>();
  const keyOwner = new Map<string, number>();
  let ambiguousReported = 0;

  answers.forEach((a, idx) => {
    const aPath = `${path}[${idx}]`;
    if (!isPlainObject(a)) {
      r.error(aPath, 'must be an object');
      return;
    }
    checkKeys(r, aPath, a, ANSWER_KEYS);

    // Same id the build assigns when none is given.
    const explicitId = a.id === undefined ? undefined : checkId(r, `${aPath}.id`, a.id);
    const finalId = explicitId ?? `${qId ?? 'q'}_${idx}`;
    if (finalIds.has(finalId)) r.error(aPath, `duplicate answer id "${finalId}" in this question`);
    finalIds.add(finalId);

    const canonical = checkText(r, `${aPath}.canonical`, a.canonical, {
      max: LIMITS.maxAnswerLength,
    });

    const aliases: string[] = [];
    if (a.aliases !== undefined) {
      if (!Array.isArray(a.aliases)) {
        r.error(`${aPath}.aliases`, 'must be an array of strings');
      } else if (a.aliases.length > LIMITS.maxAliasesPerAnswer) {
        r.error(`${aPath}.aliases`, `has more than ${LIMITS.maxAliasesPerAnswer} aliases`);
      } else {
        a.aliases.forEach((alias, j) => {
          const s = checkText(r, `${aPath}.aliases[${j}]`, alias, { max: LIMITS.maxAnswerLength });
          if (s) aliases.push(s);
        });
      }
    }

    if (typeof a.rarity !== 'number' || !Number.isFinite(a.rarity)) {
      r.error(`${aPath}.rarity`, 'must be a finite number');
    } else if (a.rarity < LIMITS.rarityMin || a.rarity > LIMITS.rarityMax) {
      r.error(`${aPath}.rarity`, `must be between ${LIMITS.rarityMin} and ${LIMITS.rarityMax}`);
    }

    // Two DIFFERENT answers that normalise to the same text make matching ambiguous.
    const mine = new Set<string>();
    for (const text of [canonical, ...aliases]) {
      if (!text) continue;
      const key = matchKey(text);
      if (!key || mine.has(key)) continue;
      mine.add(key);
      const owner = keyOwner.get(key);
      if (owner !== undefined && owner !== idx) {
        if (ambiguousReported++ < 3) {
          r.warn(aPath, `"${text.slice(0, 40)}" also matches answer #${owner} (ambiguous guess)`);
        }
      } else {
        keyOwner.set(key, idx);
      }
    }
  });
}

interface BankLocations {
  packs: readonly string[];
  questions: readonly string[];
}

/** Validates the assembled `{ packs, questions }` object. Never throws for parsed JSON. */
export function validateQuestionBank(bank: unknown, locations?: BankLocations): ValidationResult {
  const r = new Report();

  if (!isPlainObject(bank)) {
    r.error('bank', 'must be an object with "packs" and "questions"');
    return r;
  }
  const { packs, questions } = bank;

  const packIds = new Set<string>();
  if (!Array.isArray(packs)) {
    r.error('packs', 'must be an array');
  } else {
    if (packs.length < 1) r.error('packs', 'must contain at least one pack');
    if (packs.length > LIMITS.maxPacks) r.error('packs', `has more than ${LIMITS.maxPacks} packs`);
    packs.forEach((p, i) => {
      const path = locations?.packs[i] ?? `packs[${i}]`;
      if (!isPlainObject(p)) {
        r.error(path, 'must be an object');
        return;
      }
      checkKeys(r, path, p, PACK_KEYS);
      const id = checkId(r, `${path}.id`, p.id);
      if (id) {
        if (packIds.has(id)) r.error(`${path}.id`, `duplicate pack id "${id}"`);
        packIds.add(id);
      }
      checkText(r, `${path}.label`, p.label, { max: LIMITS.maxLabelLength });
      checkText(r, `${path}.description`, p.description, {
        max: LIMITS.maxDescriptionLength,
        allowEmpty: true,
      });
    });
  }

  if (!Array.isArray(questions)) {
    r.error('questions', 'must be an array');
    return r;
  }
  if (questions.length < 1) r.error('questions', 'must contain at least one question');
  if (questions.length > LIMITS.maxQuestions) {
    r.error('questions', `has more than ${LIMITS.maxQuestions} questions`);
    return r;
  }

  const questionIds = new Set<string>();
  const perPack = new Map<string, number>();
  questions.forEach((q, i) => {
    const path = locations?.questions[i] ?? `questions[${i}]`;
    if (!isPlainObject(q)) {
      r.error(path, 'must be an object');
      return;
    }
    checkKeys(r, path, q, QUESTION_KEYS);

    const id = checkId(r, `${path}.id`, q.id);
    if (id) {
      if (questionIds.has(id)) r.error(`${path}.id`, `duplicate question id "${id}"`);
      questionIds.add(id);
    }
    const where = id ? `${path}(${id})` : path;

    checkText(r, `${where}.prompt`, q.prompt, { max: LIMITS.maxPromptLength });
    checkText(r, `${where}.category`, q.category, { max: LIMITS.maxCategoryLength });
    checkText(r, `${where}.hint`, q.hint, { max: LIMITS.maxHintLength, allowEmpty: true });

    if (typeof q.pack !== 'string' || !packIds.has(q.pack)) {
      r.error(`${where}.pack`, `refers to unknown pack ${JSON.stringify(q.pack)}`);
    } else {
      perPack.set(q.pack, (perPack.get(q.pack) ?? 0) + 1);
    }

    checkAnswers(r, where, id, q.answers);
  });

  for (const packId of packIds) {
    if (!perPack.has(packId)) r.warn(`pack "${packId}"`, 'has no questions');
  }

  return r;
}
