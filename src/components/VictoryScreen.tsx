import React from 'react';
import { Trophy } from 'lucide-react';
import { ResolvedConfig } from '../config/gameConfig';
import { getRankTier } from '../engine/elo';
import { getRarityStyle } from '../engine/gameLogic';
import { MatchState } from '../engine/gameTypes';
import { SakugaButton } from './SakugaBridge';

interface VictoryScreenProps {
  matchState: MatchState;
  config: ResolvedConfig;
  isHost?: boolean;
  isSpectator?: boolean;
  onPlayAgain: () => void;
  onBackToLobby: () => void;
  onBackHome?: () => void;
}

export const VictoryScreen: React.FC<VictoryScreenProps> = ({
  matchState,
  config,
  isHost = true,
  isSpectator = false,
  onPlayAgain,
  onBackToLobby,
  onBackHome,
}) => {
  const winner = matchState.players.find((p) => p.id === matchState.winnerId) || null;
  const sorted = [...matchState.players].sort((a, b) => {
    if (a.alive !== b.alive) return a.alive ? -1 : 1;
    if (a.health !== b.health) return b.health - a.health;
    return b.correctAnswers - a.correctAnswers;
  });

  return (
    <div className="fixed inset-0 z-[5] pointer-events-none flex items-center justify-end p-4 md:p-10">
      <div className="pointer-events-auto sk-panel w-full max-w-lg p-6 space-y-5">
        <div className="text-center space-y-1.5">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#ffeaf3] border-2 border-[#ff5fa8] text-[11px] font-black uppercase tracking-wider text-[#ff2b6b]">
            {matchState.isRanked ? (
              <>
                <Trophy className="w-3.5 h-3.5 text-[#d97706]" />
                <span>Kết Quả Xếp Hạng ELO</span>
              </>
            ) : (
              <>
                <span>★</span>
                <span>Quán Quân Đỉnh Tháp</span>
                <span>★</span>
              </>
            )}
          </div>
          <h2 className="font-display text-3xl font-black italic text-[#1d1a4a]">
            {winner ? `${winner.name} Chiến Thắng!` : 'Tất Cả Đều Bị Bỏng Nước Sôi!'}
          </h2>
          <p className="text-xs font-semibold text-[#756fa6]">
            Đạt Tầng <span className="font-num text-[#1d1a4a]">{matchState.floor}</span>
            {winner && (
              <>
                {' '}
                · HP Còn Lại:{' '}
                <span className="font-num text-[#1d1a4a]">
                  {winner.health}/{config.maxHealth}
                </span>
              </>
            )}
          </p>
        </div>

        <div className="space-y-2 max-h-[45vh] overflow-y-auto sk-scroll pr-1">
          {sorted.map((p, rank) => {
            const rarityStyle = p.rarestAnswer ? getRarityStyle(p.rarestAnswer.rarity) : null;
            const eloChange = matchState.eloChanges?.[p.id];
            const tier = eloChange ? getRankTier(eloChange.newElo) : null;
            return (
              <div
                key={p.id}
                className={`p-3 rounded-xl border-2 flex items-center justify-between gap-3 ${
                  p.id === winner?.id
                    ? 'border-[#ff5fa8] bg-[#fff5fa]'
                    : 'border-[#1d1a4a]/20 bg-white'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="font-num text-sm font-black text-[#756fa6] w-5">
                    #{rank + 1}
                  </span>
                  <span
                    className="w-3.5 h-3.5 rounded-full border-2 border-[#1d1a4a] shrink-0"
                    style={{ backgroundColor: p.color }}
                  />
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-sm font-extrabold text-[#1d1a4a] truncate">
                        {p.name}
                      </span>
                      {eloChange && tier && (
                        <span
                          className="px-1.5 py-0.5 rounded-md border text-[10px] font-black leading-none whitespace-nowrap"
                          style={{
                            backgroundColor: tier.badgeBg,
                            color: tier.badgeText,
                            borderColor: tier.borderColor,
                          }}
                        >
                          {tier.label} {eloChange.newElo} (
                          {eloChange.delta >= 0 ? `+${eloChange.delta}` : eloChange.delta})
                        </span>
                      )}
                    </div>
                    {p.rarestAnswer && rarityStyle ? (
                      <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                        <span
                          className="inline-flex items-center px-2 py-0.5 rounded-md border-2 border-[#1d1a4a] text-[10px] font-black uppercase tracking-wide shrink-0"
                          style={{
                            backgroundColor: rarityStyle.tabBg,
                            color: rarityStyle.tabText,
                            boxShadow: `0 2px 0 ${rarityStyle.bubbleShadow}`,
                          }}
                        >
                          {rarityStyle.label}
                        </span>
                        <span className="text-[11px] font-semibold text-[#756fa6] truncate">
                          {p.rarestAnswer.canonical} ({p.rarestAnswer.rarity.toFixed(1)}x)
                        </span>
                      </div>
                    ) : (
                      <div className="text-[11px] font-semibold text-[#756fa6]">
                        Chưa trả lời được câu nào
                      </div>
                    )}
                  </div>
                </div>

                <div className="text-right font-num text-xs font-bold shrink-0">
                  <div className="text-[#1d1a4a]">{p.correctAnswers} đáp án</div>
                  <div className="text-[#756fa6]">
                    {config.powerUpsEnabled
                      ? `Chuỗi ${p.bestStreak} · Túm ${p.grabsLanded} · Mực ${p.inksLanded}`
                      : `Chuỗi ${p.bestStreak}`}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
          {onBackHome && (
            <SakugaButton variant="secondary" onClick={onBackHome}>
              Trang chủ
            </SakugaButton>
          )}
          {isHost && !isSpectator ? (
            <>
              <SakugaButton variant="secondary" onClick={onBackToLobby}>
                Phòng chờ
              </SakugaButton>
              <SakugaButton onClick={onPlayAgain}>Chơi Lại</SakugaButton>
            </>
          ) : (
            <span className="text-xs font-bold text-[#756fa6]">
              {isSpectator
                ? 'Đang xem kết quả · Chờ chủ phòng bắt đầu ván mới...'
                : 'Đang chờ chủ phòng bắt đầu ván mới...'}
            </span>
          )}
        </div>
      </div>
    </div>
  );
};
