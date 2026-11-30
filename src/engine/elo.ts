export const BASELINE_ELO = 500;
export const MIN_ELO = 100;
export const MAX_ELO = 10000;
export const MASTER_ELO = 5000;

export interface RankTier {
  id: string;
  label: string;
  minElo: number;
  badgeBg: string;
  badgeText: string;
  borderColor: string;
}

export const RANK_TIERS: readonly RankTier[] = [
  {
    id: 'master',
    label: 'Kỳ Vương',
    minElo: 5000,
    badgeBg: '#fef08a',
    badgeText: '#451a03',
    borderColor: '#d97706',
  },
  {
    id: 'grandmaster',
    label: 'Cao Thủ',
    minElo: 4000,
    badgeBg: '#fbcfe8',
    badgeText: '#500724',
    borderColor: '#db2777',
  },
  {
    id: 'diamond',
    label: 'Kim Cương',
    minElo: 3000,
    badgeBg: '#ddd6fe',
    badgeText: '#2e1065',
    borderColor: '#7c3aed',
  },
  {
    id: 'platinum',
    label: 'Bạch Kim',
    minElo: 2000,
    badgeBg: '#bae6fd',
    badgeText: '#082f49',
    borderColor: '#0284c7',
  },
  {
    id: 'gold',
    label: 'Vàng',
    minElo: 1200,
    badgeBg: '#a7f3d0',
    badgeText: '#064e3b',
    borderColor: '#059669',
  },
  {
    id: 'silver',
    label: 'Bạc',
    minElo: 750,
    badgeBg: '#e2e8f0',
    badgeText: '#0f172a',
    borderColor: '#64748b',
  },
  {
    id: 'bronze',
    label: 'Đồng',
    minElo: 0,
    badgeBg: '#fde68a',
    badgeText: '#451a03',
    borderColor: '#b45309',
  },
];

export function clampElo(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return BASELINE_ELO;
  return Math.max(MIN_ELO, Math.min(MAX_ELO, Math.round(raw)));
}

export function getRankTier(elo: number): RankTier {
  const safe = clampElo(elo);
  for (const tier of RANK_TIERS) {
    if (safe >= tier.minElo) return tier;
  }
  return RANK_TIERS[RANK_TIERS.length - 1];
}

export function computeDynamicKFactor(
  elo: number,
  rankedGames: number,
  avgOpponentElo: number,
  playerCount: number,
): number {
  const safeElo = clampElo(elo);
  const safeGames = Math.max(0, Math.floor(rankedGames));

  // Higher K early on so climbs from 500 toward 5000 Master feel responsive,
  // tapering down cleanly as players reach Master tier.
  let baseK = 26;
  if (safeElo < 1200) {
    baseK = 88;
  } else if (safeElo < 2500) {
    baseK = 72;
  } else if (safeElo < 4000) {
    baseK = 56;
  } else if (safeElo < MASTER_ELO) {
    baseK = 42;
  }

  // Placement / calibration boost for first 10 ranked games
  const calibrationBonus = Math.max(0, 10 - safeGames) * 3.2;

  // Underdog bonus when defeating higher-rated lobbies
  const upsetGap = Math.max(0, avgOpponentElo - safeElo);
  const upsetBonus = Math.min(14, upsetGap / 40);

  // Normalize pairwise multiplayer summation across 2..8 players
  const lobbyNorm = Math.max(1, Math.pow(Math.max(1, playerCount - 1), 0.72));
  return Number(((baseK + calibrationBonus + upsetBonus) / lobbyNorm).toFixed(2));
}

export interface EloParticipantInput {
  playerId: string;
  elo: number;
  rankedGames: number;
  isGuest?: boolean;
  alive: boolean;
  health: number;
  correctAnswers: number;
  bestStreak: number;
}

export interface EloChangeResult {
  oldElo: number;
  newElo: number;
  delta: number;
  rank: number;
  tierLabel: string;
  won: boolean;
}

function comparePlacement(a: EloParticipantInput, b: EloParticipantInput): number {
  if (a.alive !== b.alive) return a.alive ? -1 : 1;
  if (a.health !== b.health) return b.health - a.health;
  if (a.correctAnswers !== b.correctAnswers) return b.correctAnswers - a.correctAnswers;
  if (a.bestStreak !== b.bestStreak) return b.bestStreak - a.bestStreak;
  return 0;
}

export function calculateRankedMatchElo(
  participants: EloParticipantInput[],
): Record<string, EloChangeResult> {
  // Never include guest accounts in ELO calculations
  const eligible = participants.filter((p) => !p.isGuest);
  if (eligible.length < 2) return {};

  const sorted = [...eligible].sort(comparePlacement);
  const rankMap = new Map<string, number>();
  let currentRank = 1;
  for (let i = 0; i < sorted.length; i++) {
    if (i > 0 && comparePlacement(sorted[i - 1], sorted[i]) !== 0) {
      currentRank = i + 1;
    }
    rankMap.set(sorted[i].playerId, currentRank);
  }

  const out: Record<string, EloChangeResult> = {};
  const n = eligible.length;

  for (const player of eligible) {
    const oldElo = clampElo(player.elo);
    const playerRank = rankMap.get(player.playerId) ?? n;
    const opponents = eligible.filter((o) => o.playerId !== player.playerId);
    const avgOppElo =
      opponents.reduce((acc, o) => acc + clampElo(o.elo), 0) / Math.max(1, opponents.length);

    let scoreSum = 0;
    for (const opp of opponents) {
      const oppElo = clampElo(opp.elo);
      const oppRank = rankMap.get(opp.playerId) ?? n;
      const actual = playerRank < oppRank ? 1 : playerRank > oppRank ? 0 : 0.5;
      const expected = 1 / (1 + Math.pow(10, (oppElo - oldElo) / 400));
      scoreSum += actual - expected;
    }

    const kFactor = computeDynamicKFactor(oldElo, player.rankedGames, avgOppElo, n);
    let delta = Math.round(kFactor * scoreSum);

    const wonSolo = playerRank === 1 && sorted.filter((s) => rankMap.get(s.playerId) === 1).length === 1;
    if (wonSolo && delta < 10) {
      delta = 10;
    }

    const newElo = clampElo(oldElo + delta);
    const finalDelta = newElo - oldElo;
    out[player.playerId] = {
      oldElo,
      newElo,
      delta: finalDelta,
      rank: playerRank,
      tierLabel: getRankTier(newElo).label,
      won: wonSolo || (playerRank === 1 && finalDelta > 0),
    };
  }

  return out;
}
