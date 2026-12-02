// Inventory IDs identify physical objects; renderer presets are not equip requests.
export type SakugaCensorCover = 'steam' | 'bar' | 'tone' | 'mosaic';
const INK_STYLES = ['ink_classic', 'ink_steam', 'ink_bar', 'ink_tone', 'ink_mosaic'] as const;
const GRAB_STYLES = ['grab_classic', 'grab_cyclone', 'grab_slam', 'grab_phantom'] as const;
export type InkStyleId = (typeof INK_STYLES)[number];
export type GrabStyleId = (typeof GRAB_STYLES)[number];
export const DEFAULT_INK_STYLE_ID = 'ink_classic';
export const DEFAULT_GRAB_STYLE_ID = 'grab_classic';

type SkillStyles = { ink: InkStyleId; grab: GrabStyleId };
const STYLES_BY_SKILL: { [K in keyof SkillStyles]: readonly SkillStyles[K][] } = { ink: INK_STYLES, grab: GRAB_STYLES };
const DEFAULT_STYLES: SkillStyles = { ink: DEFAULT_INK_STYLE_ID, grab: DEFAULT_GRAB_STYLE_ID };

export function sanitizeCosmeticForSlot<S extends keyof SkillStyles>(raw: unknown, skill: S): SkillStyles[S] {
  return STYLES_BY_SKILL[skill].find((style) => style === raw) ?? DEFAULT_STYLES[skill];
}

interface VisualBenefit { readonly mannequinHex?: number }
type CatalogEntry = {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly accentColor: string;
} & (
  | { readonly slot: 'torso'; readonly benefit: VisualBenefit & { readonly ink?: InkStyleId } }
  | { readonly slot: 'head'; readonly benefit: VisualBenefit & { readonly grab?: GrabStyleId } }
);

export const COSMETIC_CATALOG = [
  { id: 'neon_ink_bottle', name: 'Lọ Mực Neon', accentColor: '#ff2b8a', slot: 'torso',
    description: 'Bóng mực neon vỡ thành vệt màu che ô đáp án.', benefit: { ink: 'ink_classic' } },
  { id: 'steam_kettle', name: 'Ấm Hơi Nước', accentColor: '#5a4fd8', slot: 'torso',
    description: 'Hơi nước che ô đáp án; thân người mẫu có màu tím nhạt.', benefit: { ink: 'ink_steam', mannequinHex: 0xd8d4ff } },
  { id: 'black_marker', name: 'Bút Dạ Đen', accentColor: '#1d1a4a', slot: 'torso',
    description: 'Thanh đen dập xuống che ô đáp án.', benefit: { ink: 'ink_bar' } },
  { id: 'manga_sheet', name: 'Tấm Lưới Manga', accentColor: '#7a67e8', slot: 'torso',
    description: 'Họa tiết chấm manga phủ lên ô đáp án.', benefit: { ink: 'ink_tone' } },
  { id: 'mosaic_tile', name: 'Viên Gạch Mosaic', accentColor: '#ff5fa8', slot: 'torso',
    description: 'Các ô vuông bật nảy che ô đáp án.', benefit: { ink: 'ink_mosaic' } },
  { id: 'boxing_gloves', name: 'Găng Đấm Bốc', accentColor: '#ff2b6b', slot: 'head',
    description: 'Hoạt ảnh đấm đá cổ điển.', benefit: { grab: 'grab_classic' } },
  { id: 'wind_fan', name: 'Quạt Cuồng Phong', accentColor: '#0ea5e9', slot: 'head',
    description: 'Vệt gió xoáy khi túm; đầu người mẫu có màu xanh nhạt.', benefit: { grab: 'grab_cyclone', mannequinHex: 0xb8e7ff } },
  { id: 'shock_hammer', name: 'Búa Tạ', accentColor: '#f59e0b', slot: 'head',
    description: 'Đổi hoạt ảnh đòn đánh, kèm vòng sóng chấn động.', benefit: { grab: 'grab_slam' } },
  { id: 'mirror_charm', name: 'Bùa Gương', accentColor: '#9333ea', slot: 'head',
    description: 'Thêm vệt chém tím và tia sáng vào đòn đánh.', benefit: { grab: 'grab_phantom' } },
  { id: 'jade_coat', name: 'Áo Ngọc', accentColor: '#66e3c4', slot: 'torso',
    description: 'Nhuộm thân người mẫu 3D màu ngọc.', benefit: { mannequinHex: 0x66e3c4 } },
  { id: 'amber_cap', name: 'Mũ Hổ Phách', accentColor: '#fbbf24', slot: 'head',
    description: 'Nhuộm đầu người mẫu 3D màu hổ phách.', benefit: { mannequinHex: 0xfcd37a } },
] as const satisfies readonly CatalogEntry[];

export type CosmeticItemId = (typeof COSMETIC_CATALOG)[number]['id'];
type CosmeticCatalogItem = CatalogEntry & { readonly id: CosmeticItemId };
export type CosmeticSlot = CosmeticCatalogItem['slot'];
export interface CosmeticLoadout {
  equippedTorsoId: CosmeticItemId | null;
  equippedHeadId: CosmeticItemId | null;
}
export const DEFAULT_LOADOUT: Readonly<CosmeticLoadout> = { equippedTorsoId: null, equippedHeadId: null };
export const LOADOUT_KEY_BY_SLOT = { torso: 'equippedTorsoId', head: 'equippedHeadId' } as const;

export interface InventoryItem { id: CosmeticItemId }
export interface AchievementProgress {
  id: string;
  name: string;
  description: string;
  goal: number;
  rewardItemId: CosmeticItemId;
  progress: number;
  unlocked: boolean;
}
export interface InventorySnapshot extends CosmeticLoadout {
  items: InventoryItem[];
  achievements?: AchievementProgress[];
}

const ITEMS_BY_ID = new Map<string, CosmeticCatalogItem>(COSMETIC_CATALOG.map((item) => [item.id, item]));

export function getCosmeticById(raw: unknown): CosmeticCatalogItem | undefined {
  return typeof raw === 'string' ? ITEMS_BY_ID.get(raw) : undefined;
}

function getSlotItem(raw: unknown, slot: CosmeticSlot): CosmeticCatalogItem | undefined {
  const item = getCosmeticById(raw);
  return item?.slot === slot ? item : undefined;
}

type LoadoutInput = Partial<Record<keyof CosmeticLoadout, unknown>> & { isGuest?: boolean };

export function sanitizeLoadout(raw: LoadoutInput): CosmeticLoadout {
  if (raw.isGuest) return { ...DEFAULT_LOADOUT };
  return {
    equippedTorsoId: getSlotItem(raw.equippedTorsoId, 'torso')?.id ?? null,
    equippedHeadId: getSlotItem(raw.equippedHeadId, 'head')?.id ?? null,
  };
}

export function resolveOwnedLoadout(raw: LoadoutInput, items: readonly InventoryItem[]): CosmeticLoadout {
  const loadout = sanitizeLoadout(raw);
  for (const key of Object.values(LOADOUT_KEY_BY_SLOT)) {
    if (!items.some(({ id }) => id === loadout[key])) loadout[key] = null;
  }
  return loadout;
}

export function getEquippedInkStyle(loadout: LoadoutInput): InkStyleId {
  const item = loadout.isGuest ? undefined : getSlotItem(loadout.equippedTorsoId, 'torso');
  return (item?.slot === 'torso' && item.benefit.ink) || DEFAULT_INK_STYLE_ID;
}

export function getEquippedGrabStyle(loadout: LoadoutInput): GrabStyleId {
  const item = loadout.isGuest ? undefined : getSlotItem(loadout.equippedHeadId, 'head');
  return (item?.slot === 'head' && item.benefit.grab) || DEFAULT_GRAB_STYLE_ID;
}

export function getMannequinPartHex(raw: unknown, slot: CosmeticSlot, skinCensored = false): number {
  return (skinCensored ? undefined : getSlotItem(raw, slot)?.benefit.mannequinHex) ?? 0xffffff;
}