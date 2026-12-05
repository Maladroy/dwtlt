// Inventory IDs identify owned cosmetics; renderer presets are not equip requests.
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

type Vec3 = readonly [number, number, number];
export type MannequinAnchor = 'headTop' | 'face' | 'neck' | 'shoulderL' | 'shoulderR' | 'handL' | 'handR';
export type MannequinModel =
  | 'amberCap' | 'steamSoap' | 'blackMarker' | 'mangaSheet' | 'mosaicTile' | 'windFan' | 'sledgehammer'
  | 'mirrorCharm' | 'bambooHat' | 'foxMask' | 'dragonHorns' | 'inkBrush' | 'lotusPin';
export type SurfaceFinish =
  | { readonly kind: 'toon'; readonly color: number }
  | {
    readonly kind: 'physical';
    readonly color: number;
    readonly roughness: number;
    readonly metalness?: number;
    readonly clearcoat?: number;
    readonly clearcoatRoughness?: number;
    readonly ior?: number;
    readonly transmission?: number;
    readonly thickness?: number;
    readonly attenuationColor?: number;
    readonly attenuationDistance?: number;
    readonly iridescence?: number;
    readonly emissive?: number;
    readonly emissiveIntensity?: number;
    readonly stone?: { readonly deep: number; readonly vein: number; readonly scale: number };
  };

export type MannequinVisual =
  | { readonly kind: 'material'; readonly finish: SurfaceFinish }
  | {
    readonly kind: 'model'; readonly model: MannequinModel; readonly anchor: MannequinAnchor;
    readonly position?: Vec3; readonly rotation?: Vec3; readonly scale?: number
  }
  | { readonly kind: 'custom'; readonly renderer: string; readonly replacesVictoryCrown?: boolean };

type CatalogEntry = {
  readonly id: string;
  readonly name: string;
  readonly effect: string;
  readonly unlockHint: string;
  readonly preview: {
    readonly icon: 'steam' | 'bar' | 'tone' | 'mosaic' | 'wind' | 'shock' | 'mirror' | 'jade' | 'cap';
    readonly accent: string; readonly swatch?: string
  };
  readonly mannequin?: readonly MannequinVisual[];
} & (
    | { readonly slot: 'torso'; readonly skillStyle?: Exclude<InkStyleId, typeof DEFAULT_INK_STYLE_ID> }
    | { readonly slot: 'head'; readonly skillStyle?: Exclude<GrabStyleId, typeof DEFAULT_GRAB_STYLE_ID> }
  );

// Legacy default-only object IDs are no longer catalog items. Existing saves fall
// back to an empty slot (the same classic skill) without rewriting ownership rows.
const ITEMS = [
  {
    id: 'soap_romano', name: 'Xà phòng Romano', slot: 'torso', skillStyle: 'ink_steam',
    effect: 'Màn hơi nước · thân tím nhạt', unlockHint: 'Đúng 4 câu liên tiếp trong một ván',
    preview: { icon: 'steam', accent: '#5a4fd8', swatch: '#d8d4ff' },
    mannequin: [
      { kind: 'material', finish: { kind: 'toon', color: 0xd8d4ff } },
      { kind: 'model', model: 'steamSoap', anchor: 'handL' },
    ]
  },
  {
    id: 'black_marker', name: 'Bút Dạ Đen', slot: 'torso', skillStyle: 'ink_bar',
    effect: 'Thanh mực đen che đáp án', unlockHint: 'Trả lời “Vonfram” ở câu hỏi nguyên tố',
    preview: { icon: 'bar', accent: '#1d1a4a' },
    mannequin: [{ kind: 'model', model: 'blackMarker', anchor: 'shoulderL', scale: 1.1 }]
  },
  {
    id: 'manga_sheet', name: 'Tấm Lưới Manga', slot: 'torso', skillStyle: 'ink_tone',
    effect: 'Màn chấm manga che đáp án', unlockHint: 'Trả lời đúng một đáp án về hệ điều hành',
    preview: { icon: 'tone', accent: '#7a67e8' },
    mannequin: [{ kind: 'model', model: 'mangaSheet', anchor: 'handL' }]
  },
  {
    id: 'mosaic_tile', name: 'Viên Gạch Mosaic', slot: 'torso', skillStyle: 'ink_mosaic',
    effect: 'Ô màu nảy che đáp án', unlockHint: 'Tìm 1 đáp án hiếm bậc 6',
    preview: { icon: 'mosaic', accent: '#d52e80' },
    mannequin: [{ kind: 'model', model: 'mosaicTile', anchor: 'face', scale: 1.1, rotation: [1, 0, 0] }]
  },
  {
    id: 'wind_fan', name: 'Quạt Cuồng Phong', slot: 'head', skillStyle: 'grab_cyclone',
    effect: 'Đòn gió xoáy · đầu xanh nhạt', unlockHint: 'Đúng 7 câu liên tiếp trong một ván',
    preview: { icon: 'wind', accent: '#087fb3', swatch: '#b8e7ff' },
    mannequin: [
      { kind: 'material', finish: { kind: 'toon', color: 0xb8e7ff } },
      { kind: 'model', model: 'windFan', anchor: 'handR', rotation: [-0.5, 0, 0], scale: 2.0 },
    ]
  },
  {
    id: 'shock_hammer', name: 'Búa Tạ', slot: 'head', skillStyle: 'grab_slam',
    effect: 'Đòn nện tỏa sóng chấn động', unlockHint: 'Tìm 5 đáp án hiếm bậc 6',
    preview: { icon: 'shock', accent: '#b4610a' },
    mannequin: [{ kind: 'model', model: 'sledgehammer', anchor: 'handR', rotation: [0, 0, -0.4] }]
  },
  {
    id: 'mirror_charm', name: 'Bùa Gương', slot: 'head', skillStyle: 'grab_phantom',
    effect: 'Vệt chém tím lóe sáng', unlockHint: 'Tìm 15 đáp án hiếm bậc 6',
    preview: { icon: 'mirror', accent: '#9333ea' },
    mannequin: [{ kind: 'model', model: 'mirrorCharm', anchor: 'neck' }]
  },
  {
    id: 'jade_coat', name: 'Áo Ngọc', slot: 'torso',
    effect: 'Thân ngọc bóng, vân đá 3D', unlockHint: 'Đăng nhập 10 ngày',
    preview: { icon: 'jade', accent: '#087653', swatch: 'linear-gradient(138deg, #06483b, #15946d 39%, #c8ffe8 55%, #3fbb90 69%, #07644e)' },
    mannequin: [{
      kind: 'material', finish: {
        kind: 'physical', color: 0x38ab79, roughness: 0.24,
        ior: 1.64, clearcoat: 0.95, clearcoatRoughness: 0.16, stone: { deep: 0x055642, vein: 0xb3edbf, scale: 6 }
      }
    }]
  },
  {
    id: 'amber_cap', name: 'Mũ Hổ Phách', slot: 'head',
    effect: 'Mũ lưỡi trai hổ phách', unlockHint: 'Đăng nhập liên tiếp 3 ngày',
    preview: { icon: 'cap', accent: '#954c15', swatch: 'linear-gradient(138deg, #8a4214, #eda323 42%, #ffefad 56%, #de8f16 70%, #a1500e)' },
    mannequin: [{ kind: 'model', model: 'amberCap', anchor: 'headTop', rotation: [0, 0.24, -0.09] }]
  },
  {
    id: 'bamboo_hat', name: 'Nón Lá', slot: 'head',
    effect: 'Nón lá đan 3D, quai hồng', unlockHint: 'Đăng nhập 25 ngày',
    preview: { icon: 'cap', accent: '#a9782c', swatch: 'linear-gradient(138deg, #b48a46, #f3dba0 48%, #d9b36a 70%, #d9456f)' },
    mannequin: [{ kind: 'model', model: 'bambooHat', anchor: 'headTop' }]
  },
  {
    id: 'dragon_horns', name: 'Sừng Rồng', slot: 'head',
    effect: 'Cặp sừng ngọc trai, vòng cổ ngọc bích', unlockHint: 'Tìm 30 đáp án không chung mâm',
    preview: { icon: 'jade', accent: '#0f7a58', swatch: 'linear-gradient(138deg, #0c6a4c, #15946d 40%, #fff5da 60%, #e8d6a8)' },
    mannequin: [{ kind: 'model', model: 'dragonHorns', anchor: 'headTop' }]
  },
  {
    id: 'fox_mask', name: 'Mặt Nạ Cáo', slot: 'head',
    effect: 'Mặt nạ cáo trắng đỏ 3D', unlockHint: 'Tìm 50 đáp án không chung mâm',
    preview: { icon: 'mirror', accent: '#c92d24', swatch: 'linear-gradient(138deg, #fff4ea, #ffd9c9 50%, #d7332a)' },
    mannequin: [{ kind: 'model', model: 'foxMask', anchor: 'face' }]
  },
  {
    id: 'ink_brush', name: 'Bút Lông Mực', slot: 'torso',
    effect: 'Bút lông thư pháp 3D cầm tay trái', unlockHint: 'Đúng 15 câu liên tiếp trong một ván',
    preview: { icon: 'bar', accent: '#5a1d16', swatch: 'linear-gradient(138deg, #1a1424, #5a1d16 55%, #ffd46a)' },
    mannequin: [{ kind: 'model', model: 'inkBrush', anchor: 'handL', rotation: [0, 0, 0.35], scale: 1.3 }]
  },
  {
    id: 'lotus_pin', name: 'Cài Áo Hoa Sen', slot: 'torso',
    effect: 'Đóa sen hồng cài vai, khẽ đung đưa', unlockHint: 'Đúng 20 câu liên tiếp trong một ván',
    preview: { icon: 'jade', accent: '#d6397b', swatch: 'linear-gradient(138deg, #ffc9de, #ff93bc 45%, #f0538f 70%, #2e8b57)' },
    mannequin: [{ kind: 'model', model: 'lotusPin', anchor: 'shoulderR', scale: 1.1, rotation: [0, 0, -0.2] }]
  },
  {
    id: 'obsidian_coat', name: 'Áo Hắc Diệu Thạch', slot: 'torso',
    effect: 'Thân đá đen bóng, vân tím ánh cầu vồng', unlockHint: 'Đăng nhập 50 ngày',
    preview: { icon: 'jade', accent: '#5b2fd0', swatch: 'linear-gradient(138deg, #07040d, #2a1a4a 42%, #8f6bff 56%, #1a1226 70%, #07040d)' },
    mannequin: [{
      kind: 'material', finish: {
        kind: 'physical', color: 0x241a38, roughness: 0.14, metalness: 0.25,
        clearcoat: 1, clearcoatRoughness: 0.08, iridescence: 1, stone: { deep: 0x07040d, vein: 0x8f6bff, scale: 5 }
      }
    },
    ]
  },
  {
    id: 'golden_spray', name: 'Spray Mạ vàng', slot: 'torso', effect: 'Hoá thành vàng', unlockHint: 'Đăng nhập 80 Ngày',
    preview: { icon: 'bar', accent: '#ffaa00', swatch: 'linear-gradient(138deg, #07040d, #2a1a4a 42%, #faca00 56%, #1a1226 70%, #07040d)' },
    mannequin: [
      {
        kind: 'material', finish: {
          kind: 'physical', color: 0xffd700, roughness: 0.1, metalness: 1,
          clearcoat: 1, clearcoatRoughness: 0.05, iridescence: 0.6, thickness: 0.1, transmission: 0.5, attenuationColor: 0xffd700, attenuationDistance: 0.2
        }
      }
    ]
  }
] as const satisfies readonly CatalogEntry[];

export type CosmeticItemId = (typeof ITEMS)[number]['id'];
export type CosmeticCatalogItem = CatalogEntry & { readonly id: CosmeticItemId };
export const COSMETIC_CATALOG: readonly CosmeticCatalogItem[] = ITEMS;
export type CosmeticSlot = CosmeticCatalogItem['slot'];
export interface CosmeticLoadout {
  equippedTorsoId: CosmeticItemId | null;
  equippedHeadId: CosmeticItemId | null;
}
export const DEFAULT_LOADOUT: Readonly<CosmeticLoadout> = { equippedTorsoId: null, equippedHeadId: null };
export const LOADOUT_KEY_BY_SLOT = { torso: 'equippedTorsoId', head: 'equippedHeadId' } as const;
export const COSMETIC_SLOTS = Object.keys(LOADOUT_KEY_BY_SLOT) as CosmeticSlot[];

export function isCosmeticSlot(raw: unknown): raw is CosmeticSlot {
  return typeof raw === 'string' && Object.hasOwn(LOADOUT_KEY_BY_SLOT, raw);
}

export interface InventoryItem { id: CosmeticItemId }
export interface InventorySnapshot extends CosmeticLoadout {
  items: InventoryItem[];
}

const ITEMS_BY_ID = new Map<string, CosmeticCatalogItem>(COSMETIC_CATALOG.map((item) => [item.id, item]));

export function getCosmeticById(raw: unknown): CosmeticCatalogItem | undefined {
  return typeof raw === 'string' ? ITEMS_BY_ID.get(raw) : undefined;
}

export function getSlotItem(raw: unknown, slot: CosmeticSlot): CosmeticCatalogItem | undefined {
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
  return (item?.slot === 'torso' && item.skillStyle) || DEFAULT_INK_STYLE_ID;
}

export function getEquippedGrabStyle(loadout: LoadoutInput): GrabStyleId {
  const item = loadout.isGuest ? undefined : getSlotItem(loadout.equippedHeadId, 'head');
  return (item?.slot === 'head' && item.skillStyle) || DEFAULT_GRAB_STYLE_ID;
}