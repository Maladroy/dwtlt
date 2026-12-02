import fs from 'node:fs';
import path from 'node:path';
import protobuf from 'protobufjs';
import type { QuestionPackId } from '../src/config/gameConfig.ts';
import type { QuestionAnswer, QuestionEntry } from '../src/engine/gameTypes.ts';
import {
  compileQuestionBankToProtobuf,
  type RawQuestionBank,
} from './scripts/buildQuestionBank.ts';

export interface QuestionSourceProvider {
  getQuestions: (packs: QuestionPackId[]) => QuestionEntry[];
}

const DATA_DIR = path.resolve(process.cwd(), 'server/data');
const PB_PATH = path.join(DATA_DIR, 'questions.pb');
const JSON_PATH = path.join(DATA_DIR, 'questions.json');
const PROTO_PATH = path.resolve(process.cwd(), 'server/proto/question_bank.proto');

async function loadProtobufBank(): Promise<RawQuestionBank> {
  const pbExists = fs.existsSync(PB_PATH);
  const jsonExists = fs.existsSync(JSON_PATH);

  const shouldRebuild =
    !pbExists ||
    (jsonExists && fs.statSync(JSON_PATH).mtimeMs > fs.statSync(PB_PATH).mtimeMs);

  if (shouldRebuild) {
    if (!jsonExists) {
      throw new Error('Missing both server/data/questions.pb and server/data/questions.json');
    }
    await compileQuestionBankToProtobuf(JSON_PATH, PB_PATH, PROTO_PATH);
  }

  const root = await protobuf.load(PROTO_PATH);
  const QuestionBankType = root.lookupType('langson.QuestionBank');
  const pbBuffer = fs.readFileSync(PB_PATH);
  const decoded = QuestionBankType.decode(pbBuffer);
  return QuestionBankType.toObject(decoded, {
    defaults: true,
    arrays: true,
  }) as RawQuestionBank;
}

const bank = await loadProtobufBank();

export const SERVER_QUESTIONS: QuestionEntry[] = bank.questions.map((q) => ({
  id: q.id,
  prompt: q.prompt,
  category: q.category,
  pack: q.pack as QuestionPackId,
  hint: q.hint,
  answers: (q.answers ?? []).map(
    (a, idx): QuestionAnswer => ({
      id: a.id || `${q.id}_${idx}`,
      canonical: a.canonical.normalize('NFC'),
      aliases: (a.aliases ?? []).map((alias) => alias.normalize('NFC')),
      rarity: typeof a.rarity === 'number' ? a.rarity : 1,
    }),
  ),
}));

export const serverQuestionSource: QuestionSourceProvider = {
  getQuestions(packs: QuestionPackId[]): QuestionEntry[] {
    if (!packs || packs.length === 0) return SERVER_QUESTIONS;
    const set = new Set(packs);
    const filtered = SERVER_QUESTIONS.filter((q) => set.has(q.pack));
    return filtered.length > 0 ? filtered : SERVER_QUESTIONS;
  },
};

export function sanitizeQuestionForClient(question: QuestionEntry | null): QuestionEntry | null {
  if (!question) return null;
  return {
    id: question.id,
    prompt: question.prompt,
    category: question.category,
    pack: question.pack,
    hint: question.hint,
    answers: [],
    answerCount: question.answers.length,
  };
}
