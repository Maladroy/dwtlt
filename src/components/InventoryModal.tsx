import React, { useEffect, useRef, useState } from 'react';
import { Backpack, Check, Sparkles, Swords, Droplets, X } from 'lucide-react';
import {
  COSMETIC_CATALOG,
  CosmeticCatalogItem,
  CosmeticItemId,
  CosmeticSlot,
  getCosmeticsBySlot,
  GrabItemId,
  InkItemId,
} from '../config/cosmetics';
import { UserProfile } from '../data/multiplayerService';
import { getGrab2dStyle, triggerGrab2dEffect } from '../vfx/grabEffects2d';
import { getInk2dEffect, SakugaCensorField } from '../vfx/inkEffects2d';
import { SakugaButton, SakugaInput } from './SakugaBridge';

interface InventoryModalProps {
  open: boolean;
  profile: UserProfile;
  busyItemId: CosmeticItemId | null;
  error: string | null;
  onEquip: (slot: CosmeticSlot, itemId: CosmeticItemId) => void;
  onClose: () => void;
}

export const InventoryModal: React.FC<InventoryModalProps> = ({
  open,
  profile,
  busyItemId,
  error,
  onEquip,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<CosmeticSlot>('ink');
  const [previewInkId, setPreviewInkId] = useState<InkItemId>(profile.equippedInkId);
  const [previewGrabId, setPreviewGrabId] = useState<GrabItemId>(profile.equippedGrabId);
  const [previewText, setPreviewText] = useState('Tháp Lạng Sơn');
  const inkPreviewWrapRef = useRef<HTMLDivElement>(null);
  const grabBannerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setPreviewInkId(profile.equippedInkId);
    setPreviewGrabId(profile.equippedGrabId);
  }, [open, profile.equippedInkId, profile.equippedGrabId]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', handleKeyDown, { capture: true });
  }, [open, onClose]);

  if (!open) return null;

  const ownedSet = new Set<string>(
    profile.inventoryItems && profile.inventoryItems.length > 0
      ? profile.inventoryItems
      : COSMETIC_CATALOG.map((c) => c.id),
  );

  const slotItems = getCosmeticsBySlot(activeTab);
  const selectedId = activeTab === 'ink' ? previewInkId : previewGrabId;
  const selectedItem: CosmeticCatalogItem =
    slotItems.find((i) => i.id === selectedId) ?? slotItems[0];

  const inkEffect = getInk2dEffect(previewInkId);
  const grabStyle = getGrab2dStyle(previewGrabId);

  const handlePreviewTrigger = () => {
    if (activeTab === 'ink') {
      const targetEl =
        inkPreviewWrapRef.current?.querySelector('sakuga-censor') ??
        inkPreviewWrapRef.current;
      inkEffect.triggerImpact2d(targetEl);
    } else {
      triggerGrab2dEffect(previewGrabId, grabBannerRef.current);
    }
  };

  const handleSelectItem = (item: CosmeticCatalogItem) => {
    if (item.slot === 'ink') {
      setPreviewInkId(item.id as InkItemId);
    } else {
      setPreviewGrabId(item.id as GrabItemId);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Kho Đồ Sakuga"
      className="fixed inset-0 z-50 pointer-events-auto sk-dialog-backdrop sk-backdrop-enter flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="sk-panel sk-hud-enter w-full max-w-[760px] max-h-[90vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b-[2.6px] border-[#1d1a4a] bg-[#faf9ff] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl border-2 border-[#1d1a4a] bg-[#8f8df7] text-white flex items-center justify-center shrink-0">
              <Backpack className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="font-display text-lg font-black italic text-[#1d1a4a] leading-tight truncate">
                Kho Đồ Sakuga
              </h2>
              <div className="text-[11px] font-bold text-[#756fa6] truncate">
                Tài khoản Discord: {profile.username} · Mực chỉ che mục tiêu bị trúng đòn
              </div>
            </div>
          </div>

          <button
            type="button"
            aria-label="Đóng kho đồ"
            onClick={onClose}
            className="w-9 h-9 rounded-xl border-2 border-[#1d1a4a] bg-white hover:bg-[#ffe4ef] text-[#1d1a4a] flex items-center justify-center cursor-pointer shrink-0 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Slot Tabs */}
        <div className="px-5 pt-3.5 pb-2.5 border-b border-[#e5e2f7] flex flex-wrap items-center justify-between gap-2 bg-white">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setActiveTab('ink')}
              className={`px-3.5 py-2 rounded-xl border-2 border-[#1d1a4a] text-xs font-extrabold flex items-center gap-1.5 cursor-pointer transition-all ${
                activeTab === 'ink'
                  ? 'bg-[#8f8df7] text-white shadow-[3px_4px_0_#1d1a4a]'
                  : 'bg-[#f4f2fc] text-[#1d1a4a] hover:bg-[#eae6fb]'
              }`}
            >
              <Droplets className="w-3.5 h-3.5" />
              Hiệu Ứng Mực ({getCosmeticsBySlot('ink').length})
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('grab')}
              className={`px-3.5 py-2 rounded-xl border-2 border-[#1d1a4a] text-xs font-extrabold flex items-center gap-1.5 cursor-pointer transition-all ${
                activeTab === 'grab'
                  ? 'bg-[#ff5fa8] text-white shadow-[3px_4px_0_#1d1a4a]'
                  : 'bg-[#f4f2fc] text-[#1d1a4a] hover:bg-[#eae6fb]'
              }`}
            >
              <Swords className="w-3.5 h-3.5" />
              Hiệu Ứng Túm ({getCosmeticsBySlot('grab').length})
            </button>
          </div>

          <div className="text-[11px] font-bold text-[#756fa6]">
            {profile.isAuthenticated
              ? 'Đã đồng bộ lưu trữ PostgreSQL'
              : 'Yêu cầu đăng nhập Discord'}
          </div>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto sk-scroll space-y-4">
          {error && (
            <div className="px-3.5 py-2 rounded-xl border-2 border-[#ff2b6b] bg-[#fff0f6] text-xs font-extrabold text-[#c81e5a]">
              {error}
            </div>
          )}

          {/* Live Interactive Preview */}
          <div className="sk-panel-soft p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-[11px] font-extrabold uppercase tracking-wide text-[#5a4fd8]">
                  Xem trước trực tiếp · {selectedItem.name}
                </div>
                <div className="text-xs font-semibold text-[#5a5588]">
                  {selectedItem.description}
                </div>
              </div>
              <SakugaButton variant="secondary" onClick={handlePreviewTrigger}>
                <span className="inline-flex items-center gap-1.5 text-xs">
                  <Sparkles className="w-3.5 h-3.5 text-[#ff5fa8]" />
                  {activeTab === 'ink' ? 'Thử hiệu ứng Mực' : 'Thử hiệu ứng Túm'}
                </span>
              </SakugaButton>
            </div>

            {activeTab === 'ink' ? (
              <div ref={inkPreviewWrapRef} className="space-y-2">
                {inkEffect.mode === 'censor' && inkEffect.cover ? (
                  <SakugaCensorField
                    value={previewText}
                    cover={inkEffect.cover}
                    peek="toggle"
                    revealed={false}
                    inkedRemaining={6}
                    badgeBg={inkEffect.badgeBg}
                    badgeText={inkEffect.badgeText}
                    label="Ô đáp án của mục tiêu"
                    placeholder="Gõ thử để xem lớp che sakuga..."
                    onChange={setPreviewText}
                    style={{ '--sk-input-width': '100%' } as React.CSSProperties}
                  />
                ) : (
                  <SakugaInput
                    value={previewText}
                    inkStyleId="ink_classic"
                    inkedRemaining={6}
                    label="Ô đáp án của mục tiêu"
                    placeholder="Gõ thử..."
                    onChange={setPreviewText}
                    style={{ '--sk-input-width': '100%' } as React.CSSProperties}
                  />
                )}
                <div className="text-[11px] font-semibold text-[#756fa6]">
                  {inkEffect.mode === 'censor'
                    ? 'Trong trận, mục tiêu bị khóa chế độ không hé mắt (peek="none"); bạn có thể nhấn nút mắt ở đây để kiểm tra chữ.'
                    : 'Mực cổ điển phủ bọt màu trực tiếp lên ô nhập của mục tiêu bị trúng đòn.'}
                </div>
              </div>
            ) : (
              <div
                ref={grabBannerRef}
                className={`px-4 py-3 rounded-xl border-[2.6px] ${grabStyle.borderClass} ${grabStyle.bgClass} shadow-[4px_5px_0_#b8b3ff] flex flex-wrap items-center justify-between gap-2`}
              >
                <div className="min-w-0">
                  <div className={`text-xs font-black ${grabStyle.accentTextClass}`}>
                    {grabStyle.activeBannerPrefix}: {profile.username} → Mục Tiêu
                  </div>
                  <div className="text-xs font-bold text-[#1d1a4a]">
                    {grabStyle.activeActionText}
                  </div>
                </div>
                <span
                  className="px-2.5 py-1 rounded-lg border-2 border-[#1d1a4a] text-[11px] font-black text-white shrink-0"
                  style={{ backgroundColor: grabStyle.accentHex }}
                >
                  {selectedItem.shortLabel}
                </span>
              </div>
            )}

            {selectedItem.todo3dNote && (
              <div className="text-[11px] font-bold text-[#6c66a3] border-t border-[#e0dcf8] pt-2">
                Hồ sơ 3D ({selectedItem.anim3dPreset}): {selectedItem.todo3dNote}
              </div>
            )}
          </div>

          {/* Item Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {slotItems.map((item) => {
              const owned = ownedSet.has(item.id);
              const isEquipped =
                item.slot === 'ink'
                  ? profile.equippedInkId === item.id
                  : profile.equippedGrabId === item.id;
              const isSelected = selectedId === item.id;
              const isBusy = busyItemId === item.id;

              return (
                <div
                  key={item.id}
                  onClick={() => handleSelectItem(item)}
                  className={`p-3.5 rounded-xl border-[2.6px] cursor-pointer transition-all flex flex-col justify-between gap-3 ${
                    isSelected
                      ? 'border-[#1d1a4a] bg-[#f6f4fe] shadow-[4px_5px_0_#8f8df7]'
                      : 'border-[#c9c5eb] bg-white hover:border-[#1d1a4a]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <span
                        className="w-7 h-7 rounded-lg border-2 border-[#1d1a4a] shrink-0 mt-0.5"
                        style={{ backgroundColor: item.accentColor }}
                      />
                      <div className="min-w-0">
                        <div className="text-sm font-black text-[#1d1a4a] leading-tight">
                          {item.name}
                        </div>
                        <div className="text-[11px] font-semibold text-[#756fa6] mt-0.5 line-clamp-2">
                          {item.description}
                        </div>
                      </div>
                    </div>
                    {isEquipped && (
                      <span className="px-2 py-0.5 rounded-md border border-[#1d1a4a] bg-[#dcfce7] text-[#166534] text-[10px] font-black whitespace-nowrap shrink-0 inline-flex items-center gap-1">
                        <Check className="w-3 h-3" />
                        Đang dùng
                      </span>
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-1 border-t border-[#ece9fa]">
                    <span className="font-num text-[10px] font-bold text-[#756fa6]">
                      {item.vfx2dPreset}
                    </span>

                    <div onClick={(e) => e.stopPropagation()}>
                      <SakugaButton
                        variant={isEquipped ? 'secondary' : 'primary'}
                        disabled={!profile.isAuthenticated || !owned || isEquipped || isBusy}
                        onClick={() => onEquip(item.slot, item.id)}
                      >
                        <span className="text-xs">
                          {isBusy
                            ? 'Đang lưu...'
                            : isEquipped
                            ? 'Đang trang bị'
                            : owned
                            ? 'Trang bị'
                            : 'Chưa sở hữu'}
                        </span>
                      </SakugaButton>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
