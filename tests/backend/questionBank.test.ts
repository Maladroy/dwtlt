import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  SERVER_QUESTIONS,
  sanitizeQuestionForClient,
  serverQuestionSource,
} from '../../server/questionBank.ts';
import type { RawQuestionBank } from '../../server/scripts/buildQuestionBank.ts';
import { ALL_QUESTION_PACKS } from '../../src/config/gameConfig.ts';
import { QUESTION_PACKS } from '../../src/data/questions.ts';

const JSON_PATH = path.resolve(process.cwd(), 'server/data/questions.json');
const PB_PATH = path.resolve(process.cwd(), 'server/data/questions.pb');

describe('server/questionBank.ts & Protobuf / Frontend Parity', () => {
  const rawJson = JSON.parse(fs.readFileSync(JSON_PATH, 'utf8')) as RawQuestionBank;

  it('has valid server/data/questions.json and compiled questions.pb on disk', () => {
    assert.ok(fs.existsSync(JSON_PATH), 'questions.json must exist');
    assert.ok(fs.existsSync(PB_PATH), 'questions.pb must exist');
    assert.ok(rawJson.questions.length > 0, 'questions.json must contain questions');
  });

  it('matches Protobuf-decoded SERVER_QUESTIONS 1:1 with questions.json (single source of truth)', () => {
    assert.equal(SERVER_QUESTIONS.length, rawJson.questions.length);

    for (let i = 0; i < rawJson.questions.length; i++) {
      const jq = rawJson.questions[i];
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
        assert.equal(pa.canonical, ja.canonical);
        assert.deepEqual(pa.aliases, ja.aliases ?? []);
        assert.equal(pa.rarity, ja.rarity);
      }
    }
  });

  it('has unique question IDs, unique answer IDs per question, valid rarities, and >= 5 answers each', () => {
    const seenQIds = new Set<string>();
    const validPackIds = new Set<string>(ALL_QUESTION_PACKS);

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

  it('keeps frontend QUESTION_PACKS and ALL_QUESTION_PACKS in exact parity with server/data/questions.json packs', () => {
    assert.deepEqual(
      QUESTION_PACKS.map((p) => p.id),
      ALL_QUESTION_PACKS,
    );
    assert.deepEqual(
      rawJson.packs.map((p) => p.id),
      ALL_QUESTION_PACKS,
    );
    for (let i = 0; i < rawJson.packs.length; i++) {
      assert.equal(QUESTION_PACKS[i].id, rawJson.packs[i].id);
      assert.equal(QUESTION_PACKS[i].label, rawJson.packs[i].label);
      assert.equal(QUESTION_PACKS[i].description, rawJson.packs[i].description);
    }

    // Every configured pack has at least 1 question available
    for (const packId of ALL_QUESTION_PACKS) {
      const subset = serverQuestionSource.getQuestions([packId]);
      assert.ok(
        subset.length > 0 && subset.every((q) => q.pack === packId),
        `Pack ${packId} must have at least 1 dedicated question`,
      );
    }
  });

  it('filters questions by requested packs and falls back to all questions when empty', () => {
    const techOnly = serverQuestionSource.getQuestions(['tech']);
    assert.ok(techOnly.length > 0);
    assert.ok(techOnly.every((q) => q.pack === 'tech'));

    const twoPacks = serverQuestionSource.getQuestions(['culture', 'sports']);
    assert.ok(twoPacks.every((q) => q.pack === 'culture' || q.pack === 'sports'));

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
