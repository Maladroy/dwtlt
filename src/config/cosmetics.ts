export type CosmeticSlot = 'ink' | 'grab';

export type SakugaCensorCover = 'steam' | 'bar' | 'tone' | 'mosaic';

export type InkItemId =
  | 'ink_classic'
  | 'ink_steam'
  | 'ink_bar'
  | 'ink_tone'
  | 'ink_mosaic';

export type GrabItemId =
  | 'grab_classic'
  | 'grab_cyclone'
  | 'grab_slam'
  | 'grab_phantom';

export type CosmeticItemId = InkItemId | GrabItemId;

export interface CosmeticCatalogItem {
  id: CosmeticItemId;
  slot: CosmeticSlot;
  name: string;
  shortLabel: string;
  description: string;
  censorCover?: SakugaCensorCover;
  accentColor: string;
  badgeColor: string;
  projectileHex: number;
  overlayTintHex: number;
  vfx2dPreset: string;
  anim3dPreset: string;
  isDefault?: boolean;
  todo3dNote?: string;
}

export const DEFAULT_INK_ITEM_ID: InkItemId = 'ink_classic';
export const DEFAULT_GRAB_ITEM_ID: GrabItemId = 'grab_classic';

export const COSMETIC_CATALOG: readonly CosmeticCatalogItem[] = [
  {
    id: 'ink_classic',
    slot: 'ink',
    name: 'Mực Neon Cổ Điển',
    shortLabel: 'Mực Cổ Điển',
    description: 'Bóng mực nhiều màu rực rỡ che phủ trực tiếp ô đáp án của mục tiêu.',
    accentColor: '#ff2b8a',
    badgeColor: '#ffe4f1',
    projectileHex: 0xff2b8a,
    overlayTintHex: 0xffffff,
    vfx2dPreset: 'classic-splat',
    anim3dPreset: 'ink-balloon-classic',
    isDefault: true,
  },
  {
    id: 'ink_steam',
    slot: 'ink',
    name: 'Mực Hơi Nước Che Mờ',
    shortLabel: 'Hơi Nước',
    description: 'Đám mây hơi nước sakuga cuộn tròn che kín chữ mục tiêu đang gõ.',
    censorCover: 'steam',
    accentColor: '#5a4fd8',
    badgeColor: '#edeaff',
    projectileHex: 0xb8b3ff,
    overlayTintHex: 0xe9e6ff,
    vfx2dPreset: 'censor-steam',
    anim3dPreset: 'ink-steam-cloud',
    todo3dNote: 'Thay bóng nước bằng đám mây hơi nước 3D bồng bềnh xoay quanh mục tiêu khi va chạm.',
  },
  {
    id: 'ink_bar',
    slot: 'ink',
    name: 'Thanh Kiểm Duyệt Đen',
    shortLabel: 'Thanh Đen',
    description: 'Thanh bút dạ sắc lẹm dập xuống che toàn bộ câu trả lời của mục tiêu.',
    censorCover: 'bar',
    accentColor: '#1d1a4a',
    badgeColor: '#e4e3f3',
    projectileHex: 0x1d1a4a,
    overlayTintHex: 0xc9c6e8,
    vfx2dPreset: 'censor-bar',
    anim3dPreset: 'ink-censor-slam',
    todo3dNote: 'Tạo khối thanh kiểm duyệt 3D xoay lật đập thẳng vào đầu và ngực mục tiêu.',
  },
  {
    id: 'ink_tone',
    slot: 'ink',
    name: 'Lưới Manga Screentone',
    shortLabel: 'Screentone',
    description: 'Họa tiết chấm manga cổ điển phủ kín chữ đối thủ với âm thanh kachi.',
    censorCover: 'tone',
    accentColor: '#7a67e8',
    badgeColor: '#f1edff',
    projectileHex: 0x8f8df7,
    overlayTintHex: 0xd9d4ff,
    vfx2dPreset: 'censor-tone',
    anim3dPreset: 'ink-manga-tone',
    todo3dNote: 'Tạo mặt phẳng shader chấm manga xoay vòng quanh mục tiêu kèm tia chớp 3D.',
  },
  {
    id: 'ink_mosaic',
    slot: 'ink',
    name: 'Ô Mosaic Điểm Ảnh',
    shortLabel: 'Mosaic',
    description: 'Các ô gạch mosaic sakuga bật nảy che mờ từng ký tự mục tiêu đang nhập.',
    censorCover: 'mosaic',
    accentColor: '#ff5fa8',
    badgeColor: '#ffe9f4',
    projectileHex: 0xff5fa8,
    overlayTintHex: 0xffd2e8,
    vfx2dPreset: 'censor-mosaic',
    anim3dPreset: 'ink-mosaic-cubes',
    todo3dNote: 'Thay giọt bắn bằng các khối lập phương voxel 3D vỡ tung quanh mục tiêu.',
  },
  {
    id: 'grab_classic',
    slot: 'grab',
    name: 'Liên Hoàn Đấm Cổ Điển',
    shortLabel: 'Cổ Điển',
    description: 'Lao tới tung chuỗi đấm trái phải, đá xoáy và móc hàm rồng kèm cần câu kéo về.',
    accentColor: '#ff2b6b',
    badgeColor: '#ffe3ee',
    projectileHex: 0xff2b6b,
    overlayTintHex: 0xffffff,
    vfx2dPreset: 'grab-classic',
    anim3dPreset: 'grab-classic-combo',
    isDefault: true,
  },
  {
    id: 'grab_cyclone',
    slot: 'grab',
    name: 'Cuồng Phong Xoáy Nốc Ao',
    shortLabel: 'Xoáy Phong',
    description: 'Hiệu ứng vệt chém gió xoáy và tung liên hoàn đòn tốc độ cao.',
    accentColor: '#0ea5e9',
    badgeColor: '#e0f2fe',
    projectileHex: 0x0ea5e9,
    overlayTintHex: 0xe0f2fe,
    vfx2dPreset: 'grab-cyclone',
    anim3dPreset: 'grab-cyclone-spin',
    todo3dNote: 'Thêm động tác xoay 360° lốc xoáy và vệt ruy-băng gió quanh tay chân 3D.',
  },
  {
    id: 'grab_slam',
    slot: 'grab',
    name: 'Búa Tạ Chấn Động',
    shortLabel: 'Búa Tạ',
    description: 'Dồn lực nhảy bật cao rồi giáng đòn chấn động kèm vòng sóng xung kích sakuga.',
    accentColor: '#f59e0b',
    badgeColor: '#fef3c7',
    projectileHex: 0xf59e0b,
    overlayTintHex: 0xfef3c7,
    vfx2dPreset: 'grab-slam',
    anim3dPreset: 'grab-meteor-slam',
    todo3dNote: 'Thêm bước nhảy vọt lên không trung và cú nện hai tay đập thẳng xuống bậc thang 3D.',
  },
  {
    id: 'grab_phantom',
    slot: 'grab',
    name: 'Ảnh Ảo Tốc Biến',
    shortLabel: 'Tốc Biến',
    description: 'Lướt nhanh kiểu anime với tia lấp lánh và vết chém sắc gọn lên mục tiêu.',
    accentColor: '#9333ea',
    badgeColor: '#f3e8ff',
    projectileHex: 0x9333ea,
    overlayTintHex: 0xf3e8ff,
    vfx2dPreset: 'grab-phantom',
    anim3dPreset: 'grab-phantom-dash',
    todo3dNote: 'Thêm tàn ảnh nhân bản 3D dịch chuyển tức thời quanh mục tiêu trước mỗi cú đánh.',
  },
] as const;

export const STARTER_COSMETIC_IDS: readonly CosmeticItemId[] = COSMETIC_CATALOG.map((item) => item.id);

const CATALOG_MAP = new Map<string, CosmeticCatalogItem>(
  COSMETIC_CATALOG.map((item) => [item.id, item]),
);

export function isValidCosmeticId(raw: unknown): raw is CosmeticItemId {
  return typeof raw === 'string' && CATALOG_MAP.has(raw);
}

export function getCosmeticById(raw: unknown): CosmeticCatalogItem | undefined {
  return typeof raw === 'string' ? CATALOG_MAP.get(raw) : undefined;
}

export function getDefaultCosmeticForSlot(slot: CosmeticSlot): CosmeticItemId {
  return slot === 'ink' ? DEFAULT_INK_ITEM_ID : DEFAULT_GRAB_ITEM_ID;
}

export function sanitizeCosmeticForSlot(raw: unknown, slot: CosmeticSlot): CosmeticItemId {
  const item = getCosmeticById(raw);
  if (item && item.slot === slot) return item.id;
  return getDefaultCosmeticForSlot(slot);
}

export function getCosmeticsBySlot(slot: CosmeticSlot): CosmeticCatalogItem[] {
  return COSMETIC_CATALOG.filter((item) => item.slot === slot);
}
