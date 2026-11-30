import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { compileQuestionBankToProtobuf } from './buildQuestionBank.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const protoPath = path.resolve(here, '../proto/question_bank.proto');

const goodBank = {
  packs: [{ id: 'general', label: 'Kiến thức chung', description: 'Tổng hợp' }],
  questions: [
    {
      id: 'q1',
      prompt: 'Thủ đô của Việt Nam là gì? Có ký tự đặc biệt: { } [ ] " \\ và "}"',
      category: 'Địa lý',
      pack: 'general',
      hint: 'H',
      answers: [{ canonical: 'Hà Nội', aliases: ['Ha Noi'], rarity: 1 }],
    },
    {
      id: 'q2',
      prompt: 'Hai cộng hai?',
      category: 'Toán',
      pack: 'general',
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

async function build(jsonText: string) {
  const id = n++;
  const jsonPath = path.join(dir, `q${id}.json`);
  const pbPath = path.join(dir, `q${id}.pb`);
  fs.writeFileSync(jsonPath, jsonText);
  const result = await compileQuestionBankToProtobuf(jsonPath, pbPath, protoPath);
  return { result, pbPath };
}

describe('compileQuestionBankToProtobuf', () => {
  it('compiles a valid bank and writes the file atomically', async () => {
    const { result, pbPath } = await build(JSON.stringify(goodBank, null, 2));
    assert.equal(result.packsCount, 1);
    assert.equal(result.questionsCount, 2);
    assert.equal(result.answersCount, 2);
    assert.ok(fs.statSync(pbPath).size > 0);
    assert.equal(fs.existsSync(`${pbPath}.tmp`), false);
  });

  it('accepts extra whitespace and unrelated top-level keys (with a warning)', async () => {
    const text = JSON.stringify({ version: 3, meta: { a: [1, { b: '}' }] }, ...goodBank }, null, 4);
    const { result } = await build(text);
    assert.equal(result.questionsCount, 2);
  });

  it('rejects a truncated file instead of silently shipping fewer questions', async () => {
    const text = JSON.stringify(goodBank);
    await assert.rejects(build(text.slice(0, text.length - 30)), /ended unexpectedly|Unexpected|unterminated/i);
  });

  it('rejects a duplicate top-level "questions" array', async () => {
    const text = JSON.stringify(goodBank).replace(/}$/, `,"questions":[]}`);
    await assert.rejects(build(text), /duplicate top-level "questions"/);
  });

  it('rejects a missing top-level array', async () => {
    await assert.rejects(build(JSON.stringify({ packs: goodBank.packs })), /missing top-level "questions"/);
  });

  it('rejects stray values inside the arrays', async () => {
    const withString = `{"packs":${JSON.stringify(goodBank.packs)},"questions":["x"]}`;
    await assert.rejects(build(withString), /only objects/);
    const withNumber = `{"packs":${JSON.stringify(goodBank.packs)},"questions":[1]}`;
    await assert.rejects(build(withNumber), /only objects/);
  });

  it('rejects content that fails validation, listing the problems', async () => {
    const bad = structuredClone(goodBank);
    bad.questions[0].prompt = 'Xin\u200B chào';
    bad.questions[1].pack = 'missing';
    await assert.rejects(build(JSON.stringify(bad)), (err: Error) => {
      assert.match(err.message, /failed validation \(2 problem/);
      assert.match(err.message, /questions\[0\]/);
      assert.match(err.message, /unknown pack/);
      return true;
    });
  });

  it('rejects malformed JSON', async () => {
    await assert.rejects(build('{"packs": [ {,} ], "questions": []}'));
  });
});
