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
  const [inkHit, setInkHit] = useState(true);
  const inkTimerRef = useRef<number | null>(null);
  const grabBannerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setPreviewInkId(profile.equippedInkId);
    setPreviewGrabId(profile.equippedGrabId);
    setInkHit(true);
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

  useEffect(
    () => () => {
      if (inkTimerRef.current !== null) window.clearTimeout(inkTimerRef.current);
    },
    [],
  );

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

  const grabStyle = getGrab2dStyle(previewGrabId);

  const handlePreviewTrigger = () => {
    if (activeTab === 'ink') {
      // replay the hit: the cover comes off, then goes back on with the style's impact effect
      if (inkTimerRef.current !== null) window.clearTimeout(inkTimerRef.current);
      setInkHit(false);
      inkTimerRef.current = window.setTimeout(() => setInkHit(true), 350);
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
            <h2 className="font-display text-lg font-black italic text-[#1d1a4a] leading-tight truncate">
              Kho Đồ Sakuga
            </h2>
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
              className={`px-3.5 py-2 rounded-xl border-2 border-[#1d1a4a] text-xs font-extrabold flex items-center gap-1.5 cursor-pointer transition-all ${activeTab === 'ink'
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
              className={`px-3.5 py-2 rounded-xl border-2 border-[#1d1a4a] text-xs font-extrabold flex items-center gap-1.5 cursor-pointer transition-all ${activeTab === 'grab'
                  ? 'bg-[#ff5fa8] text-white shadow-[3px_4px_0_#1d1a4a]'
                  : 'bg-[#f4f2fc] text-[#1d1a4a] hover:bg-[#eae6fb]'
                }`}
            >
              <Swords className="w-3.5 h-3.5" />
              Hiệu Ứng Túm ({getCosmeticsBySlot('grab').length})
            </button>
          </div>

          {!profile.isAuthenticated && (
            <div className="text-[11px] font-bold text-[#756fa6]">Yêu cầu đăng nhập Discord</div>
          )}
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto sk-scroll space-y-4">
          {error && (
            <div className="px-3.5 py-2 rounded-xl border-2 border-[#ff2b6b] bg-[#fff0f6] text-xs font-extrabold text-[#c81e5a]">
              {error}
            </div>
          )}

          {/* Live Preview */}
          <div className="sk-panel-soft p-4 flex flex-wrap items-center gap-3">
            <div className="flex-1 min-w-[220px]">
              {activeTab === 'ink' ? (
                <SakugaInput
                  value={previewText}
                  inkStyleId={previewInkId}
                  inkedRemaining={inkHit ? 6 : 0}
                  showTimer={false}
                  label="Đáp án"
                  placeholder="Gõ thử..."
                  onChange={setPreviewText}
                  style={{ '--sk-input-width': '100%' } as React.CSSProperties}
                />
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
            </div>

            <SakugaButton variant="secondary" onClick={handlePreviewTrigger}>
              <span className="inline-flex items-center gap-1.5 text-xs">
                <Sparkles className="w-3.5 h-3.5 text-[#ff5fa8]" />
                Phát lại
              </span>
            </SakugaButton>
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
                  className={`p-3.5 rounded-xl border-[2.6px] cursor-pointer transition-all flex flex-col justify-between gap-3 ${isSelected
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

                  <div className="flex items-center justify-end pt-1 border-t border-[#ece9fa]">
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