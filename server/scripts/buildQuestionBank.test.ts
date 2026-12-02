import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { QuestionPackOption } from '../../src/config/gameConfig.ts';
import { loadQuestionBank } from '../questionBank.ts';
import type { RawQuestionEntry } from '../questionPackFiles.ts';
import { compileQuestionBankToProtobuf } from './buildQuestionBank.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const protoPath = path.resolve(here, '../proto/question_bank.proto');

const goodPack: { pack: QuestionPackOption; questions: Omit<RawQuestionEntry, 'pack'>[] } = {
  pack: { id: 'general', label: 'Kiến thức chung', description: 'Tổng hợp' },
  questions: [
    {
      id: 'q1',
      prompt: 'Thủ đô của Việt Nam là gì? Có ký tự đặc biệt: { } [ ] " \\ và "}"',
      category: 'Địa lý',
      hint: 'H',
      answers: [{ canonical: 'Hà Nội', aliases: ['Ha Noi'], rarity: 1 }],
    },
    {
      id: 'q2',
      prompt: 'Hai cộng hai?',
      category: 'Toán',
      hint: '',
      answers: [{ id: 'four', canonical: '4', rarity: 2 }],
    },
  ],
};

let dir: string;
let n = 0;

before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qbank-'));
});
after(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function setup(files: Record<string, string> = { '01-general.json': JSON.stringify(goodPack) }) {
  const base = path.join(dir, `bank-${n++}`);
  const packsDir = path.join(base, 'packs');
  const pbPath = path.join(base, 'questions.pb');
  fs.mkdirSync(packsDir, { recursive: true });
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(packsDir, name), text);
  return { packsDir, pbPath };
}

async function build(jsonText: string) {
  const { packsDir, pbPath } = setup({ '01-general.json': jsonText });
  return await compileQuestionBankToProtobuf(packsDir, pbPath, protoPath);
}

describe('compileQuestionBankToProtobuf', () => {
  it('compiles a valid bank and writes the file atomically', async () => {
    const { packsDir, pbPath } = setup();
    const result = await compileQuestionBankToProtobuf(packsDir, pbPath, protoPath);
    assert.equal(result.packsCount, 1);
    assert.equal(result.questionsCount, 2);
    assert.equal(result.answersCount, 2);
    assert.ok(fs.statSync(pbPath).size > 0);
    assert.equal(fs.existsSync(`${pbPath}.tmp`), false);

    // A deployment without source files can load the same bank using just Protobuf.
    const decoded = await loadQuestionBank(path.join(dir, 'no-source'), pbPath, protoPath);
    assert.deepEqual(decoded.packs, [goodPack.pack]);
    assert.deepEqual(decoded.questions, goodPack.questions.map((q) => ({
      ...q,
      pack: goodPack.pack.id,
      answers: q.answers.map((a, i) => ({ ...a, id: a.id ?? `${q.id}_${i}`, aliases: a.aliases ?? [] })),
    })));
  });

  it('accepts extra whitespace', async () => {
    const result = await build(`\n  ${JSON.stringify(goodPack, null, 4)}\t\n`);
    assert.equal(result.questionsCount, 2);
  });

  it('rejects a truncated file instead of silently shipping fewer questions', async () => {
    const text = JSON.stringify(goodPack);
    await assert.rejects(build(text.slice(0, text.length - 30)), /01-general\.json: invalid JSON/);
  });

  it('rejects duplicate top-level fields, including equivalent escaped keys', async () => {
    const text = JSON.stringify(goodPack).replace(/}$/, ',"que\\u0073tions":[]}');
    await assert.rejects(build(text), /duplicate top-level "questions"/);
  });

  it('rejects missing and unexpected fields, and packs with no questions', async () => {
    await assert.rejects(build(JSON.stringify({ pack: goodPack.pack })), /"questions" must be a non-empty array/);
    await assert.rejects(build(JSON.stringify({ questions: goodPack.questions })), /"pack" must be an object/);
    await assert.rejects(build(JSON.stringify({ ...goodPack, questions: [] })), /"questions" must be a non-empty array/);
    await assert.rejects(build(JSON.stringify({ ...goodPack, meta: {} })), /unexpected field "meta"/);
  });

  it('rejects non-object questions and explicit per-question pack IDs', async () => {
    await assert.rejects(build(JSON.stringify({ ...goodPack, questions: ['x'] })), /questions\[0\]: must be an object/);
    await assert.rejects(build(JSON.stringify({ ...goodPack, questions: [{ ...goodPack.questions[0], pack: 'other' }] })), /omit "pack"/);
  });

  it('rejects content that fails validation, listing the problems', async () => {
    const bad = structuredClone(goodPack);
    bad.questions[0].prompt = 'Xin\u200B chào';
    bad.questions[1].answers[0].rarity = -1;
    await assert.rejects(build(JSON.stringify(bad)), (err: Error) => {
      assert.match(err.message, /failed validation \(2 problem/);
      assert.match(err.message, /01-general\.json: questions\[0\]\(q1\)\.prompt/);
      assert.match(err.message, /01-general\.json: questions\[1\]\(q2\)\.answers\[0\]\.rarity/);
      return true;
    });
  });

  it('rejects duplicate IDs across files without replacing an existing artifact', async () => {
    const { packsDir, pbPath } = setup();
    await compileQuestionBankToProtobuf(packsDir, pbPath, protoPath);
    const before = fs.readFileSync(pbPath);
    fs.writeFileSync(path.join(packsDir, '02-duplicate.json'), JSON.stringify(goodPack));
    await assert.rejects(compileQuestionBankToProtobuf(packsDir, pbPath, protoPath), (err: Error) => {
      assert.match(err.message, /02-duplicate\.json: pack\.id: duplicate pack id/);
      assert.match(err.message, /02-duplicate\.json: questions\[0\]\.id: duplicate question id/);
      return true;
    });
    assert.deepEqual(fs.readFileSync(pbPath), before);
  });

  it('discovers new files in order and honors removals instead of using a stale artifact', async () => {
    const { packsDir, pbPath } = setup();
    await compileQuestionBankToProtobuf(packsDir, pbPath, protoPath);
    const first = path.join(packsDir, '00-extra.json');
    fs.writeFileSync(first, JSON.stringify({
      pack: { ...goodPack.pack, id: 'extra' },
      questions: [{ ...goodPack.questions[0], id: 'new-question' }],
    }));
    fs.writeFileSync(path.join(packsDir, 'README.md'), 'not a question pack');
    const bank = await loadQuestionBank(packsDir, pbPath, protoPath);
    assert.deepEqual(bank.packs.map((p) => p.id), ['extra', 'general']);
    assert.deepEqual(bank.questions.map((q) => q.pack), ['extra', 'general', 'general']);

    fs.unlinkSync(path.join(packsDir, '01-general.json'));
    assert.deepEqual((await loadQuestionBank(packsDir, pbPath, protoPath)).packs.map((p) => p.id), ['extra']);
    fs.unlinkSync(first);
    await assert.rejects(loadQuestionBank(packsDir, pbPath, protoPath), /no question pack JSON files found/);
  });
});
