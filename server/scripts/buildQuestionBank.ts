import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import protobuf from 'protobufjs';
import { validateQuestionBank } from './validateQuestionBank.ts';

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

export interface RawQuestionPackOption {
  id: string;
  label: string;
  description: string;
}

export interface RawQuestionBank {
  packs: RawQuestionPackOption[];
  questions: RawQuestionEntry[];
}

/** Files up to this size are additionally parsed with JSON.parse and compared with the stream parser. */
const CROSS_CHECK_MAX_BYTES = 64 * 1024 * 1024;
const MAX_ERRORS_SHOWN = 50;
const MAX_WARNINGS_SHOWN = 20;

/**
 * Incrementally extracts balanced JSON objects from top-level arrays ("packs" and "questions")
 * over a file read stream so large JSON banks do not require holding multiple giant parsed copies.
 *
 * Fail-closed: truncated files, duplicate or missing top-level arrays, and anything other than
 * objects inside those arrays throw instead of silently producing a smaller bank.
 */
async function streamParseQuestionBank(jsonPath: string): Promise<RawQuestionBank> {
  const packs: RawQuestionPackOption[] = [];
  const questions: RawQuestionEntry[] = [];
  const seenArrays = new Set<string>();

  const stream = fs.createReadStream(jsonPath, { encoding: 'utf8', highWaterMark: 64 * 1024 });

  let mode: 'root' | 'key' | 'after_key' | 'array' | 'skip_value' = 'root';
  let currentKey = '';
  let targetArray: 'packs' | 'questions' | null = null;
  let inString = false;
  let escaped = false;
  let keyBuf = '';
  let objDepth = 0;
  let objBuf = '';
  let rootDepth = 0;

  for await (const chunk of stream) {
    for (let i = 0; i < chunk.length; i++) {
      const ch = chunk[i];

      if (mode === 'array' && objDepth > 0) {
        objBuf += ch;
        if (inString) {
          if (escaped) {
            escaped = false;
          } else if (ch === '\\') {
            escaped = true;
          } else if (ch === '"') {
            inString = false;
          }
          continue;
        }
        if (ch === '"') {
          inString = true;
          continue;
        }
        if (ch === '{') {
          objDepth++;
        } else if (ch === '}') {
          objDepth--;
          if (objDepth === 0) {
            const parsed = JSON.parse(objBuf);
            if (targetArray === 'packs') {
              packs.push(parsed as RawQuestionPackOption);
            } else if (targetArray === 'questions') {
              questions.push(parsed as RawQuestionEntry);
            }
            objBuf = '';
          }
        }
        continue;
      }

      if (inString) {
        if (escaped) {
          if (mode === 'key') keyBuf += ch;
          escaped = false;
        } else if (ch === '\\') {
          if (mode === 'key') keyBuf += ch;
          escaped = true;
        } else if (ch === '"') {
          inString = false;
          if (mode === 'key') {
            currentKey = keyBuf;
            keyBuf = '';
            mode = 'after_key';
          }
        } else if (mode === 'key') {
          keyBuf += ch;
        }
        continue;
      }

      if (ch === '"') {
        if (mode === 'array') {
          throw new Error(`${jsonPath}: "${targetArray}" must contain only objects (found a string)`);
        }
        inString = true;
        if (mode === 'root' && rootDepth === 1) {
          mode = 'key';
          keyBuf = '';
        }
        continue;
      }

      if (mode === 'array') {
        if (ch === '{') {
          objDepth = 1;
          objBuf = '{';
        } else if (ch === ']') {
          targetArray = null;
          mode = 'root';
        } else if (ch !== ',' && ch !== ' ' && ch !== '\n' && ch !== '\r' && ch !== '\t') {
          throw new Error(`${jsonPath}: "${targetArray}" must contain only objects (found "${ch}")`);
        }
        continue;
      }

      if (mode === 'after_key') {
        if (ch === '[' && (currentKey === 'packs' || currentKey === 'questions')) {
          if (seenArrays.has(currentKey)) {
            throw new Error(`${jsonPath}: duplicate top-level "${currentKey}" array`);
          }
          seenArrays.add(currentKey);
          targetArray = currentKey;
          mode = 'array';
        } else if (ch === '{' || ch === '[') {
          mode = 'skip_value';
          objDepth = 1;
        } else if (ch === ',' || ch === '}') {
          if (ch === '}') rootDepth--;
          mode = 'root';
        }
        continue;
      }

      if (mode === 'skip_value') {
        if (ch === '{' || ch === '[') objDepth++;
        else if (ch === '}' || ch === ']') {
          objDepth--;
          if (objDepth <= 0) mode = 'root';
        }
        continue;
      }

      if (ch === '{') rootDepth++;
      else if (ch === '}') rootDepth--;
    }
  }

  if (inString || objDepth !== 0 || mode !== 'root' || rootDepth !== 0 || targetArray !== null) {
    throw new Error(`${jsonPath}: file ended unexpectedly (truncated or malformed JSON)`);
  }
  for (const key of ['packs', 'questions']) {
    if (!seenArrays.has(key)) throw new Error(`${jsonPath}: missing top-level "${key}" array`);
  }

  return { packs, questions };
}

/**
 * Differential check: the hand-written stream parser must agree exactly with JSON.parse.
 * Catches parser bugs and inputs crafted so that two parsers would read different content.
 */
function crossCheckWithJsonParse(jsonPath: string, streamed: RawQuestionBank): void {
  const size = fs.statSync(jsonPath).size;
  if (size > CROSS_CHECK_MAX_BYTES) {
    console.warn(
      `warning: ${jsonPath} is larger than ${CROSS_CHECK_MAX_BYTES / (1024 * 1024)} MiB; skipping the JSON.parse cross-check`,
    );
    return;
  }
  const full = JSON.parse(fs.readFileSync(jsonPath, 'utf8')) as Record<string, unknown>;
  if (!isDeepStrictEqual(full.packs, streamed.packs) || !isDeepStrictEqual(full.questions, streamed.questions)) {
    throw new Error(
      `${jsonPath}: the stream parser and JSON.parse disagree about the file contents. ` +
        'Look for duplicate keys, stray values, or malformed JSON.',
    );
  }
  const extra = Object.keys(full).filter((k) => k !== 'packs' && k !== 'questions');
  if (extra.length > 0) {
    console.warn(`warning: ignoring unexpected top-level keys in ${jsonPath}: ${extra.join(', ')}`);
  }
}

function assertValid(bank: RawQuestionBank): void {
  const { errors, warnings } = validateQuestionBank(bank);
  for (const w of warnings.slice(0, MAX_WARNINGS_SHOWN)) console.warn(`warning: ${w}`);
  if (warnings.length > MAX_WARNINGS_SHOWN) {
    console.warn(`warning: ... and ${warnings.length - MAX_WARNINGS_SHOWN} more warnings`);
  }
  if (errors.length > 0) {
    const shown = errors.slice(0, MAX_ERRORS_SHOWN).map((e) => `  - ${e}`);
    if (errors.length > MAX_ERRORS_SHOWN) {
      shown.push(`  ... and ${errors.length - MAX_ERRORS_SHOWN} more`);
    }
    throw new Error(`Question bank failed validation (${errors.length} problem(s)):\n${shown.join('\n')}`);
  }
}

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
  jsonPath = path.resolve(process.cwd(), 'server/data/questions.json'),
  pbPath = path.resolve(process.cwd(), 'server/data/questions.pb'),
  protoPath = path.resolve(process.cwd(), 'server/proto/question_bank.proto'),
): Promise<{ packsCount: number; questionsCount: number; answersCount: number; bytes: number }> {
  const bank = await streamParseQuestionBank(jsonPath);
  crossCheckWithJsonParse(jsonPath, bank);
  assertValid(bank);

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
  path.resolve(process.argv[1]).endsWith('buildQuestionBank.ts');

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
