import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  SERVER_QUESTION_PACKS,
  SERVER_QUESTIONS,
  sanitizeQuestionForClient,
  serverQuestionSource,
} from '../../server/questionBank.ts';
import { readQuestionPackBank } from '../../server/questionPackFiles.ts';

describe('server question bank', () => {
  const source = readQuestionPackBank();

  it('loads every question and preserves its answers and IDs', () => {
    assert.equal(SERVER_QUESTIONS.length, source.questions.length);
    for (let i = 0; i < source.questions.length; i++) {
      const jq = source.questions[i];
      const pq = SERVER_QUESTIONS[i];
      assert.equal(pq.id, jq.id);
      assert.equal(pq.prompt, jq.prompt);
      assert.equal(pq.category, jq.category);
      assert.equal(pq.pack, jq.pack);
      assert.equal(pq.hint, jq.hint);
      assert.equal(pq.answers.length, jq.answers.length);

      for (let j = 0; j < jq.answers.length; j++) {
        const ja = jq.answers[j];
        const pa = pq.answers[j];
        assert.equal(pa.id, ja.id || `${jq.id}_${j}`);
        assert.equal(pa.canonical, ja.canonical);
        assert.deepEqual(pa.aliases, ja.aliases ?? []);
        assert.equal(pa.rarity, ja.rarity);
      }
    }
  });

  it('has unique question IDs, unique answer IDs per question, valid rarities, and >= 5 answers each', () => {
    const seenQIds = new Set<string>();
    const validPackIds = new Set(SERVER_QUESTION_PACKS.map((p) => p.id));

    for (const q of SERVER_QUESTIONS) {
      assert.ok(q.id.trim().length > 0);
      assert.ok(!seenQIds.has(q.id), `Duplicate question id: ${q.id}`);
      seenQIds.add(q.id);

      assert.ok(validPackIds.has(q.pack), `Unknown pack "${q.pack}" on question ${q.id}`);
      assert.ok(q.prompt.trim().length > 0, `Empty prompt on ${q.id}`);
      assert.ok(q.answers.length >= 5, `Question ${q.id} should have >= 5 answers, got ${q.answers.length}`);

      const seenAIds = new Set<string>();
      for (const ans of q.answers) {
        assert.ok(ans.id.trim().length > 0);
        assert.ok(!seenAIds.has(ans.id), `Duplicate answer id ${ans.id} in ${q.id}`);
        seenAIds.add(ans.id);
        assert.ok(ans.canonical.trim().length > 0);
        assert.ok(
          ans.rarity >= 1.0 && ans.rarity <= 3.0,
          `Answer ${ans.id} rarity ${ans.rarity} out of [1.0, 3.0]`,
        );
      }
    }
  });

  it('uses the source metadata as the catalog and can select every discovered pack', () => {
    assert.deepEqual(SERVER_QUESTION_PACKS, source.packs);
    for (const { id } of SERVER_QUESTION_PACKS) {
      const subset = serverQuestionSource.getQuestions([id]);
      assert.ok(
        subset.length > 0 && subset.every((q) => q.pack === id),
        `Pack ${id} must have at least 1 dedicated question`,
      );
    }
  });

  it('filters questions by requested packs and falls back to all questions when empty', () => {
    const ids = SERVER_QUESTION_PACKS.map((p) => p.id);
    const onePack = serverQuestionSource.getQuestions(ids.slice(0, 1));
    assert.ok(onePack.length > 0 && onePack.every((q) => q.pack === ids[0]));

    const selection = ids.slice(0, 2);
    assert.deepEqual(serverQuestionSource.getQuestions(selection), SERVER_QUESTIONS.filter((q) => selection.includes(q.pack)));

    const emptyFallback = serverQuestionSource.getQuestions([]);
    assert.equal(emptyFallback.length, SERVER_QUESTIONS.length);
  });

  it('sanitizeQuestionForClient strips answers completely while preserving answerCount', () => {
    assert.equal(sanitizeQuestionForClient(null), null);
    const sample = SERVER_QUESTIONS[0];
    const sanitized = sanitizeQuestionForClient(sample);
    assert.ok(sanitized);
    assert.equal(sanitized.id, sample.id);
    assert.equal(sanitized.prompt, sample.prompt);
    assert.deepEqual(sanitized.answers, []);
    assert.equal(sanitized.answerCount, sample.answers.length);
  });
});
