import fs from 'node:fs';
import protobuf from 'protobufjs';
import type { QuestionPackId, QuestionPackOption } from '../src/config/gameConfig.ts';
import type { QuestionAnswer, QuestionEntry } from '../src/engine/gameTypes.ts';
import {
  QUESTION_BANK_PB_PATH,
  QUESTION_BANK_PROTO_PATH,
  QUESTION_PACKS_DIR,
  readQuestionPackBank,
  type RawQuestionBank,
} from './questionPackFiles.ts';

export interface QuestionSourceProvider {
  getQuestions: (packs: QuestionPackId[]) => QuestionEntry[];
}

export async function loadQuestionBank(
  packsDir = QUESTION_PACKS_DIR,
  pbPath = QUESTION_BANK_PB_PATH,
  protoPath = QUESTION_BANK_PROTO_PATH,
): Promise<RawQuestionBank> {
  // A source checkout always sees additions, edits and deletions on restart. Only a
  // compiled-only deployment (no source directory) uses the build artifact.
  if (fs.statSync(packsDir, { throwIfNoEntry: false })) return readQuestionPackBank(packsDir);
  if (!fs.existsSync(pbPath)) {
    throw new Error(`Missing both question pack directory ${packsDir} and compiled bank ${pbPath}`);
  }

  const root = await protobuf.load(protoPath);
  const QuestionBankType = root.lookupType('langson.QuestionBank');
  const pbBuffer = fs.readFileSync(pbPath);
  const decoded = QuestionBankType.decode(pbBuffer);
  return QuestionBankType.toObject(decoded, {
    defaults: true,
    arrays: true,
  }) as RawQuestionBank;
}

const bank = await loadQuestionBank();

export const SERVER_QUESTION_PACKS: readonly Readonly<QuestionPackOption>[] = bank.packs;
export const SERVER_QUESTION_PACK_IDS: readonly QuestionPackId[] = SERVER_QUESTION_PACKS.map((pack) => pack.id);

export const SERVER_QUESTIONS: QuestionEntry[] = bank.questions.map((q) => ({
  id: q.id,
  prompt: q.prompt,
  category: q.category,
  pack: q.pack,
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
