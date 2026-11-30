import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Backpack,
  Check,
  Copy,
  Eye,
  EyeOff,
  MessageSquare,
  Send,
  Trophy,
  UserX,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { getCosmeticById } from '../config/cosmetics';
import {
  DEFAULT_GAME_CONFIG,
  QuestionPackId,
  RoomConfigOverrides,
} from '../config/gameConfig';
import { RoomSession } from '../data/multiplayerService';
import { QUESTION_PACKS } from '../data/questions';
import { getRankTier } from '../engine/elo';
import { LobbyChatMessage, PlayerSetup } from '../engine/gameTypes';
import { inferToastVariant } from '../lib/toastVariant';
import {
  SakugaButton,
  SakugaCheckbox,
  SakugaPrimaryButton,
  SakugaSlider,
  SakugaToast,
  SakugaToastHandle,
  SakugaToastVariant,
  SakugaToggle,
  SakugaTooltip,
} from './SakugaBridge';

interface LobbyPanelProps {
  roomSession: RoomSession;
  localPlayerId: string;
  players: PlayerSetup[];
  roomConfig: RoomConfigOverrides;
  lobbyMessages: LobbyChatMessage[];
  onChangeConfig: (cfg: RoomConfigOverrides) => void;
  onChangePrivacy: (isPublic: boolean) => void;
  onSendChat: (text: string) => void;
  onToggleMutePlayer: (targetId: string) => void;
  onToggleCensorSkin: (targetId: string) => void;
  onKickPlayer: (targetId: string) => void;
  onJoinAsPlayer?: () => void;
  onStartMatch: () => void;
  onBackHome: () => void;
  canOpenInventory?: boolean;
  onOpenInventory?: () => void;
  muted?: boolean;
  onToggleMute?: () => void;
  shortcutsDisabled?: boolean;
  toastQueue?: { id: number; text: string; variant?: SakugaToastVariant }[];
}

export const LobbyPanel: React.FC<LobbyPanelProps> = ({
  roomSession,
  localPlayerId,
  players,
  roomConfig,
  lobbyMessages,
  onChangeConfig,
  onChangePrivacy,
  onSendChat,
  onToggleMutePlayer,
  onToggleCensorSkin,
  onKickPlayer,
  onJoinAsPlayer,
  onStartMatch,
  onBackHome,
  canOpenInventory = false,
  onOpenInventory,
  muted = false,
  onToggleMute,
  shortcutsDisabled = false,
  toastQueue = [],
}) => {
  const [copiedCode, setCopiedCode] = useState(false);
  const [chatInput, setChatInput] = useState('');
  const [showLobbyMenu, setShowLobbyMenu] = useState(false);
  const chatScrollRef = useRef<HTMLDivElement>(null);
  const toastRef = useRef<SakugaToastHandle>(null);
  const lastToastIdRef = useRef(0);

  const localPlayer = players.find((p) => p.id === localPlayerId) ?? null;
  const isSpectator = roomSession.isSpectator || !localPlayer;
  const isLocallyMuted = Boolean(localPlayer?.muted);

  useEffect(() => {
    const el = chatScrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [lobbyMessages.length]);

  useEffect(() => {
    if (shortcutsDisabled) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        setShowLobbyMenu((prev) => !prev);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [shortcutsDisabled]);

  useEffect(() => {
    const latest = toastQueue[toastQueue.length - 1];
    if (latest && latest.id !== lastToastIdRef.current) {
      lastToastIdRef.current = latest.id;
      toastRef.current?.show(latest.text, latest.variant ?? inferToastVariant(latest.text));
    }
  }, [toastQueue]);

  const handleCopyCode = () => {
    try {
      navigator.clipboard?.writeText(roomSession.code);
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 1600);
    } catch {
      // ignore clipboard restrictions
    }
  };

  const handleMaxPlayersChange = (val: number) => {
    if (!roomSession.isHost) return;
    const minCap = Math.max(DEFAULT_GAME_CONFIG.minPlayers, players.length);
    const nextMax = Math.max(minCap, Math.min(DEFAULT_GAME_CONFIG.maxPlayersLimit, val));
    onChangeConfig({ ...roomConfig, maxPlayers: nextMax });
  };

  const handleTogglePack = (packId: QuestionPackId, checked: boolean) => {
    if (!roomSession.isHost) return;
    const current = roomConfig.questionPacks;
    if (checked) {
      if (current.includes(packId)) return;
      onChangeConfig({ ...roomConfig, questionPacks: [...current, packId] });
    } else {
      if (current.length <= 1) return;
      onChangeConfig({
        ...roomConfig,
        questionPacks: current.filter((id) => id !== packId),
      });
    }
  };

  const handleChatSubmit = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (isSpectator || isLocallyMuted) return;
    const trimmed = chatInput.trim();
    if (!trimmed) return;
    onSendChat(trimmed);
    setChatInput('');
  };

  const canStart = roomSession.isHost && players.length >= DEFAULT_GAME_CONFIG.minPlayers;
  const spectatorCount = roomSession.spectators?.length ?? 0;
  const canPromoteToPlayer =
    isSpectator &&
    !roomSession.isRanked &&
    players.length < roomConfig.maxPlayers &&
    Boolean(onJoinAsPlayer);

  return (
    <div className="fixed inset-0 z-[5] pointer-events-none flex items-center justify-end p-4 md:p-8">
      {/* Top-Left Title + Home Return */}
      <div className="fixed top-5 left-5 z-10 pointer-events-auto sk-panel px-5 py-3.5 flex items-center gap-3">
        <button
          type="button"
          onClick={onBackHome}
          className="px-2.5 py-1.5 rounded-xl border-2 border-[#1d1a4a] bg-white hover:bg-[#f2f0fa] text-xs font-extrabold text-[#1d1a4a] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Trang chủ
        </button>
        <h1 className="font-display text-xl font-black italic tracking-tight text-[#1d1a4a] leading-none">
          Tháp Lạng Sơn
        </h1>
        <SakugaTooltip
          text="Chuyền nồi nước sôi bằng đáp án đúng! Hết giờ hoặc bị Túm rớt bậc sẽ mất 1 HP. Người sống sót cuối cùng chiến thắng."
          label="Cách chơi"
          style={{ marginTop: 0 }}
        />
      </div>

      {/* Main Room Setup / Waiting Room Panel */}
      <div className="pointer-events-auto sk-panel w-full max-w-[600px] max-h-[calc(100vh-2rem)] flex flex-col overflow-hidden">
        <div className="px-6 pt-5 pb-3.5 border-b-2 border-[#e6e2fa] flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="font-display text-xl font-black italic text-[#1d1a4a] truncate">
                {roomSession.isHost ? 'Thiết Lập Phòng' : roomSession.name}
              </h2>
              {roomSession.isRanked && (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md border-2 border-[#d97706] bg-[#fef08a] text-[#451a03] text-[11px] font-black">
                  <Trophy className="w-3 h-3" />
                  Đấu Xếp Hạng
                </span>
              )}
            </div>
            <div className="text-xs font-bold text-[#756fa6]">
              {roomSession.isHost ? 'Đang làm chủ phòng' : `Chủ phòng: ${roomSession.hostName}`}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setShowLobbyMenu((prev) => !prev)}
              className="px-3 py-1.5 rounded-xl border-2 border-[#1d1a4a] bg-[#f4f2fc] hover:bg-[#e8e3ff] text-xs font-extrabold text-[#1d1a4a] cursor-pointer whitespace-nowrap shrink-0 transition-colors"
            >
              Menu
            </button>

            {onOpenInventory && (
              <button
                type="button"
                disabled={!canOpenInventory}
                onClick={onOpenInventory}
                title={
                  canOpenInventory
                    ? 'Mở Kho đồ Sakuga để đổi hiệu ứng Mực & Túm'
                    : 'Đăng nhập Discord để sử dụng Kho đồ Sakuga'
                }
                className={`px-3 py-1.5 rounded-xl border-2 text-xs font-extrabold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                  canOpenInventory
                    ? 'border-[#1d1a4a] bg-[#f4f2fc] hover:bg-[#e8e3ff] text-[#1d1a4a] cursor-pointer'
                    : 'border-[#c9c5eb] bg-[#f8f7fd] text-[#9b96c4] cursor-not-allowed'
                }`}
              >
                <Backpack className="w-3.5 h-3.5 text-[#5a4fd8]" />
                Kho đồ
              </button>
            )}

            <button
              type="button"
              onClick={handleCopyCode}
              className="px-3 py-1.5 rounded-xl border-2 border-[#1d1a4a] bg-[#f6f4fe] hover:bg-[#ebe7fd] font-num text-xs font-black text-[#1d1a4a] inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
              title="Sao chép mã mời"
            >
              <span>#{roomSession.code}</span>
              {copiedCode ? <Check className="w-3.5 h-3.5 text-[#10b981]" /> : <Copy className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>

        <div className="p-5 md:p-6 overflow-y-auto sk-scroll flex-1 space-y-5">
          {isSpectator && (
            <div className="p-3.5 rounded-xl border-2 border-[#5a4fd8] bg-[#f4f2fc] flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 space-y-0.5">
                <div className="text-xs font-black text-[#1d1a4a] flex items-center gap-1.5">
                  <Eye className="w-4 h-4 text-[#5a4fd8] shrink-0" />
                  <span>Chế độ Khán giả (Không chiếm chỗ chơi)</span>
                </div>
                <div className="text-[11px] font-semibold text-[#5a5588]">
                  Bạn có thể theo dõi phòng chờ và chuyển góc nhìn từng người chơi khi trận bắt đầu.
                </div>
              </div>
              {canPromoteToPlayer && (
                <SakugaButton variant="secondary" onClick={onJoinAsPlayer}>
                  Vào vị trí chơi
                </SakugaButton>
              )}
            </div>
          )}

          {/* Room Settings: Capacity & Simple Toggles */}
          <div className="sk-panel-soft p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <div className="text-sm font-extrabold text-[#1d1a4a]">Sức chứa Phòng (Tối đa)</div>
                <div className="text-xs font-semibold text-[#756fa6]">
                  {roomSession.isHost
                    ? 'Quyết định số đáp án qua tầng và thời gian tầng'
                    : `Tối đa ${roomConfig.maxPlayers} người`}
                </div>
              </div>
              {roomSession.isHost ? (
                <SakugaSlider
                  label="Số người tối đa"
                  value={roomConfig.maxPlayers}
                  min={Math.max(DEFAULT_GAME_CONFIG.minPlayers, players.length)}
                  max={DEFAULT_GAME_CONFIG.maxPlayersLimit}
                  step={1}
                  unit="N"
                  onChange={handleMaxPlayersChange}
                />
              ) : (
                <span className="font-num text-base font-black text-[#1d1a4a]">
                  {players.length} / {roomConfig.maxPlayers}
                </span>
              )}
            </div>

            <div className="pt-3 border-t border-[#ddd8f5] flex flex-wrap items-center justify-between gap-4">
              {!roomSession.isRanked && (
                <SakugaToggle
                  checked={!roomSession.isPublic}
                  label="Phòng riêng tư"
                  disabled={!roomSession.isHost}
                  onChange={(isPrivate) => onChangePrivacy(!isPrivate)}
                />
              )}

              <SakugaToggle
                checked={roomConfig.powerUpsEnabled}
                label="Power Ups Enable"
                disabled={!roomSession.isHost}
                onChange={(enabled) =>
                  onChangeConfig({ ...roomConfig, powerUpsEnabled: enabled })
                }
              />
            </div>
          </div>

          {/* Connected Real Climber Roster + Host Moderation Controls */}
          <div>
            <div className="flex items-center justify-between mb-2.5 gap-2">
              <h3 className="font-display text-base font-extrabold text-[#1d1a4a]">
                Người chơi trong phòng ({players.length} / {roomConfig.maxPlayers})
                {spectatorCount > 0 && (
                  <span className="font-sans text-xs font-bold text-[#5a4fd8] ml-2">
                    · {spectatorCount} khán giả
                  </span>
                )}
              </h3>
              {roomSession.isHost && players.length > 1 && (
                <span className="text-[11px] font-bold text-[#756fa6]">
                  Tắt tiếng · Ẩn skin · Mời ra
                </span>
              )}
            </div>

            <div className="space-y-2">
              {players.map((p) => {
                const isYou = p.id === localPlayerId;
                const guestTag = p.isGuest ? ' · Khách' : '';
                const roleLabel = isYou
                  ? roomSession.isHost
                    ? `Bạn · Chủ phòng${guestTag}`
                    : `Bạn${guestTag}`
                  : p.id === roomSession.hostId
                  ? `Chủ phòng${guestTag}`
                  : p.isGuest
                  ? 'Khách'
                  : 'Người leo';
                const tier = !p.isGuest && typeof p.elo === 'number' ? getRankTier(p.elo) : null;
                const canModerate = roomSession.isHost && p.id !== roomSession.hostId;

                return (
                  <div
                    key={p.id}
                    className={`flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-xl border-2 bg-white ${
                      isYou ? 'border-[#ff5fa8]' : 'border-[#1d1a4a]'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className="w-3.5 h-3.5 rounded-full border-2 border-[#1d1a4a] shrink-0"
                        style={{ backgroundColor: p.skinCensored ? '#ffffff' : p.color }}
                      />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-sm font-extrabold text-[#1d1a4a] truncate">
                            {p.name}
                          </span>
                          <span className="text-xs font-bold text-[#756fa6] whitespace-nowrap">
                            · {roleLabel}
                          </span>
                        </div>
                        {!p.isGuest && (p.equippedInkId || p.equippedGrabId) && (
                          <div className="text-[10px] font-bold text-[#5a4fd8] truncate">
                            Mực: {getCosmeticById(p.equippedInkId)?.shortLabel ?? 'Cổ Điển'} · Túm:{' '}
                            {getCosmeticById(p.equippedGrabId)?.shortLabel ?? 'Cổ Điển'}
                          </div>
                        )}
                        {(p.muted || p.skinCensored) && (
                          <div className="text-[11px] font-bold text-[#c81e5a]">
                            {[
                              p.muted ? 'Đang tắt tiếng' : null,
                              p.skinCensored ? 'Skin trắng' : null,
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {tier && typeof p.elo === 'number' && (
                        <span
                          className="px-2 py-0.5 rounded-md border-2 text-[11px] font-black whitespace-nowrap shrink-0"
                          style={{
                            backgroundColor: tier.badgeBg,
                            color: tier.badgeText,
                            borderColor: tier.borderColor,
                          }}
                        >
                          {tier.label} · {p.elo}
                        </span>
                      )}

                      {canModerate && (
                        <>
                          <button
                            type="button"
                            onClick={() => onToggleMutePlayer(p.id)}
                            aria-label={p.muted ? `Mở tiếng ${p.name}` : `Tắt tiếng ${p.name}`}
                            title={p.muted ? 'Mở tiếng chat' : 'Tắt tiếng chat'}
                            className={`w-8 h-8 rounded-lg border-2 border-[#1d1a4a] flex items-center justify-center cursor-pointer transition-colors shrink-0 ${
                              p.muted
                                ? 'bg-[#ffe4ef] text-[#c81e5a]'
                                : 'bg-white hover:bg-[#f2f0fa] text-[#1d1a4a]'
                            }`}
                          >
                            {p.muted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                          </button>

                          <button
                            type="button"
                            onClick={() => onToggleCensorSkin(p.id)}
                            aria-label={
                              p.skinCensored
                                ? `Khôi phục skin ${p.name}`
                                : `Ẩn skin trắng ${p.name}`
                            }
                            title={
                              p.skinCensored
                                ? 'Khôi phục skin gốc'
                                : 'Ẩn skin (biến thành trắng suốt trận)'
                            }
                            className={`w-8 h-8 rounded-lg border-2 border-[#1d1a4a] flex items-center justify-center cursor-pointer transition-colors shrink-0 ${
                              p.skinCensored
                                ? 'bg-[#fef08a] text-[#451a03]'
                                : 'bg-white hover:bg-[#f2f0fa] text-[#1d1a4a]'
                            }`}
                          >
                            {p.skinCensored ? (
                              <EyeOff className="w-3.5 h-3.5" />
                            ) : (
                              <Eye className="w-3.5 h-3.5" />
                            )}
                          </button>

                          <button
                            type="button"
                            onClick={() => onKickPlayer(p.id)}
                            aria-label={`Mời ${p.name} ra khỏi phòng`}
                            title="Mời ra khỏi phòng"
                            className="w-8 h-8 rounded-lg border-2 border-[#1d1a4a] bg-white hover:bg-[#ffe4ef] text-[#c81e5a] flex items-center justify-center cursor-pointer transition-colors shrink-0"
                          >
                            <UserX className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}

              {players.length < DEFAULT_GAME_CONFIG.minPlayers && (
                <div className="p-3 rounded-xl border-2 border-dashed border-[#b8b3ff] bg-[#f8f7ff] text-xs font-bold text-[#5a4fd8]">
                  {roomSession.isRanked ? (
                    'Đang chờ người chơi xếp hạng khác ghép vào phòng...'
                  ) : (
                    <>
                      Đang chờ người chơi khác tham gia... Chia sẻ mã{' '}
                      <span className="font-num font-black text-[#1d1a4a]">#{roomSession.code}</span>{' '}
                      để mời bạn bè vào phòng!
                    </>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Lobby Chat */}
          <div className="sk-panel-soft p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-sm font-extrabold text-[#1d1a4a]">
                <MessageSquare className="w-4 h-4 text-[#5a4fd8]" />
                <span>Chat Phòng Chờ</span>
              </div>
              {isLocallyMuted && (
                <span className="text-[11px] font-bold text-[#c81e5a]">
                  Đang bị tắt tiếng
                </span>
              )}
            </div>

            <div
              ref={chatScrollRef}
              className="h-36 overflow-y-auto sk-scroll rounded-xl border-2 border-[#1d1a4a] bg-white px-3 py-2 space-y-1.5"
            >
              {lobbyMessages.length === 0 ? (
                <div className="h-full flex items-center justify-center text-xs font-semibold text-[#8580b0]">
                  Chưa có tin nhắn. Chào mọi người trước khi leo tháp!
                </div>
              ) : (
                lobbyMessages.map((m) =>
                  m.system ? (
                    <div
                      key={m.id}
                      className="text-[11px] font-bold italic text-[#756fa6] leading-snug"
                    >
                      {m.text}
                    </div>
                  ) : (
                    <div key={m.id} className="text-xs leading-snug break-words">
                      <span
                        className="inline-block w-2 h-2 rounded-full border border-[#1d1a4a] mr-1.5 align-middle"
                        style={{ backgroundColor: m.senderColor }}
                      />
                      <span className="font-black text-[#1d1a4a] mr-1.5">{m.senderName}:</span>
                      <span className="font-semibold text-[#312b6b]">{m.text}</span>
                    </div>
                  ),
                )
              )}
            </div>

            <form onSubmit={handleChatSubmit} className="flex items-center gap-2">
              <input
                type="text"
                value={chatInput}
                disabled={isSpectator || isLocallyMuted}
                maxLength={180}
                onChange={(e) => setChatInput(e.target.value)}
                placeholder={
                  isSpectator
                    ? 'Khán giả chỉ xem phòng chờ...'
                    : isLocallyMuted
                    ? 'Bạn đang bị chủ phòng tắt tiếng...'
                    : 'Nhắn tin trong phòng chờ...'
                }
                aria-label="Tin nhắn phòng chờ"
                className="flex-1 min-w-0 px-3 py-2 rounded-xl border-2 border-[#1d1a4a] bg-white text-xs font-semibold text-[#1d1a4a] placeholder:text-[#8580b0] outline-none focus-visible:outline-[2.5px] focus-visible:outline-[#ff5fa8] disabled:bg-[#f2f0fa] disabled:opacity-70"
              />
              <button
                type="submit"
                disabled={isSpectator || isLocallyMuted || !chatInput.trim()}
                aria-label="Gửi tin nhắn"
                className="px-3 py-2 rounded-xl border-2 border-[#1d1a4a] bg-[#8f8df7] hover:bg-[#7b78f2] text-white text-xs font-extrabold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                <Send className="w-3.5 h-3.5" />
                Gửi
              </button>
            </form>
          </div>

          {/* Question Packs */}
          <div className="sk-panel-soft p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="text-sm font-extrabold text-[#1d1a4a]">Gói Câu Hỏi</div>
              <span className="text-[11px] font-bold text-[#756fa6]">
                {roomSession.isHost ? 'Chọn một hoặc nhiều gói' : 'Chủ phòng thiết lập'}
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {QUESTION_PACKS.map((pack) => {
                const checked = roomConfig.questionPacks.includes(pack.id);
                const disableUncheck =
                  !roomSession.isHost || (checked && roomConfig.questionPacks.length <= 1);
                return (
                  <div
                    key={pack.id}
                    className={`p-3 rounded-xl border-2 transition-colors ${
                      checked
                        ? 'border-[#1d1a4a] bg-white'
                        : 'border-[#d8d3f2] bg-[#f7f5fe]'
                    }`}
                  >
                    <SakugaCheckbox
                      checked={checked}
                      disabled={disableUncheck}
                      onChange={(nextChecked) => handleTogglePack(pack.id, nextChecked)}
                    >
                      <div className="leading-tight">
                        <div className="text-sm font-extrabold text-[#1d1a4a]">{pack.label}</div>
                        <div className="text-xs font-semibold text-[#756fa6] mt-0.5">
                          {pack.description}
                        </div>
                      </div>
                    </SakugaCheckbox>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        <div className="px-6 py-4 border-t-2 border-[#e6e2fa] bg-[#faf9ff] flex items-center justify-between gap-4">
          <div className="text-xs font-bold text-[#756fa6]">
            {isSpectator
              ? `Đang xem phòng chờ · Chờ ${roomSession.hostName} bắt đầu trận đấu...`
              : roomSession.isHost
              ? players.length < DEFAULT_GAME_CONFIG.minPlayers
                ? `Cần tối thiểu ${DEFAULT_GAME_CONFIG.minPlayers} người chơi thật`
                : 'Sẵn sàng bắt đầu trận đấu!'
              : `Đang chờ ${roomSession.hostName} bắt đầu...`}
          </div>
          {roomSession.isHost && !isSpectator && (
            <SakugaPrimaryButton disabled={!canStart} onClick={onStartMatch}>
              Bắt Đầu Leo Tháp
            </SakugaPrimaryButton>
          )}
        </div>
      </div>

      {/* Lobby Sakuga Toast */}
      <div className="fixed left-5 bottom-6 z-20 pointer-events-none">
        <SakugaToast ref={toastRef} duration={2.8} />
      </div>

      {/* Lobby Menu Overlay (toggled with Esc or Menu button) */}
      {showLobbyMenu && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Menu"
          className="fixed inset-0 z-30 sk-dialog-backdrop sk-backdrop-enter pointer-events-auto flex items-center justify-center p-4"
          onClick={() => setShowLobbyMenu(false)}
        >
          <div
            className="sk-panel sk-hud-enter p-6 max-w-sm w-full text-center space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div>
              <h3 className="font-display text-xl font-black italic text-[#1d1a4a]">
                Menu
              </h3>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-2.5">
              {onToggleMute && (
                <button
                  type="button"
                  onClick={onToggleMute}
                  className="px-3 py-2 rounded-xl border-2 border-[#1d1a4a] bg-[#f4f2fc] hover:bg-[#e8e3ff] text-xs font-extrabold text-[#1d1a4a] inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {muted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                  {muted ? 'Bật âm thanh' : 'Tắt âm thanh'}
                </button>
              )}
              {onOpenInventory && canOpenInventory && (
                <button
                  type="button"
                  onClick={() => {
                    setShowLobbyMenu(false);
                    onOpenInventory();
                  }}
                  className="px-3 py-2 rounded-xl border-2 border-[#1d1a4a] bg-[#f4f2fc] hover:bg-[#e8e3ff] text-xs font-extrabold text-[#1d1a4a] inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Backpack className="w-3.5 h-3.5 text-[#5a4fd8]" />
                  Kho đồ
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
              <SakugaButton variant="secondary" onClick={() => setShowLobbyMenu(false)}>
                Tiếp tục (Esc)
              </SakugaButton>
              <SakugaButton onClick={onBackHome}>Rời phòng</SakugaButton>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

