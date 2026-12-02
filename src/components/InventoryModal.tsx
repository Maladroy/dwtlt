import React, { useEffect, useRef, useState } from 'react';
import { Backpack, Check, CookingPot, Fan, FlaskConical, Gem, Grip, Hammer, HandFist, HatGlasses, Paintbrush, Shirt, X } from 'lucide-react';
import { COSMETIC_CATALOG, getCosmeticById, LOADOUT_KEY_BY_SLOT, type CosmeticItemId, type CosmeticSlot } from '../config/cosmetics';
import type { UserProfile } from '../data/multiplayerService';
import { SakugaButton } from './SakugaBridge';

const ITEM_ICONS = {
  neon_ink_bottle: FlaskConical, steam_kettle: CookingPot, black_marker: Paintbrush,
  manga_sheet: Grip, mosaic_tile: Grip, boxing_gloves: HandFist, wind_fan: Fan,
  shock_hammer: Hammer, mirror_charm: Gem, jade_coat: Shirt, amber_cap: HatGlasses,
} satisfies Record<CosmeticItemId, typeof Shirt>;

interface InventoryModalProps {
  open: boolean;
  profile: UserProfile;
  loading: boolean;
  busyItemId: CosmeticItemId | null;
  error: string | null;
  onEquip: (itemId: CosmeticItemId) => void;
  onClose: () => void;
}

export const InventoryModal: React.FC<InventoryModalProps> = ({ open, profile, loading, busyItemId, error, onEquip, onClose }) => {
  const [selectedId, setSelectedId] = useState<CosmeticItemId | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const previousFocus = document.activeElement;
    closeRef.current?.focus();
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', handleKeyDown, { capture: true });
    return () => {
      window.removeEventListener('keydown', handleKeyDown, { capture: true });
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
    };
  }, [open, onClose]);

  if (!open || !profile.isAuthenticated) return null;

  const ownedIds = new Set(profile.inventoryItems.map(({ id }) => id));
  const items = COSMETIC_CATALOG.filter((item) => ownedIds.has(item.id));
  const selected = getCosmeticById(items.find((item) => item.id === selectedId)?.id ?? items[0]?.id);
  const isEquipped = (item: { id: CosmeticItemId; slot: CosmeticSlot }) => profile[LOADOUT_KEY_BY_SLOT[item.slot]] === item.id;
  const skill = selected?.slot === 'torso'
    ? selected.benefit.ink && 'Ném mực'
    : selected?.benefit.grab && 'Túm';

  return (
    <div className="fixed inset-0 z-50 pointer-events-auto sk-dialog-backdrop sk-backdrop-enter flex items-center justify-center p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="inventory-title"
        className="sk-panel sk-hud-enter w-full max-w-[640px] max-h-[90dvh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key !== 'Tab') return;
          const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
          const first = buttons[0];
          const last = buttons.at(-1);
          if (e.shiftKey ? document.activeElement === first : document.activeElement === last) {
            e.preventDefault();
            (e.shiftKey ? last : first)?.focus();
          }
        }}
      >
        <div className="px-4 py-3 border-b-2 border-[#1d1a4a] bg-[#faf9ff] flex items-center justify-between gap-3">
          <h2 id="inventory-title" className="flex items-center gap-2 font-display text-lg font-black text-[#1d1a4a]">
            <Backpack aria-hidden="true" className="size-5 text-[#5a4fd8]" /> Kho đồ
          </h2>
          <button ref={closeRef} type="button" aria-label="Đóng kho đồ" onClick={onClose} className="grid size-9 place-items-center rounded-xl border-2 border-[#1d1a4a] bg-white hover:bg-[#ffe4ef] text-[#1d1a4a] cursor-pointer">
            <X aria-hidden="true" className="size-4" />
          </button>
        </div>

        <div className="p-4 overflow-y-auto sk-scroll" aria-busy={loading}>
          {error && <p role="alert" className="mb-3 text-sm font-bold text-[#c81e5a]">{error}</p>}
          {loading ? (
            <p role="status" className="text-sm font-bold text-[#756fa6]">Đang tải kho đồ…</p>
          ) : !selected ? (
            !error && <p className="text-sm font-bold text-[#756fa6]">Kho đồ trống. Hoàn thành thành tựu để nhận vật phẩm.</p>
          ) : (
            <div className="grid items-start gap-4 sm:grid-cols-[1fr_minmax(0,1fr)]">
              <div aria-label="Vật phẩm sở hữu" role="group" className="grid grid-cols-4 gap-2">
                {items.map((item) => {
                  const Icon = ITEM_ICONS[item.id];
                  const equipped = isEquipped(item);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-label={equipped ? `${item.name} (Đang dùng)` : item.name}
                      aria-pressed={selected.id === item.id}
                      aria-controls="inventory-details"
                      title={item.name}
                      onClick={() => setSelectedId(item.id)}
                      className={`relative grid aspect-square min-w-0 place-items-center rounded-xl border-2 cursor-pointer transition-colors ${selected.id === item.id ? 'border-[#1d1a4a] bg-[#edeaff] shadow-[2px_2px_0_#8f8df7]' : 'border-[#dad6f4] bg-white hover:border-[#8f8df7]'}`}
                    >
                      <Icon aria-hidden="true" className="size-1/2 max-w-8" style={{ color: item.accentColor }} />
                      {equipped && <Check aria-hidden="true" className="absolute right-1 top-1 size-3.5 text-[#166534]" />}
                    </button>
                  );
                })}
              </div>

              <section id="inventory-details" aria-labelledby="inventory-item-name" className="sk-panel-soft min-w-0 space-y-2 p-3.5">
                <h3 id="inventory-item-name" className="font-display text-base font-black text-[#1d1a4a]">{selected.name}</h3>
                <p className="text-xs font-extrabold text-[#5a4fd8]">
                  {[selected.slot === 'torso' ? 'Thân' : 'Đầu', skill, selected.benefit.mannequinHex !== undefined && 'Ngoại hình 3D'].filter(Boolean).join(' · ')}
                </p>
                <p className="text-sm font-medium text-[#1d1a4a]">{selected.description}</p>
                <SakugaButton
                  variant={isEquipped(selected) ? 'secondary' : 'primary'}
                  disabled={busyItemId !== null || isEquipped(selected)}
                  onClick={() => onEquip(selected.id)}
                >
                  {busyItemId === selected.id ? 'Đang lưu…' : isEquipped(selected) ? 'Đang dùng' : 'Trang bị'}
                </SakugaButton>
              </section>
            </div>
          )}
          {!loading && !error && Boolean(profile.achievementProgress?.length) && (
            <section aria-labelledby="inventory-achievements-title" className="mt-5 space-y-2">
              <h3 id="inventory-achievements-title" className="font-display text-base font-black text-[#1d1a4a]">Thành tựu</h3>
              <ul className="grid gap-2 sm:grid-cols-2">
                {profile.achievementProgress?.map((achievement) => (
                  <li key={achievement.id} className="sk-panel-soft space-y-1 p-3">
                    <div className="flex items-center justify-between gap-2 text-sm font-black text-[#1d1a4a]">
                      <span>{achievement.name}</span>
                      <span className="shrink-0 text-xs text-[#5a4fd8]">
                        {achievement.unlocked ? 'Đã hoàn thành' : `${achievement.progress}/${achievement.goal}`}
                      </span>
                    </div>
                    <p className="text-xs text-[#756fa6]">{achievement.description}</p>
                    <p className="text-xs font-extrabold text-[#1d1a4a]">Thưởng: {getCosmeticById(achievement.rewardItemId)?.name}</p>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>
    </div>
  );
};