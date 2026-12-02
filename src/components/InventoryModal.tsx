import React, { useEffect, useRef, useState } from 'react';
import { Backpack, Check, CookingPot, Fan, Gem, Grid2X2, Grip, Hammer, HatGlasses, LockKeyhole, Paintbrush, Shirt, X } from 'lucide-react';
import { COSMETIC_CATALOG, LOADOUT_KEY_BY_SLOT, type CosmeticCatalogItem, type CosmeticItemId } from '../config/cosmetics';
import type { UserProfile } from '../data/multiplayerService';
import { SakugaButton } from './SakugaBridge';

const PREVIEW_ICONS = {
  steam: CookingPot, bar: Paintbrush, tone: Grip, mosaic: Grid2X2, wind: Fan,
  shock: Hammer, mirror: Gem, jade: Shirt, cap: HatGlasses,
} satisfies Record<CosmeticCatalogItem['preview']['icon'], typeof Shirt>;

function ItemPreview({ item, large = false }: { item: CosmeticCatalogItem; large?: boolean }) {
  const { icon, accent, swatch } = item.preview;
  const Icon = PREVIEW_ICONS[icon];
  return (
    <span aria-hidden="true" className={`grid place-items-center rounded-xl ${large ? 'h-24 w-full' : 'size-[70%]'}`}
      style={{ background: swatch ?? `${accent}19`, color: swatch ? '#1d1a4a' : accent }}>
      <Icon strokeWidth={large ? 1.65 : 2.1} className={large ? 'size-12' : 'size-[68%] max-w-8'} />
    </span>
  );
}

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
  const isEquipped = (item: CosmeticCatalogItem) => ownedIds.has(item.id) && profile[LOADOUT_KEY_BY_SLOT[item.slot]] === item.id;
  const selected = COSMETIC_CATALOG.find((item) => item.id === selectedId)
    ?? COSMETIC_CATALOG.find(isEquipped)
    ?? COSMETIC_CATALOG.find((item) => ownedIds.has(item.id))
    ?? COSMETIC_CATALOG[0];
  const selectedOwned = Boolean(selected && ownedIds.has(selected.id));
  const selectedEquipped = Boolean(selected && isEquipped(selected));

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
          ) : selected && (
            <div className="grid items-start gap-4 sm:grid-cols-[1fr_minmax(0,1fr)]">
              <div aria-label="Bộ sưu tập vật phẩm" role="group" className="grid grid-cols-4 gap-2">
                {COSMETIC_CATALOG.map((item) => {
                  const owned = ownedIds.has(item.id);
                  const equipped = isEquipped(item);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-label={equipped ? `${item.name} (Đang dùng)` : owned ? item.name : `${item.name} (Chưa mở)`}
                      aria-pressed={selected.id === item.id}
                      aria-controls="inventory-details"
                      title={item.name}
                      onClick={() => setSelectedId(item.id)}
                      className={`relative grid aspect-square min-w-0 place-items-center rounded-xl border-2 cursor-pointer transition-colors ${selected.id === item.id ? 'border-[#1d1a4a] bg-[#edeaff] shadow-[2px_2px_0_#8f8df7]' : 'border-[#dad6f4] bg-white hover:border-[#8f8df7]'}`}
                    >
                      <ItemPreview item={item} />
                      {(equipped || !owned) && (
                        <span className="absolute right-0.5 top-0.5 grid size-5 place-items-center rounded-full bg-white/90">
                          {equipped ? <Check aria-hidden="true" className="size-3.5 text-[#166534]" />
                            : <LockKeyhole aria-hidden="true" className="size-3 text-[#5c567b]" />}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              <section id="inventory-details" aria-labelledby="inventory-item-name" className="sk-panel-soft min-w-0 space-y-2 p-3.5">
                <ItemPreview item={selected} large />
                <h3 id="inventory-item-name" className="font-display text-base font-black text-[#1d1a4a]">{selected.name}</h3>
                <div className="flex flex-wrap gap-1.5 text-xs font-extrabold text-[#5348bb]">
                  <span className="rounded-full bg-[#edeaff] px-2 py-0.5">{selected.slot === 'torso' ? 'Thân' : 'Đầu'}</span>
                  {selected.skillStyle && <span className="rounded-full bg-[#edeaff] px-2 py-0.5">{selected.slot === 'torso' ? 'Ném mực' : 'Túm'}</span>}
                  {selectedEquipped && <span className="rounded-full bg-[#dcfce7] px-2 py-0.5 text-[#166534]">Đang dùng</span>}
                </div>
                <p className="text-sm font-semibold text-[#1d1a4a]">{selected.effect}</p>
                {selectedOwned ? (
                  <SakugaButton variant={selectedEquipped ? 'secondary' : 'primary'} disabled={busyItemId !== null}
                    onClick={() => onEquip(selected.id)}>
                    {busyItemId === selected.id ? 'Đang lưu…' : selectedEquipped ? 'Tháo' : 'Trang bị'}
                  </SakugaButton>
                ) : !error && (
                  <p className="flex items-center gap-1.5 text-xs font-bold text-[#5c567b]">
                    <LockKeyhole aria-hidden="true" className="size-3.5 shrink-0" />
                    <span><span className="sr-only">Mở khóa: </span>{selected.unlockHint}</span>
                  </p>
                )}
              </section>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};