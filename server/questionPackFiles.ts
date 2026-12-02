import fs from 'node:fs';
import path from 'node:path';
import type { QuestionPackOption } from '../src/config/gameConfig.ts';
import { LIMITS, validateQuestionBank } from './scripts/validateQuestionBank.ts';

export interface RawQuestionAnswer {
  id?: string;
  canonical: string;
  aliases?: string[];
  rarity: number;
}

export interface RawQuestionEntry {
  id: string;
  prompt: string;
  category: string;
  pack: string;
  hint: string;
  answers: RawQuestionAnswer[];
}

export interface RawQuestionBank {
  packs: QuestionPackOption[];
  questions: RawQuestionEntry[];
}

export const QUESTION_PACKS_DIR = path.resolve(process.cwd(), 'server/data/question-packs');
export const QUESTION_BANK_PB_PATH = path.resolve(process.cwd(), 'server/data/questions.pb');
export const QUESTION_BANK_PROTO_PATH = path.resolve(process.cwd(), 'server/proto/question_bank.proto');

const MAX_PACK_FILE_BYTES = 64 * 1024 * 1024;
const MAX_ERRORS_SHOWN = 50;
const MAX_WARNINGS_SHOWN = 20;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readPackFile(filePath: string) {
  if (fs.statSync(filePath).size > MAX_PACK_FILE_BYTES) {
    throw new Error(`${filePath}: exceeds the ${MAX_PACK_FILE_BYTES / (1024 * 1024)} MiB pack file limit`);
  }
  const text = fs.readFileSync(filePath, 'utf8');
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch (error) {
    throw new Error(`${filePath}: invalid JSON (${(error as Error).message})`, { cause: error });
  }

  if (!isRecord(file)) throw new Error(`${filePath}: must be an object with "pack" and "questions"`);

  // JSON.parse checks syntax but silently overwrites duplicate keys. Check the pack envelope
  // against the original text; the tokenizer skips braces and escaped quotes inside strings.
  let depth = 0;
  const seen = new Set<string>();
  const tokens = /"(?:[^"\\]|\\.)*"|[{}\[\]]/g;
  for (let match = tokens.exec(text); match; match = tokens.exec(text)) {
    const token = match[0];
    if (token === '{' || token === '[') depth++;
    else if (token === '}' || token === ']') depth--;
    else if (depth === 1) {
      // The only strings at this depth in a valid root object are keys or string values.
      let next = tokens.lastIndex;
      while (/\s/.test(text.charAt(next))) next++;
      if (text[next] !== ':') continue;
      const key = JSON.parse(token) as string;
      if (seen.has(key)) throw new Error(`${filePath}: duplicate top-level "${key}" field`);
      seen.add(key);
      if (key !== 'pack' && key !== 'questions') throw new Error(`${filePath}: unexpected field "${key}"`);
    }
  }
  const { pack, questions } = file;
  if (!isRecord(pack)) throw new Error(`${filePath}: "pack" must be an object`);
  if (!Array.isArray(questions) || questions.length === 0) {
    throw new Error(`${filePath}: "questions" must be a non-empty array`);
  }
  return { pack, questions };
}

/** Discovers packs in filename order and validates their combined IDs and content. */
export function readQuestionPackBank(packsDir = QUESTION_PACKS_DIR): RawQuestionBank {
  const files = fs.readdirSync(packsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => entry.name)
    .sort();
  if (files.length === 0) throw new Error(`${packsDir}: no question pack JSON files found`);
  if (files.length > LIMITS.maxPacks) throw new Error(`${packsDir}: has more than ${LIMITS.maxPacks} packs`);

  const packs: unknown[] = [];
  const questions: unknown[] = [];
  const packPaths: string[] = [];
  const questionPaths: string[] = [];

  for (const file of files) {
    const filePath = path.join(packsDir, file);
    const { pack, questions: entries } = readPackFile(filePath);
    if (questions.length + entries.length > LIMITS.maxQuestions) {
      throw new Error(`${filePath}: bank has more than ${LIMITS.maxQuestions} questions`);
    }
    packs.push(pack);
    packPaths.push(`${filePath}: pack`);
    entries.forEach((entry: unknown, i) => {
      const location = `${filePath}: questions[${i}]`;
      if (isRecord(entry) && Object.hasOwn(entry, 'pack')) {
        throw new Error(`${location}: omit "pack"; it is inherited from the file's pack.id`);
      }
      questions.push(isRecord(entry) ? { ...entry, pack: pack.id } : entry);
      questionPaths.push(location);
    });
  }

  const bank = { packs, questions };
  const { errors, warnings } = validateQuestionBank(bank, { packs: packPaths, questions: questionPaths });
  for (const warning of warnings.slice(0, MAX_WARNINGS_SHOWN)) console.warn(`warning: ${warning}`);
  if (warnings.length > MAX_WARNINGS_SHOWN) {
    console.warn(`warning: ... and ${warnings.length - MAX_WARNINGS_SHOWN} more warnings`);
  }
  if (errors.length > 0) {
    const shown = errors.slice(0, MAX_ERRORS_SHOWN).map((error) => `  - ${error}`);
    if (errors.length > MAX_ERRORS_SHOWN) shown.push(`  ... and ${errors.length - MAX_ERRORS_SHOWN} more`);
    throw new Error(`Question bank failed validation (${errors.length} problem(s)):\n${shown.join('\n')}`);
  }
  return bank as RawQuestionBank;
}