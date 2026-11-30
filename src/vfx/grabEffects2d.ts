import {
  DEFAULT_GRAB_ITEM_ID,
  GrabItemId,
  sanitizeCosmeticForSlot,
} from '../config/cosmetics';
import { getSakugaFxRuntime, type SakugaFxRuntime } from './inkEffects2d';

export interface Grab2dEffectDef {
  id: GrabItemId;
  label: string;
  activeBannerPrefix: string;
  activeActionText: string;
  targetHintPrefix: string;
  targetActionText: string;
  borderClass: string;
  bgClass: string;
  accentTextClass: string;
  accentHex: string;
  trigger2dBurst: (anchorEl: Element | null) => void;
}

function withSakugaAnchor(
  anchorEl: Element | null,
  cb: (fx: SakugaFxRuntime, pt: { x: number; y: number; w: number; h: number }) => void,
): void {
  if (!anchorEl) return;
  const fx = getSakugaFxRuntime();
  if (!fx?.at) return;
  const pt = fx.at(anchorEl);
  cb(fx, pt);
}

export const GRAB_2D_EFFECTS: Record<GrabItemId, Grab2dEffectDef> = {
  grab_classic: {
    id: 'grab_classic',
    label: 'Liên Hoàn Đấm Cổ Điển',
    activeBannerPrefix: 'ĐANG TÚM',
    activeActionText: 'Đang tung combo đấm đá',
    targetHintPrefix: 'CHỌN MỤC TIÊU',
    targetActionText: 'Nhấp chọn một người chơi đang phát sáng đỏ để lao vào đấm',
    borderClass: 'border-[#ff2b6b]',
    bgClass: 'bg-[#fff0f6]',
    accentTextClass: 'text-[#ff2b6b]',
    accentHex: '#ff2b6b',
    trigger2dBurst: (anchorEl) => {
      withSakugaAnchor(anchorEl, (fx, pt) => {
        fx.burst?.(pt.x, pt.y, { r: 44, spikes: 12, life: 0.34 });
        fx.lines?.(pt.x, pt.y, { n: 7, len: 42, life: 0.25 });
        fx.sfx?.('don', pt.x - pt.w * 0.15, pt.y - 42, { size: 78, rot: -0.08, life: 0.55 });
      });
    },
  },
  grab_cyclone: {
    id: 'grab_cyclone',
    label: 'Cuồng Phong Xoáy Nốc Ao',
    activeBannerPrefix: 'CUỒNG PHONG',
    activeActionText: 'Đang tung lốc xoáy đấm đá',
    targetHintPrefix: 'CHỌN TÂM BÃO',
    targetActionText: 'Nhấp chọn một người chơi đang phát sáng đỏ để cuốn vào lốc xoáy',
    borderClass: 'border-[#0ea5e9]',
    bgClass: 'bg-[#eefaff]',
    accentTextClass: 'text-[#0284c7]',
    accentHex: '#0ea5e9',
    trigger2dBurst: (anchorEl) => {
      withSakugaAnchor(anchorEl, (fx, pt) => {
        fx.slash?.(pt.x, pt.y, { len: 120, ang: -0.45, life: 0.36, thick: 14, col: '#0ea5e9' });
        fx.ring?.(pt.x, pt.y, { rx: 54, ry: 20, life: 0.45 });
        fx.sfx?.('gogo', pt.x - pt.w * 0.15, pt.y - 44, { size: 80, rot: -0.1, life: 0.58 });
      });
    },
  },
  grab_slam: {
    id: 'grab_slam',
    label: 'Búa Tạ Chấn Động',
    activeBannerPrefix: 'BÚA TẠ',
    activeActionText: 'Đang giáng đòn chấn động',
    targetHintPrefix: 'CHỌN MỤC TIÊU NỆN',
    targetActionText: 'Nhấp chọn một người chơi đang phát sáng đỏ để giáng búa tạ',
    borderClass: 'border-[#f59e0b]',
    bgClass: 'bg-[#fffbeb]',
    accentTextClass: 'text-[#d97706]',
    accentHex: '#f59e0b',
    trigger2dBurst: (anchorEl) => {
      withSakugaAnchor(anchorEl, (fx, pt) => {
        fx.burst?.(pt.x, pt.y, { r: 52, spikes: 15, life: 0.38 });
        fx.ring?.(pt.x, pt.y + 8, { rx: 64, ry: 18, life: 0.5, w: 6 });
        fx.sfx?.('don', pt.x - pt.w * 0.12, pt.y - 48, { size: 96, rot: -0.06, life: 0.65 });
      });
    },
  },
  grab_phantom: {
    id: 'grab_phantom',
    label: 'Ảnh Ảo Tốc Biến',
    activeBannerPrefix: 'TỐC BIẾN',
    activeActionText: 'Đang chém ảnh ảo liên hoàn',
    targetHintPrefix: 'KHÓA MỤC TIÊU ẢNH ẢO',
    targetActionText: 'Nhấp chọn một người chơi đang phát sáng đỏ để tốc biến công kích',
    borderClass: 'border-[#9333ea]',
    bgClass: 'bg-[#f5f3ff]',
    accentTextClass: 'text-[#7e22ce]',
    accentHex: '#9333ea',
    trigger2dBurst: (anchorEl) => {
      withSakugaAnchor(anchorEl, (fx, pt) => {
        fx.slash?.(pt.x, pt.y, { len: 108, ang: 0.35, life: 0.3, thick: 11, col: '#9333ea' });
        fx.kira?.(pt.x + pt.w * 0.2, pt.y - 12, { r: 15, life: 0.55, col: '#e9d5ff' });
        fx.ticks?.(pt.x, pt.y, { n: 5, r: 22, len: 12, life: 0.38 });
        fx.sfx?.('kachi', pt.x - pt.w * 0.15, pt.y - 44, { size: 84, rot: -0.1, life: 0.6 });
      });
    },
  },
};

export function getGrab2dStyle(styleId?: string | null): Grab2dEffectDef {
  const safeId = sanitizeCosmeticForSlot(styleId ?? DEFAULT_GRAB_ITEM_ID, 'grab') as GrabItemId;
  return GRAB_2D_EFFECTS[safeId] ?? GRAB_2D_EFFECTS.grab_classic;
}

export function triggerGrab2dEffect(styleId: string | null | undefined, anchorEl: Element | null): void {
  getGrab2dStyle(styleId).trigger2dBurst(anchorEl);
}
