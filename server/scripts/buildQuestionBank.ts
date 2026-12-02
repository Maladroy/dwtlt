import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import protobuf from 'protobufjs';
import {
  QUESTION_BANK_PB_PATH,
  QUESTION_BANK_PROTO_PATH,
  QUESTION_PACKS_DIR,
  readQuestionPackBank,
} from '../questionPackFiles.ts';

/** Returns a description of the first difference, or null when `actual` contains everything in `expected`. */
function firstMismatch(expected: unknown, actual: unknown, at: string): string | null {
  if (typeof expected === 'number' && typeof actual === 'number') {
    const tolerance = 1e-6 * Math.max(1, Math.abs(expected)); // tolerates float32 fields
    return Math.abs(expected - actual) <= tolerance ? null : `${at}: ${expected} != ${actual}`;
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length) return `${at}: array length differs`;
    for (let i = 0; i < expected.length; i++) {
      const m = firstMismatch(expected[i], actual[i], `${at}[${i}]`);
      if (m) return m;
    }
    return null;
  }
  if (expected !== null && typeof expected === 'object') {
    if (actual === null || typeof actual !== 'object') return `${at}: expected an object`;
    for (const key of Object.keys(expected)) {
      const m = firstMismatch(
        (expected as Record<string, unknown>)[key],
        (actual as Record<string, unknown>)[key],
        `${at}.${key}`,
      );
      if (m) return m;
    }
    return null;
  }
  return expected === actual ? null : `${at}: value differs`;
}

export async function compileQuestionBankToProtobuf(
  packsDir = QUESTION_PACKS_DIR,
  pbPath = QUESTION_BANK_PB_PATH,
  protoPath = QUESTION_BANK_PROTO_PATH,
): Promise<{ packsCount: number; questionsCount: number; answersCount: number; bytes: number }> {
  const bank = readQuestionPackBank(packsDir);

  const root = await protobuf.load(protoPath);
  const QuestionBankType = root.lookupType('langson.QuestionBank');

  let answersCount = 0;
  const normalizedPayload = {
    packs: bank.packs.map((p) => ({
      id: p.id,
      label: p.label,
      description: p.description,
    })),
    questions: bank.questions.map((q) => ({
      id: q.id,
      prompt: q.prompt,
      category: q.category,
      pack: q.pack,
      hint: q.hint,
      answers: q.answers.map((a, idx) => {
        answersCount++;
        return {
          id: a.id ?? `${q.id}_${idx}`,
          canonical: a.canonical,
          aliases: a.aliases ?? [],
          rarity: typeof a.rarity === 'number' ? a.rarity : 1,
        };
      }),
    })),
  };

  const err = QuestionBankType.verify(normalizedPayload);
  if (err) {
    throw new Error(`Protobuf verification failed: ${err}`);
  }

  const encoded = QuestionBankType.encode(QuestionBankType.create(normalizedPayload)).finish();

  // Round-trip: decode what we are about to ship and make sure it matches the validated input.
  // Catches fields missing from the .proto (silently dropped on encode) and encoder surprises.
  const decoded = QuestionBankType.toObject(QuestionBankType.decode(encoded), {
    longs: Number,
    defaults: true,
    arrays: true,
  });
  const mismatch = firstMismatch(normalizedPayload, decoded, 'bank');
  if (mismatch) {
    throw new Error(`Protobuf round-trip check failed (${mismatch}). Does question_bank.proto match the JSON fields?`);
  }

  // Write atomically so a crash can never leave a half-written bank behind.
  const tmpPath = `${pbPath}.tmp`;
  fs.writeFileSync(tmpPath, encoded);
  fs.renameSync(tmpPath, pbPath);

  return {
    packsCount: normalizedPayload.packs.length,
    questionsCount: normalizedPayload.questions.length,
    answersCount,
    bytes: encoded.byteLength,
  };
}

const isCliRun =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isCliRun) {
  compileQuestionBankToProtobuf()
    .then((res) => {
      console.log(
        `Compiled questions.pb: ${res.packsCount} packs, ${res.questionsCount} questions, ${res.answersCount} answers (${res.bytes} bytes)`,
      );
    })
    .catch((err) => {
      console.error('Failed to compile question bank:', err instanceof Error ? err.message : err);
      process.exit(1);
    });
}
