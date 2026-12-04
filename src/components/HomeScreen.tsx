import React, { useEffect, useRef, useState } from 'react';
import { Backpack, Eye, LogIn, LogOut, Plus, RefreshCw, Shuffle, Trophy, Users, X } from 'lucide-react';
import type { QuestionPackOption } from '../config/gameConfig';
import {
  PublicRoomListing,
  RankedQueueStatus,
  UserProfile,
} from '../data/multiplayerService';
import { getRankTier } from '../engine/elo';
import { sanitizeRoomCode } from '../lib/authClient';
import { AvatarPainter, AvatarSide } from './AvatarPainter';
import {
  SakugaButton,
  SakugaInput,
  SakugaPrimaryButton,
  SakugaToast,
  SakugaToastHandle,
  SakugaToastVariant,
  SakugaTooltip,
} from './SakugaBridge';

interface HomeScreenProps {
  profile: UserProfile;
  authBusy: boolean;
  authError: string | null;
  homeNotice?: { id: number; text: string; variant?: SakugaToastVariant } | null;
  onDismissAuthError?: () => void;
  publicRooms: PublicRoomListing[];
  questionPacks: readonly QuestionPackOption[];
  roomsLoading: boolean;
  rankedQueue: RankedQueueStatus;
  matchmakingBusy: boolean;
  avatarSide?: AvatarSide;
  onAvatarSideChange?: (side: AvatarSide) => void;
  onUpdateProfile: (patch: Partial<Pick<UserProfile, 'username' | 'avatarDataUrl'>>) => void;
  onDiscordLogin: () => void;
  onDiscordLogout: () => void;
  onCreateRoom: (opts?: { isPrivate?: boolean }) => void;
  onJoinRandomRoom: () => void;
  onJoinRankedQueue: () => void;
  onCancelRankedQueue: () => void;
  onJoinPublicRoom: (listing: PublicRoomListing, opts?: { spectate?: boolean }) => void;
  onJoinRoomByCode: (code: string) => Promise<string | null>;
  onRefreshRooms: () => void;
  onOpenInventory?: () => void;
}

export const HomeScreen: React.FC<HomeScreenProps> = ({
  profile,
  authBusy,
  authError,
  homeNotice = null,
  onDismissAuthError,
  publicRooms,
  questionPacks,
  roomsLoading,
  rankedQueue,
  matchmakingBusy,
  avatarSide,
  onAvatarSideChange,
  onUpdateProfile,
  onDiscordLogin,
  onDiscordLogout,
  onCreateRoom,
  onJoinRandomRoom,
  onJoinRankedQueue,
  onCancelRankedQueue,
  onJoinPublicRoom,
  onJoinRoomByCode,
  onRefreshRooms,
  onOpenInventory,
}) => {
  const [roomCodeInput, setRoomCodeInput] = useState('');
  const [codeError, setCodeError] = useState<string | null>(null);
  const [joiningCode, setJoiningCode] = useState(false);
  const toastRef = useRef<SakugaToastHandle>(null);
  const lastNoticeKeyRef = useRef('');

  useEffect(() => {
    const msg = homeNotice?.text ?? authError;
    if (!msg) {
      lastNoticeKeyRef.current = '';
      return;
    }
    const variant: SakugaToastVariant = homeNotice?.variant ?? 'error';
    const key = homeNotice ? `n:${homeNotice.id}:${variant}` : `e:${msg}`;
    if (key === lastNoticeKeyRef.current) return;
    lastNoticeKeyRef.current = key;
    toastRef.current?.show(msg, variant);
  }, [homeNotice, authError]);

  const rankTier = getRankTier(profile.elo);
  const isWaitingRanked = rankedQueue.status === 'waiting';

  const handleJoinCodeSubmit = async () => {
    const clean = sanitizeRoomCode(roomCodeInput);
    if (clean.length < 4 || clean.length > 6) {
      setCodeError('Nhập mã phòng gồm 4–6 ký tự chữ hoặc số, không ký tự đặc biệt.');
      return;
    }
    setJoiningCode(true);
    setCodeError(null);
    const err = await onJoinRoomByCode(clean);
    setJoiningCode(false);
    if (err) setCodeError(err);
  };

  const getPackShortNames = (ids: string[]) =>
    ids
      .map((id) => questionPacks.find((q) => q.id === id)?.label ?? id)
      .join(' · ');

  return (
    <div className="fixed inset-0 z-[5] pointer-events-none flex flex-col justify-between p-4 md:p-7">
      {/* Top Bar: Brand Title + Discord Login & Rank */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="pointer-events-auto sk-panel px-5 py-3 flex items-center gap-3">
          <h1 className="font-display text-2xl font-black italic tracking-tight text-[#1d1a4a] leading-none">
            Dumb Way to Leo Tháp
          </h1>
          <SakugaTooltip
            text="Tùy chỉnh nhân vật rồi tạo phòng, vào ngẫu nhiên, hoặc leo hạng ELO bằng tài khoản Discord."
            label="Hướng dẫn"
            style={{ marginTop: 0 }}
          />
        </div>

        <div className="pointer-events-auto sk-panel-sm px-4 py-2.5 flex items-center gap-3">
          {profile.isAuthenticated ? (
            <>
              <div className="text-left leading-tight">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-extrabold text-[#1d1a4a]">{profile.username}</span>
                  <span
                    className="px-2 py-0.5 rounded-md border-2 text-[10px] font-black leading-none whitespace-nowrap"
                    style={{
                      backgroundColor: rankTier.badgeBg,
                      color: rankTier.badgeText,
                      borderColor: rankTier.borderColor,
                    }}
                  >
                    {rankTier.label} · {profile.elo} ELO
                  </span>
                </div>
              </div>
              <button
                type="button"
                disabled={authBusy}
                onClick={() => onOpenInventory?.()}
                className="px-3 py-1.5 rounded-xl border-2 border-[#1d1a4a] bg-[#f4f2fc] hover:bg-[#e8e3ff] text-xs font-extrabold text-[#1d1a4a] flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
              >
                <Backpack className="w-3.5 h-3.5 text-[#5a4fd8]" />
                Kho đồ
              </button>
              <button
                type="button"
                disabled={authBusy}
                onClick={onDiscordLogout}
                className="px-3 py-1.5 rounded-xl border-2 border-[#1d1a4a] bg-white hover:bg-[#ffe4ef] text-xs font-extrabold text-[#1d1a4a] flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
              >
                <LogOut className="w-3.5 h-3.5" />
                Đăng xuất
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled
                title="Đăng nhập Discord để mở Kho đồ Sakuga"
                className="px-3 py-1.5 rounded-xl border-2 border-[#c9c5eb] bg-[#f8f7fd] text-xs font-extrabold text-[#9b96c4] flex items-center gap-1.5 cursor-not-allowed whitespace-nowrap shrink-0"
              >
                <Backpack className="w-3.5 h-3.5" />
                Kho đồ
              </button>
              <button
                type="button"
                disabled={authBusy}
                onClick={onDiscordLogin}
                className="px-3.5 py-1.5 rounded-xl border-2 border-[#1d1a4a] bg-[#5865F2] hover:bg-[#4752C4] text-xs font-extrabold text-white flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
              >
                <LogIn className="w-3.5 h-3.5" />
                {authBusy ? 'Đang đăng nhập...' : 'Đăng nhập Discord'}
              </button>
            </>
          )}
        </div>
      </div>

      {/* Sakuga Toast Notifications (join random room, matchmaking & auth alerts) */}
      <div className="fixed left-5 bottom-6 z-20 pointer-events-none">
        <SakugaToast ref={toastRef} duration={3.2} />
      </div>

      {/* Main Home Content */}
      <div className="flex-1 min-h-0 flex items-center justify-end py-3">
        <div className="pointer-events-auto sk-panel w-full max-w-[780px] max-h-full flex flex-col overflow-hidden">
          <div className="p-5 md:p-6 overflow-y-auto sk-scroll grid grid-cols-1 md:grid-cols-[300px_1fr] gap-6">
            {/* Left Column: Climber Identity + Custom Avatar Painter */}
            <div className="space-y-4">
              <div>
                <div className="text-xs font-extrabold uppercase tracking-wide text-[#5a4fd8]">
                  Nhân vật của bạn
                </div>
                <div className="mt-2">
                  <SakugaInput
                    value={profile.username}
                    placeholder="Nhập tên hiển thị..."
                    label="Tên người chơi"
                    onChange={(name) => onUpdateProfile({ username: name.slice(0, 24) })}
                    style={{ '--sk-input-width': '100%' } as React.CSSProperties}
                  />
                </div>
              </div>

              <AvatarPainter
                value={profile.avatarDataUrl}
                side={avatarSide}
                onSideChange={onAvatarSideChange}
                onChange={(avatarDataUrl) => onUpdateProfile({ avatarDataUrl })}
              />
            </div>

            {/* Right Column: Actions, Join by Code, Public Rooms */}
            <div className="flex flex-col gap-5 min-w-0">
              {/* Quick Actions */}
              <div className="sk-panel-soft p-4 space-y-3.5">
                {/* Primary 3 matchmaking buttons next to each other */}
                <div className="flex flex-wrap items-center gap-2.5">
                  <SakugaPrimaryButton
                    stageTransition
                    disabled={matchmakingBusy || isWaitingRanked}
                    onClick={() => onCreateRoom()}
                  >
                    <span className="inline-flex items-center gap-1.5 whitespace-nowrap hover:bg-[#1d1a4a] hover:text-white transition-colors">
                      <Plus className="w-4 h-4" />
                      Tạo Phòng
                    </span>
                  </SakugaPrimaryButton>

                  <SakugaButton
                    variant="secondary"
                    stageTransition
                    disabled={matchmakingBusy || isWaitingRanked}
                    onClick={onJoinRandomRoom}
                  >
                    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                      <Shuffle className="w-4 h-4 text-[#5a4fd8]" />
                      Vào Ngẫu Nhiên
                    </span>
                  </SakugaButton>

                  <SakugaButton
                    variant="secondary"
                    stageTransition
                    disabled={matchmakingBusy || isWaitingRanked || !profile.isAuthenticated}
                    onClick={onJoinRankedQueue}
                    className={profile.isAuthenticated ? 'bg-[#fef9c3] hover:bg-[#fef08a]' : ''}
                  >
                    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                      <Trophy className="w-4 h-4 text-[#d97706]" />
                      Đấu Xếp Hạng
                    </span>
                  </SakugaButton>
                </div>

                {isWaitingRanked && (
                  <div className="p-3 rounded-xl border-2 border-[#1d1a4a] bg-[#fef9c3] flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-xs font-black text-[#1d1a4a] flex items-center gap-1.5">
                        <Trophy className="w-3.5 h-3.5 text-[#d97706] shrink-0" />
                        <span>Đang tìm trận Xếp Hạng ({rankedQueue.waitedSeconds}s)</span>
                      </div>
                      <div className="text-[11px] font-bold text-[#6b4f1d]">
                        ELO {profile.elo} · Biên độ{' '}
                        {rankedQueue.currentTolerance !== null
                          ? `±${rankedQueue.currentTolerance}`
                          : 'Mọi bậc ELO'}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={onCancelRankedQueue}
                      className="px-2.5 py-1 rounded-lg border-2 border-[#1d1a4a] bg-white hover:bg-[#ffe4ef] text-xs font-extrabold text-[#1d1a4a] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                    >
                      <X className="w-3.5 h-3.5" />
                      Hủy tìm
                    </button>
                  </div>
                )}

                <div className="pt-2.5 border-t border-[#ddd8f5]">
                  <div className="text-xs font-extrabold text-[#1d1a4a] mb-2">
                    Vào bằng Mã Phòng
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="flex-1 min-w-0">
                      <SakugaInput
                        value={roomCodeInput}
                        placeholder="Ví dụ: LANG77"
                        label="Mã mời phòng"
                        maxLength={6}
                        onChange={(val) => {
                          const stripped = val.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
                          setRoomCodeInput(stripped);
                          if (/[^A-Za-z0-9]/.test(val)) {
                            setCodeError('Mã phòng chỉ nhận chữ và số (tối đa 6 ký tự).');
                          } else if (codeError) {
                            setCodeError(null);
                          }
                        }}
                        onSubmit={handleJoinCodeSubmit}
                        style={{ '--sk-input-width': '100%' } as React.CSSProperties}
                      />
                    </div>
                    <SakugaButton
                      variant="secondary"
                      stageTransition
                      disabled={joiningCode || sanitizeRoomCode(roomCodeInput).length < 4 || isWaitingRanked}
                      onClick={handleJoinCodeSubmit}
                    >
                      {joiningCode ? 'Đang vào...' : 'Tham gia'}
                    </SakugaButton>
                  </div>
                  {codeError && (
                    <div className="text-xs font-bold text-[#ff2b6b] mt-1.5">{codeError}</div>
                  )}
                </div>
              </div>

              {/* Public Unranked Rooms List */}
              <div className="flex-1 min-h-0 flex flex-col">
                <div className="flex items-center justify-between gap-2 mb-2.5">
                  <div className="flex items-center gap-2">
                    <Users className="w-4 h-4 text-[#5a4fd8]" />
                    <h3 className="font-display text-base font-extrabold text-[#1d1a4a]">
                      Phòng Công Khai
                    </h3>
                  </div>
                  <button
                    type="button"
                    onClick={onRefreshRooms}
                    disabled={roomsLoading}
                    className="px-2.5 py-1 rounded-lg border-2 border-[#1d1a4a] bg-white hover:bg-[#f2f0fa] text-xs font-extrabold text-[#1d1a4a] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <RefreshCw className={`w-3 h-3 ${roomsLoading ? 'animate-spin' : ''}`} />
                    Làm mới
                  </button>
                </div>

                <div className="space-y-2.5 overflow-y-auto sk-scroll pr-1 max-h-[340px]">
                  {publicRooms.length === 0 ? (
                    <div className="p-4 rounded-xl border-2 border-dashed border-[#b8b3ff] bg-[#faf9ff] text-xs font-bold text-[#756fa6] text-center">
                      Chưa có phòng công khai nào đang mở. Tạo phòng mới hoặc chờ phòng xuất hiện để Vào Ngẫu Nhiên!
                    </div>
                  ) : (
                    publicRooms.map((room) => {
                      const isFull = room.climbers.length >= room.maxPlayers;
                      const isInProgress = room.status === 'in_progress';
                      const canJoinAsPlayer = room.canJoin && !isFull && !isWaitingRanked;
                      const canSpectateRoom =
                        !canJoinAsPlayer && room.canSpectate !== false && !isWaitingRanked;
                      const canInteract = canJoinAsPlayer || canSpectateRoom;
                      const buttonLabel = isFull
                        ? 'Xem (Đầy)'
                        : isInProgress
                          ? canJoinAsPlayer
                            ? 'Vào (Tầng 1)'
                            : `Xem (T${room.floor})`
                          : 'Vào phòng';
                      const spectatorMeta =
                        typeof room.spectatorCount === 'number' && room.spectatorCount > 0
                          ? ` · ${room.spectatorCount} đang xem`
                          : '';
                      return (
                        <div
                          key={room.code}
                          className="p-3.5 rounded-xl border-2 border-[#1d1a4a] bg-white flex items-center justify-between gap-3 hover:bg-[#faf9ff] transition-colors"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex items-center gap-2">
                              <span className="text-sm font-black text-[#1d1a4a] truncate">
                                {room.name}
                              </span>
                              <span className="font-num text-[11px] font-bold text-[#5a4fd8]">
                                #{room.code}
                              </span>
                            </div>
                            <div className="text-xs font-semibold text-[#756fa6] truncate">
                              Chủ phòng {room.hostName} · {room.climbers.length}/{room.maxPlayers} người leo{spectatorMeta} · {room.powerUpsEnabled ? 'Có kỹ năng' : 'Không kỹ năng'} · {getPackShortNames(room.questionPacks)}
                            </div>
                          </div>

                          <SakugaButton
                            variant="secondary"
                            stageTransition
                            disabled={!canInteract}
                            onClick={() =>
                              onJoinPublicRoom(room, { spectate: !canJoinAsPlayer })
                            }
                          >
                            <span className="inline-flex items-center gap-1 whitespace-nowrap">
                              {!canJoinAsPlayer && canSpectateRoom && (
                                <Eye className="w-3.5 h-3.5 text-[#5a4fd8]" />
                              )}
                              {buttonLabel}
                            </span>
                          </SakugaButton>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
