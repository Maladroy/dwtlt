import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { LIMITS, validateQuestionBank } from './validateQuestionBank.ts';

type Answer = { id?: string; canonical: string; aliases?: string[]; rarity: number };

function goodBank() {
  return {
    packs: [{ id: 'general', label: 'Kiến thức chung', description: 'Câu hỏi tổng hợp' }],
    questions: [
      {
        id: 'q1',
        prompt: 'Thủ đô của Việt Nam là gì?',
        category: 'Địa lý',
        pack: 'general',
        hint: 'Bắt đầu bằng chữ H',
        answers: [
          { canonical: 'Hà Nội', aliases: ['Ha Noi', 'Hanoi'], rarity: 1 },
          { id: 'hcm', canonical: 'Sài Gòn', rarity: 5.5 },
        ] as Answer[],
      },
    ],
  };
}

function errorsFor(mutate: (bank: ReturnType<typeof goodBank>) => void): string[] {
  const bank = goodBank();
  mutate(bank);
  return validateQuestionBank(bank).errors;
}

function assertRejected(mutate: (bank: ReturnType<typeof goodBank>) => void, pattern: RegExp): void {
  const errors = errorsFor(mutate);
  assert.ok(
    errors.some((e) => pattern.test(e)),
    `expected an error matching ${pattern}, got: ${JSON.stringify(errors)}`,
  );
}

describe('validateQuestionBank', () => {
  it('accepts a valid Vietnamese bank', () => {
    const result = validateQuestionBank(goodBank());
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.warnings, []);
  });

  it('rejects non-objects and missing arrays', () => {
    assert.ok(validateQuestionBank(null).errors.length > 0);
    assert.ok(validateQuestionBank([]).errors.length > 0);
    assert.ok(validateQuestionBank({ packs: [] }).errors.length > 0);
  });

  it('rejects duplicate ids', () => {
    assertRejected((b) => b.questions.push({ ...b.questions[0] }), /duplicate question id/);
    assertRejected((b) => b.packs.push({ ...b.packs[0] }), /duplicate pack id/);
    assertRejected((b) => (b.questions[0].answers[1].id = b.questions[0].id + '_0'), /duplicate answer id/);
  });

  it('rejects questions that point at an unknown pack', () => {
    assertRejected((b) => (b.questions[0].pack = 'nope'), /unknown pack/);
  });

  it('rejects prototype-colliding and malformed ids', () => {
    assertRejected((b) => (b.questions[0].id = '__proto__'), /invalid id/);
    assertRejected((b) => (b.questions[0].id = 'constructor'), /reserved/);
    assertRejected((b) => (b.questions[0].answers[0].id = 'toString'), /reserved/);
    assertRejected((b) => (b.packs[0].id = 'constructor'), /reserved/);
    assertRejected((b) => (b.questions[0].id = 'has space'), /invalid id/);
    assertRejected((b) => (b.questions[0].id = '../etc'), /invalid id/);
  });

  it('rejects unexpected fields (typos or smuggled data)', () => {
    assertRejected((b) => Object.assign(b.questions[0], { isAdmin: true }), /unexpected field/);
    assertRejected((b) => Object.assign(b.questions[0].answers[0], { correct: true }), /unexpected field/);
    assertRejected((b) => Object.assign(b.packs[0], { secret: 'x' }), /unexpected field/);
  });

  it('rejects hidden, invisible and direction-changing characters', () => {
    assertRejected((b) => (b.questions[0].prompt = 'Hà\u200BNội'), /invisible/); // zero-width space
    assertRejected((b) => (b.questions[0].answers[0].canonical = 'Hà Nội\u202E'), /invisible/); // bidi override
    assertRejected((b) => (b.questions[0].hint = 'a\u{E0041}b'), /invisible/); // tag character
    assertRejected((b) => (b.questions[0].prompt = 'a\u0000b'), /invisible/); // NUL
    assertRejected((b) => (b.questions[0].prompt = 'line1\nline2'), /invisible/); // newline
  });

  it('rejects look-alike spaces and stray whitespace', () => {
    assertRejected((b) => (b.questions[0].answers[0].canonical = 'Hà\u00A0Nội'), /non-standard space/);
    assertRejected((b) => (b.questions[0].prompt = ' leading'), /leading or trailing/);
    assertRejected((b) => (b.questions[0].prompt = 'trailing '), /leading or trailing/);
  });

  it('rejects text that is not NFC-normalised', () => {
    const decomposed = 'Hà Nội'.normalize('NFD');
    assert.notEqual(decomposed, 'Hà Nội');
    assertRejected((b) => (b.questions[0].answers[0].canonical = decomposed), /NFC/);
  });

  it('rejects markup but allows plain angle brackets', () => {
    assertRejected((b) => (b.questions[0].prompt = 'Hello <img src=x onerror=alert(1)>'), /HTML/);
    assertRejected((b) => (b.questions[0].prompt = '<script>alert(1)</script>'), /HTML/);
    assertRejected((b) => (b.questions[0].prompt = 'a <!-- hidden --> b'), /HTML/);
    assert.deepEqual(errorsFor((b) => (b.questions[0].prompt = 'Số nào lớn hơn: 3 < 5 và 9 > 2?')), []);
  });

  it('warns (does not fail) on URL-like text', () => {
    const bank = goodBank();
    bank.questions[0].hint = 'xem https://example.com';
    const result = validateQuestionBank(bank);
    assert.deepEqual(result.errors, []);
    assert.ok(result.warnings.some((w) => /URL-like/.test(w)));
  });

  it('enforces length limits', () => {
    assertRejected((b) => (b.questions[0].prompt = 'a'.repeat(LIMITS.maxPromptLength + 1)), /longer than/);
    assertRejected((b) => (b.questions[0].answers[0].canonical = 'a'.repeat(LIMITS.maxAnswerLength + 1)), /longer than/);
    assertRejected(
      (b) => (b.questions[0].answers[0].aliases = Array.from({ length: LIMITS.maxAliasesPerAnswer + 1 }, (_, i) => `a${i}`)),
      /more than \d+ aliases/,
    );
    assertRejected(
      (b) => (b.questions[0].answers = Array.from({ length: LIMITS.maxAnswersPerQuestion + 1 }, (_, i) => ({ canonical: `a${i}`, rarity: 1 }))),
      /more than \d+ answers/,
    );
  });

  it('requires at least one answer and valid rarity', () => {
    assertRejected((b) => (b.questions[0].answers = []), /at least one answer/);
    assertRejected((b) => (b.questions[0].answers[0].rarity = Number.NaN), /finite number/);
    assertRejected((b) => (b.questions[0].answers[0].rarity = Infinity), /finite number/);
    assertRejected((b) => (b.questions[0].answers[0].rarity = -1), /between/);
    assertRejected((b) => (b.questions[0].answers[0].rarity = LIMITS.rarityMax + 1), /between/);
    assertRejected((b) => ((b.questions[0].answers[0] as { rarity: unknown }).rarity = '1'), /finite number/);
  });

  it('rejects wrong types instead of coercing them', () => {
    assertRejected((b) => ((b.questions[0] as { prompt: unknown }).prompt = 42), /must be a string/);
    assertRejected((b) => ((b.questions[0] as { answers: unknown }).answers = 'x'), /must be an array/);
    assertRejected((b) => ((b.questions[0].answers[0] as { aliases: unknown }).aliases = 'x'), /array of strings/);
    assertRejected((b) => ((b.questions as unknown[])[0] = 'oops'), /must be an object/);
  });

  it('warns when two different answers can both match the same guess', () => {
    const bank = goodBank();
    bank.questions[0].answers.push({ canonical: 'HANOI', rarity: 2 });
    const result = validateQuestionBank(bank);
    assert.deepEqual(result.errors, []);
    assert.ok(result.warnings.some((w) => /ambiguous/.test(w)));
  });

  it('never throws on hostile input', () => {
    for (const input of [undefined, 1, 'x', { packs: 1, questions: 2 }, { packs: [null], questions: [null] }]) {
      assert.doesNotThrow(() => validateQuestionBank(input));
    }
  });
});
