import type { ResolvedConfig } from '../src/config/gameConfig.ts';
import type { QuestionAnswer, QuestionEntry } from '../src/engine/gameTypes.ts';

const QWERTY_ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];

const KEY_COORDS = new Map<string, [number, number]>();
QWERTY_ROWS.forEach((row, r) => {
  for (let c = 0; c < row.length; c++) {
    KEY_COORDS.set(row[c], [r, c + r * 0.5]);
  }
});

function keySubstitutionCost(a: string, b: string): number {
  if (a === b) return 0;
  const ca = KEY_COORDS.get(a);
  const cb = KEY_COORDS.get(b);
  if (ca && cb) {
    const dist = Math.hypot(ca[0] - cb[0], ca[1] - cb[1]);
    if (dist <= 1.25) return 0.55; // Adjacent key typo penalty is softer
  }
  return 1.0;
}

export function normalizeText(raw: string): string {
  return raw
    .replace(/[đĐ]/g, 'd')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/-/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripLeadingArticle(s: string): string {
  return s.replace(/^(the|a|an)\s+/i, '').trim();
}

/**
 * Reusable flat DP buffer to eliminate per-candidate 2D array allocations during fuzzy matching.
 */
let _dpBuffer = new Float64Array(4096);

function weightedDamerauLevenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;

  const cols = n + 1;
  const needed = (m + 1) * cols;
  if (_dpBuffer.length < needed) {
    _dpBuffer = new Float64Array(needed * 2);
  }
  const dp = _dpBuffer;

  for (let i = 0; i <= m; i++) dp[i * cols] = i;
  for (let j = 0; j <= n; j++) dp[j] = j;

  for (let i = 1; i <= m; i++) {
    const rowOff = i * cols;
    const prevRowOff = (i - 1) * cols;
    const prev2RowOff = (i - 2) * cols;
    const ca = a[i - 1];
    for (let j = 1; j <= n; j++) {
      const cb = b[j - 1];
      const subCost = keySubstitutionCost(ca, cb);
      let cost = Math.min(
        dp[prevRowOff + j] + 1,
        dp[rowOff + j - 1] + 1,
        dp[prevRowOff + j - 1] + subCost,
      );
      if (i > 1 && j > 1 && ca === b[j - 2] && a[i - 2] === cb) {
        cost = Math.min(cost, dp[prev2RowOff + j - 2] + 0.6); // Transposition typo
      }
      dp[rowOff + j] = cost;
    }
  }
  return dp[m * cols + n];
}

function collapseDoubles(s: string): string {
  return s.replace(/(.)\1+/g, '$1');
}

interface PreparedSurface {
  answer: QuestionAnswer;
  rawSurface: string;
  normNoArticle: string;
  compact: string;
  collapsed: string;
  tokens: string[];
  bigramCount: number;
}

/**
 * Precomputed per-question search index:
 * - O(1) hash maps for exact, compact (no-spaces), and collapsed (double-char) lookups
 * - Character-bigram inverted index + length buckets to prune fuzzy DP checks when answers/aliases scale into thousands
 */
interface QuestionSearchIndex {
  surfaces: PreparedSurface[];
  exactMap: Map<string, PreparedSurface[]>;
  compactMap: Map<string, PreparedSurface[]>;
  collapsedMap: Map<string, PreparedSurface[]>;
  bigramIndex: Map<string, number[]>;
  byLength: Map<number, number[]>;
  seenStamp: Int32Array;
  overlapCounts: Int32Array;
  stampSeq: number;
}

const MAX_FUZZY_DP_CANDIDATES = 32;
const _topCandidateIdx = new Int32Array(MAX_FUZZY_DP_CANDIDATES);
const _topCandidateScore = new Float64Array(MAX_FUZZY_DP_CANDIDATES);

const QUESTION_INDEX_CACHE = new WeakMap<QuestionEntry, QuestionSearchIndex>();

function pushMapList<K, V>(map: Map<K, V[]>, key: K, val: V): void {
  const arr = map.get(key);
  if (arr) {
    arr.push(val);
  } else {
    map.set(key, [val]);
  }
}

function getQuestionIndex(question: QuestionEntry): QuestionSearchIndex {
  let cached = QUESTION_INDEX_CACHE.get(question);
  if (cached) return cached;

  const surfaces: PreparedSurface[] = [];
  const exactMap = new Map<string, PreparedSurface[]>();
  const compactMap = new Map<string, PreparedSurface[]>();
  const collapsedMap = new Map<string, PreparedSurface[]>();
  const bigramIndex = new Map<string, number[]>();
  const byLength = new Map<number, number[]>();

  for (let i = 0; i < question.answers.length; i++) {
    const ans = question.answers[i];
    const seenRaw = new Set<string>();

    const addSurface = (rawSurface: string) => {
      if (seenRaw.has(rawSurface)) return;
      seenRaw.add(rawSurface);

      const normNoArticle = stripLeadingArticle(normalizeText(rawSurface));
      if (!normNoArticle) return;

      const compact = normNoArticle.replace(/\s+/g, '');
      const collapsed = collapseDoubles(compact);
      const surfIdx = surfaces.length;
      const addedBigrams = new Set<string>();
      if (compact.length >= 2) {
        for (let b = 0; b < compact.length - 1; b++) {
          const bg = compact.slice(b, b + 2);
          if (!addedBigrams.has(bg)) {
            addedBigrams.add(bg);
            pushMapList(bigramIndex, bg, surfIdx);
          }
        }
      }

      const surf: PreparedSurface = {
        answer: ans,
        rawSurface,
        normNoArticle,
        compact,
        collapsed,
        tokens: normNoArticle.split(' '),
        bigramCount: addedBigrams.size,
      };
      surfaces.push(surf);

      pushMapList(exactMap, normNoArticle, surf);
      pushMapList(compactMap, compact, surf);
      pushMapList(collapsedMap, collapsed, surf);
      pushMapList(byLength, compact.length, surfIdx);
    };

    addSurface(ans.canonical);
    for (let j = 0; j < ans.aliases.length; j++) {
      addSurface(ans.aliases[j]);
    }
  }

  cached = {
    surfaces,
    exactMap,
    compactMap,
    collapsedMap,
    bigramIndex,
    byLength,
    seenStamp: new Int32Array(surfaces.length),
    overlapCounts: new Int32Array(surfaces.length),
    stampSeq: 0,
  };
  QUESTION_INDEX_CACHE.set(question, cached);
  return cached;
}

function pickSurfaceFromBucket(
  bucket: PreparedSurface[] | undefined,
  claimedAnswerIds: Set<string>,
): PreparedSurface | null {
  if (!bucket || bucket.length === 0) return null;
  for (let i = 0; i < bucket.length; i++) {
    if (!claimedAnswerIds.has(bucket[i].answer.id)) {
      return bucket[i];
    }
  }
  return bucket[0];
}

function computeFuzzyConfidence(
  compactIn: string,
  inTokens: string[],
  surf: PreparedSurface,
): number {
  const maxLen = Math.max(compactIn.length, surf.compact.length);
  if (maxLen === 0) return 0;

  if (Math.abs(compactIn.length - surf.compact.length) > Math.max(3, Math.floor(maxLen * 0.45))) {
    return 0;
  }

  const dist = weightedDamerauLevenshtein(compactIn, surf.compact);
  const sim = Math.max(0, 1 - dist / maxLen);

  if (inTokens.length > 1 && inTokens.length === surf.tokens.length) {
    let tokenSum = 0;
    for (let i = 0; i < inTokens.length; i++) {
      const tMax = Math.max(inTokens[i].length, surf.tokens[i].length);
      const tDist = weightedDamerauLevenshtein(inTokens[i], surf.tokens[i]);
      tokenSum += Math.max(0, 1 - tDist / tMax);
    }
    return Math.max(sim, (tokenSum / inTokens.length) * 0.98);
  }

  return sim;
}

export interface MatchResult {
  matched: boolean;
  answer: QuestionAnswer | null;
  matchedSurface: string | null;
  confidence: number;
  autocorrected: boolean;
  alreadyClaimed: boolean;
}

function makeUnmatched(confidence = 0): MatchResult {
  return {
    matched: false,
    answer: null,
    matchedSurface: null,
    confidence,
    autocorrected: false,
    alreadyClaimed: false,
  };
}

export function matchAnswer(
  rawInput: string,
  question: QuestionEntry,
  claimedAnswerIds: Set<string>,
  config: Pick<
    ResolvedConfig,
    'autocorrectEnabled' | 'matchConfidenceThreshold' | 'shortTokenConfidenceThreshold' | 'shortTokenMaxLength'
  >,
): MatchResult {
  const normInput = normalizeText(rawInput);
  const normInNoArticle = stripLeadingArticle(normInput);
  if (!normInNoArticle) {
    return makeUnmatched();
  }

  const compactIn = normInNoArticle.replace(/\s+/g, '');
  const collapsedIn = collapseDoubles(compactIn);
  const index = getQuestionIndex(question);

  // 1. O(1) exact normalized lookup
  const exactHit = pickSurfaceFromBucket(index.exactMap.get(normInNoArticle), claimedAnswerIds);
  if (exactHit) {
    const alreadyClaimed = claimedAnswerIds.has(exactHit.answer.id);
    return {
      matched: !alreadyClaimed,
      answer: exactHit.answer,
      matchedSurface: exactHit.rawSurface,
      confidence: 1.0,
      autocorrected: false,
      alreadyClaimed,
    };
  }

  // 2. O(1) spacing-insensitive compact lookup
  const compactHit = pickSurfaceFromBucket(index.compactMap.get(compactIn), claimedAnswerIds);
  if (compactHit) {
    const alreadyClaimed = claimedAnswerIds.has(compactHit.answer.id);
    return {
      matched: !alreadyClaimed,
      answer: compactHit.answer,
      matchedSurface: compactHit.rawSurface,
      confidence: 0.98,
      autocorrected: true,
      alreadyClaimed,
    };
  }

  if (!config.autocorrectEnabled) {
    return makeUnmatched();
  }

  // 3. O(1) double-character collapsed lookup
  const collapsedHit = pickSurfaceFromBucket(index.collapsedMap.get(collapsedIn), claimedAnswerIds);
  if (collapsedHit) {
    const alreadyClaimed = claimedAnswerIds.has(collapsedHit.answer.id);
    return {
      matched: !alreadyClaimed,
      answer: collapsedHit.answer,
      matchedSurface: collapsedHit.rawSurface,
      confidence: 0.94,
      autocorrected: true,
      alreadyClaimed,
    };
  }

  // 4. Pruned fuzzy search via character-bigram overlap ranking + length-window filtering
  const inTokens = normInNoArticle.split(' ');
  const stamp = ++index.stampSeq;
  if (stamp >= 0x7fffffff) {
    index.seenStamp.fill(0);
    index.stampSeq = 1;
  }
  const activeStamp = index.stampSeq;

  let bestSurfIdx = -1;
  let bestConfidence = 0;
  let evaluatedCandidates = 0;

  const evaluateCandidate = (surfIdx: number) => {
    evaluatedCandidates++;
    const surf = index.surfaces[surfIdx];
    const conf = computeFuzzyConfidence(compactIn, inTokens, surf);
    if (conf <= 0) return;

    const prevBestAnswer = bestSurfIdx >= 0 ? index.surfaces[bestSurfIdx].answer : null;
    const isBetter =
      conf > bestConfidence + 0.0001 ||
      (Math.abs(conf - bestConfidence) <= 0.0001 &&
        prevBestAnswer !== null &&
        claimedAnswerIds.has(prevBestAnswer.id) &&
        !claimedAnswerIds.has(surf.answer.id));

    if (isBetter) {
      bestConfidence = conf;
      bestSurfIdx = surfIdx;
    }
  };

  if (compactIn.length >= 2) {
    const inBigrams: string[] = [];
    for (let b = 0; b < compactIn.length - 1; b++) {
      const bg = compactIn.slice(b, b + 2);
      if (!inBigrams.includes(bg)) {
        inBigrams.push(bg);
      }
    }

    const touched: number[] = [];
    for (let b = 0; b < inBigrams.length; b++) {
      const posting = index.bigramIndex.get(inBigrams[b]);
      if (!posting) continue;
      for (let k = 0; k < posting.length; k++) {
        const surfIdx = posting[k];
        if (index.seenStamp[surfIdx] !== activeStamp) {
          index.seenStamp[surfIdx] = activeStamp;
          index.overlapCounts[surfIdx] = 1;
          touched.push(surfIdx);
        } else {
          index.overlapCounts[surfIdx] += 1;
        }
      }
    }

    const inBgCount = inBigrams.length;
    let topLen = 0;
    let minTopSlot = 0;
    let minTopScore = Infinity;

    for (let i = 0; i < touched.length; i++) {
      const surfIdx = touched[i];
      const surf = index.surfaces[surfIdx];
      const maxLen = Math.max(compactIn.length, surf.compact.length);
      if (Math.abs(compactIn.length - surf.compact.length) > Math.max(3, Math.floor(maxLen * 0.45))) {
        continue;
      }
      const denom = inBgCount + surf.bigramCount;
      if (denom === 0) continue;
      const dice = (2 * index.overlapCounts[surfIdx]) / denom;
      const score = dice + (claimedAnswerIds.has(surf.answer.id) ? 0 : 1e-6);

      if (topLen < MAX_FUZZY_DP_CANDIDATES) {
        _topCandidateIdx[topLen] = surfIdx;
        _topCandidateScore[topLen] = score;
        if (score < minTopScore) {
          minTopScore = score;
          minTopSlot = topLen;
        }
        topLen++;
      } else if (score > minTopScore) {
        _topCandidateIdx[minTopSlot] = surfIdx;
        _topCandidateScore[minTopSlot] = score;
        minTopScore = _topCandidateScore[0];
        minTopSlot = 0;
        for (let t = 1; t < MAX_FUZZY_DP_CANDIDATES; t++) {
          if (_topCandidateScore[t] < minTopScore) {
            minTopScore = _topCandidateScore[t];
            minTopSlot = t;
          }
        }
      }
    }

    for (let t = 0; t < topLen; t++) {
      evaluateCandidate(_topCandidateIdx[t]);
    }
  }

  // Fallback for very short inputs or zero-bigram overlaps within tight length window
  if (evaluatedCandidates === 0 || compactIn.length <= 4) {
    const lenDelta = Math.min(2, Math.max(1, Math.floor(compactIn.length * 0.45)));
    const minLen = Math.max(1, compactIn.length - lenDelta);
    const maxLen = compactIn.length + lenDelta;
    for (let len = minLen; len <= maxLen; len++) {
      const bucket = index.byLength.get(len);
      if (!bucket) continue;
      for (let k = 0; k < bucket.length; k++) {
        const surfIdx = bucket[k];
        if (index.seenStamp[surfIdx] === activeStamp && evaluatedCandidates > 0) continue;
        index.seenStamp[surfIdx] = activeStamp;
        evaluateCandidate(surfIdx);
      }
    }
  }

  if (bestSurfIdx < 0) {
    return makeUnmatched();
  }

  const bestSurf = index.surfaces[bestSurfIdx];
  const bestAnswer = bestSurf.answer;
  const bestSurface = bestSurf.rawSurface;

  const surfaceCompactLen = bestSurf.compact.length;
  const inputCompactLen = compactIn.length;
  const minThreshold =
    Math.min(surfaceCompactLen, inputCompactLen) <= config.shortTokenMaxLength
      ? config.shortTokenConfidenceThreshold
      : config.matchConfidenceThreshold;

  if (bestConfidence < minThreshold) {
    return makeUnmatched(bestConfidence);
  }

  const alreadyClaimed = claimedAnswerIds.has(bestAnswer.id);
  return {
    matched: !alreadyClaimed,
    answer: bestAnswer,
    matchedSurface: bestSurface,
    confidence: bestConfidence,
    autocorrected: true,
    alreadyClaimed,
  };
}
