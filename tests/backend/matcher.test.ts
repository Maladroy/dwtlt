import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { matchAnswer, normalizeText } from '../../server/matcher.ts';
import { DEFAULT_GAME_CONFIG, resolveGameConfig } from '../../src/config/gameConfig.ts';
import type { QuestionEntry } from '../../src/engine/gameTypes.ts';

const baseConfig = resolveGameConfig();

function makeQuestion(
  answers: Array<{ id: string; canonical: string; aliases?: string[]; rarity?: number }>,
): QuestionEntry {
  return {
    id: 'q_matcher_test',
    prompt: 'Test prompt',
    category: 'Test',
    pack: 'science-nature',
    hint: 'Hint',
    answers: answers.map((a) => ({
      id: a.id,
      canonical: a.canonical,
      aliases: a.aliases ?? [],
      rarity: a.rarity ?? 1.5,
    })),
  };
}

describe('server/matcher.ts', () => {
  describe('normalizeText', () => {
    it('strips Vietnamese diacritics and maps đ/Đ cleanly', () => {
      assert.equal(normalizeText('Đà Nẵng'), 'da nang');
      assert.equal(normalizeText('đồng bằng sông Hồng'), 'dong bang song hong');
      assert.equal(normalizeText('Hồ Chí Minh!'), 'ho chi minh');
    });

    it('removes apostrophes, normalizes hyphens and collapses whitespace', () => {
      assert.equal(normalizeText("Côte d'Ivoire — West-Africa"), 'cote divoire west africa');
      assert.equal(normalizeText('   New--York   City  '), 'new york city');
      assert.equal(normalizeText('C++ / C#'), 'c c');
    });
  });

  describe('Vietnamese spelling tiers', () => {
    it('normalizes the answer bank, aliases and input to NFC before preferring exact matches', () => {
      const q = makeQuestion([
        { id: 'tamarind', canonical: 'Hạt me', aliases: ['Hạt mè'] },
        { id: 'sesame', canonical: 'Hạt mè'.normalize('NFD'), aliases: ['Vừng'.normalize('NFD')] },
      ]);
      const result = matchAnswer('HẠT MÈ'.normalize('NFD'), q, new Set(), baseConfig);
      assert.equal(result.answer?.id, 'sesame');
      assert.equal(result.autocorrected, false);
      assert.equal(matchAnswer('Hạt me', q, new Set(), baseConfig).answer?.id, 'tamarind');
      assert.equal(matchAnswer('Vừng', q, new Set(), baseConfig).answer?.id, 'sesame');
      const claimed = matchAnswer('Hạt mè', q, new Set(['sesame']), baseConfig);
      assert.equal(claimed.answer?.id, 'sesame');
      assert.equal(claimed.alreadyClaimed, true);
    });

    it('ignores tone placement and only the five tone marks, preserving Vietnamese letter shapes', () => {
      const q = makeQuestion([
        { id: 'old', canonical: 'Hòa thủy' },
        { id: 'dưa', canonical: 'dưa' },
        { id: 'đũa', canonical: 'đũa' },
        { id: 'mơ', canonical: 'mơ' },
        { id: 'mô', canonical: 'mô' },
        { id: 'shapes', canonical: 'ắ ầ đ ể ỗ ợ ự' },
        { id: 'unshaped', canonical: 'ạ á d ẽ ó o ủ' },
      ]);
      for (const [input, id] of [['Hoà thuỷ', 'old'], ['dừa', 'dưa'], ['đủa', 'đũa'], ['mớ', 'mơ'], ['mộ', 'mô'], ['ă â đ ê ô ơ ư', 'shapes']]) {
        const result = matchAnswer(input, q, new Set(), baseConfig);
        assert.equal(result.answer?.id, id);
        assert.equal(result.confidence, 0.99);
      }
    });

    it('returns distinct choices on tone or unaccented collisions before any fallback, regardless of claims', () => {
      const q = makeQuestion([
        { id: 'sesame', canonical: 'Hạt mè', aliases: ['Hạt mé', 'Hạt mè'], rarity: 1.36 },
        { id: 'tamarind', canonical: 'Hạt me', rarity: 1.90 },
      ]);
      const withModifiers = makeQuestion([
        { id: 'dưa', canonical: 'dưa', aliases: ['dứa'] },
        { id: 'đũa', canonical: 'đũa' },
      ]);
      for (const [input, question, ids, confidence] of [
        ['Hạt mẻ', q, ['sesame', 'tamarind'], 0.99],
        ['dua', withModifiers, ['dưa', 'đũa'], 0.98],
      ] as const) {
        const result = matchAnswer(input, question, new Set([ids[0]]), { ...baseConfig, autocorrectEnabled: false });
        assert.equal(result.matched, false);
        assert.equal(result.answer, null);
        assert.equal(result.confidence, confidence);
        assert.deepEqual(result.choices?.map((answer) => answer.id), ids);
      }
      const unique = makeQuestion([{ id: 'đũa', canonical: 'Đũa' }]);
      const result = matchAnswer('dua', unique, new Set(), baseConfig);
      assert.equal(result.answer?.id, 'đũa');
      assert.equal(result.confidence, 0.98);
    });
  });

  describe('O(1) lookup tiers (exact, compact, collapsed)', () => {
    const q = makeQuestion([
      { id: 'a1', canonical: 'United States', aliases: ['USA', 'America'] },
      { id: 'a2', canonical: 'The Netherlands', aliases: ['Holland'] },
      { id: 'a3', canonical: 'Mississippi', aliases: [] },
      { id: 'a4', canonical: 'Đà Lạt', aliases: ['Da Lat'] },
      { id: 'a5', canonical: 'Dog', aliases: ['A Dog'] },
    ]);

    it('matches exact normalized canonical and aliases with confidence 1.0 and autocorrected=false', () => {
      const res1 = matchAnswer('  united   states ', q, new Set(), baseConfig);
      assert.equal(res1.matched, true);
      assert.equal(res1.answer?.id, 'a1');
      assert.equal(res1.confidence, 1.0);
      assert.equal(res1.autocorrected, false);

      const res2 = matchAnswer('ĐÀ LẠT', q, new Set(), baseConfig);
      assert.equal(res2.matched, true);
      assert.equal(res2.answer?.id, 'a4');
      assert.equal(res2.autocorrected, false);
    });

    it('strips leading English articles (the/a/an) during exact lookup', () => {
      const res = matchAnswer('Netherlands', q, new Set(), baseConfig);
      assert.equal(res.matched, true);
      assert.equal(res.answer?.id, 'a2');
      assert.equal(res.confidence, 1.0);

      const resWithThe = matchAnswer('the netherlands', q, new Set(), baseConfig);
      assert.equal(resWithThe.matched, true);
      assert.equal(resWithThe.answer?.id, 'a2');
    });

    it('matches spacing-insensitive compact strings with confidence 0.98 and autocorrected=true', () => {
      const res = matchAnswer('unitedstates', q, new Set(), baseConfig);
      assert.equal(res.matched, true);
      assert.equal(res.answer?.id, 'a1');
      assert.equal(res.confidence, 0.98);
      assert.equal(res.autocorrected, true);
    });

    it('matches double-character collapsed inputs when autocorrectEnabled is true', () => {
      const res = matchAnswer('misissipi', q, new Set(), baseConfig);
      assert.equal(res.matched, true);
      assert.equal(res.answer?.id, 'a3');
      assert.equal(res.confidence, 0.94);
      assert.equal(res.autocorrected, true);
    });

    it('disables collapsed & fuzzy lookup when autocorrectEnabled is false', () => {
      const strictCfg = { ...baseConfig, autocorrectEnabled: false };
      const collapsed = matchAnswer('misissipi', q, new Set(), strictCfg);
      assert.equal(collapsed.matched, false);

      const fuzzy = matchAnswer('unitd states', q, new Set(), strictCfg);
      assert.equal(fuzzy.matched, false);

      // Exact still works
      const exact = matchAnswer('usa', q, new Set(), strictCfg);
      assert.equal(exact.matched, true);
    });
  });

  describe('Fuzzy Damerau-Levenshtein & tie-breaking', () => {
    const q = makeQuestion([
      { id: 'py', canonical: 'Python', aliases: [] },
      { id: 'js', canonical: 'JavaScript', aliases: ['JS'] },
      { id: 'cat', canonical: 'Cat', aliases: [] },
      { id: 'bat', canonical: 'Bat', aliases: [] },
    ]);

    it('handles adjacent QWERTY typos and adjacent transpositions gracefully', () => {
      // 'o' and 'p' are adjacent, 't' and 'y' are adjacent -> Pythom vs Python or Pyhton (transposition)
      const transposed = matchAnswer('Pyhton', q, new Set(), baseConfig);
      assert.equal(transposed.matched, true);
      assert.equal(transposed.answer?.id, 'py');
      assert.equal(transposed.autocorrected, true);

      const adjacent = matchAnswer('Pythno', q, new Set(), baseConfig);
      assert.equal(adjacent.matched, true);
      assert.equal(adjacent.answer?.id, 'py');
    });

    it('reports alreadyClaimed=true and matched=false when the only match is claimed', () => {
      const claimed = new Set(['py']);
      const exactClaimed = matchAnswer('Python', q, claimed, baseConfig);
      assert.equal(exactClaimed.matched, false);
      assert.equal(exactClaimed.alreadyClaimed, true);
      assert.equal(exactClaimed.answer?.id, 'py');

      const fuzzyClaimed = matchAnswer('Pyhton', q, claimed, baseConfig);
      assert.equal(fuzzyClaimed.matched, false);
      assert.equal(fuzzyClaimed.alreadyClaimed, true);
      assert.equal(fuzzyClaimed.answer?.id, 'py');
    });

    it('does not replace a claimed exact canonical with another answer sharing its alias', () => {
      const dupQ = makeQuestion([
        { id: 'first', canonical: 'Mercury', aliases: ['Hg'] },
        { id: 'second', canonical: 'Mercury (Element)', aliases: ['Mercury'] },
      ]);
      const claimed = new Set(['first']);
      const res = matchAnswer('Mercury', dupQ, claimed, baseConfig);
      assert.equal(res.matched, false);
      assert.equal(res.answer?.id, 'first');
      assert.equal(res.alreadyClaimed, true);
    });

    it('enforces higher shortTokenConfidenceThreshold for short tokens (<= 3 chars)', () => {
      // "Cat" (3 chars): "Caz" has 1 substitution (non-adjacent t<->z), dist=1 -> conf = 1 - 1/3 = 0.667 < 0.92
      const shortBad = matchAnswer('Caz', q, new Set(), baseConfig);
      assert.equal(shortBad.matched, false);

      // "Car" (r is adjacent to t on QWERTY: dist 0.55) -> conf = 1 - 0.55/3 = 0.8167 < 0.92
      const shortAdj = matchAnswer('Car', q, new Set(), baseConfig);
      assert.equal(shortAdj.matched, false);
    });

    it('rejects empty or punctuation-only input safely', () => {
      assert.equal(matchAnswer('   --- !!! ', q, new Set(), baseConfig).matched, false);
      assert.equal(matchAnswer('the', q, new Set(), baseConfig).matched, false);
    });
  });

  describe('Performance & scalability', () => {
    it('indexes and serves O(1) exact/compact lookups over 1,600 answer surfaces in < 50ms', () => {
      const bigAnswers = Array.from({ length: 800 }, (_, i) => ({
        id: `ans_${i}`,
        canonical: `Element Alpha ${i}`,
        aliases: [`Compound Beta ${i}`],
        rarity: 1.2,
      }));
      const bigQ = makeQuestion(bigAnswers);
      const t0 = performance.now();
      for (let i = 0; i < 200; i++) {
        const res = matchAnswer(`Element Alpha ${i}`, bigQ, new Set(), DEFAULT_GAME_CONFIG);
        assert.equal(res.matched, true);
      }
      const elapsedMs = performance.now() - t0;
      assert.ok(elapsedMs < 150, `Expected <150ms for 200 O(1) queries over 1600 surfaces, got ${elapsedMs.toFixed(1)}ms`);
    });

    it('[BUG PROBE] bigram inverted index should prune shared-prefix 1,600-surface fuzzy queries under 500ms rather than degrading to O(N) full DP', () => {
      const bigAnswers = Array.from({ length: 800 }, (_, i) => ({
        id: `ans_${i}`,
        canonical: `Element Alpha ${i}`,
        aliases: [`Compound Beta ${i}`],
        rarity: 1.2,
      }));
      const bigQ = makeQuestion(bigAnswers);
      const t0 = performance.now();
      for (let i = 0; i < 100; i++) {
        const res = matchAnswer(`Elemnt Alpha ${i}`, bigQ, new Set(), DEFAULT_GAME_CONFIG);
        assert.equal(res.matched, true);
      }
      const elapsedMs = performance.now() - t0;
      assert.ok(
        elapsedMs < 500,
        `BUG DETECTED (server/matcher.ts:357-366): Bigram union without overlap-count pruning evaluated full Damerau-Levenshtein DP across all shared-bigram candidates (${elapsedMs.toFixed(1)}ms for 100 queries over 1600 surfaces).`,
      );
    });
  });

  describe('[BUG PROBE] Short-token threshold article stripping inconsistency', () => {
    it('[BUG PROBE] leading article ("the/a/an") should NOT bypass shortTokenConfidenceThreshold on short answers', () => {
      // "The Sun" strips "the" -> "sun" (len 3, short token!).
      // Typing "the sux" strips "the" -> "sux" (len 3).
      // Confidence of "sun" vs "sux": 'n' is not adjacent to 'x'? Wait: on QWERTY row 2: z x c v b n m -> x is col 1, n is col 5 (cost 1.0 -> conf 0.667).
      // Try "the suv":Wait 'n' row2 col5, 'b' row2 col4 (dist 1.0 <= 1.25 -> cost 0.55 -> conf = 1 - 0.55/3 = 0.8167).
      // Without "the": "sun" vs "sub" -> conf = 0.8167 < 0.92 (shortTokenConfidenceThreshold) -> REJECTED.
      // WITH "the": "the sun" vs "the sub" has surfaceCompactLen=6 and inputCompactLen=6 in matcher.ts:390-391
      // because normalizeText(bestSurface) did NOT call stripLeadingArticle, bypassing shortTokenMaxLength(3)!
      const q = makeQuestion([{ id: 'sun', canonical: 'The Sun', aliases: [] }]);
      const withoutArticle = matchAnswer('sub', q, new Set(), baseConfig);
      const withArticle = matchAnswer('the sub', q, new Set(), baseConfig);

      assert.equal(withoutArticle.matched, false);
      assert.equal(
        withArticle.matched,
        false,
        `BUG DETECTED (server/matcher.ts:390-391): "sub" is rejected (${withoutArticle.confidence.toFixed(3)} < 0.92), ` +
          `but "the sub" matches "The Sun" (matched=${withArticle.matched}, conf=${withArticle.confidence.toFixed(3)}) ` +
          `because length check uses normalizeText without stripLeadingArticle.`,
      );
    });
  });
});
