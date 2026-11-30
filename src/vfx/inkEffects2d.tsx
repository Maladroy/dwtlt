import React, { useEffect, useImperativeHandle, useRef } from 'react';
import {
  DEFAULT_INK_ITEM_ID,
  InkItemId,
  SakugaCensorCover,
  sanitizeCosmeticForSlot,
} from '../config/cosmetics';

export interface SakugaFxRuntime {
  at?: (el: Element, fx?: number, fy?: number) => { x: number; y: number; w: number; h: number };
  burst?: (x: number, y: number, opts?: Record<string, unknown>) => void;
  kira?: (x: number, y: number, opts?: Record<string, unknown>) => void;
  ticks?: (x: number, y: number, opts?: Record<string, unknown>) => void;
  puff?: (x: number, y: number, opts?: Record<string, unknown>) => void;
  ring?: (x: number, y: number, opts?: Record<string, unknown>) => void;
  splash?: (x: number, y: number, opts?: Record<string, unknown>) => void;
  slash?: (x: number, y: number, opts?: Record<string, unknown>) => void;
  lines?: (x: number, y: number, opts?: Record<string, unknown>) => void;
  shards?: (x: number, y: number, opts?: Record<string, unknown>) => void;
  sfx?: (word: string, x: number, y: number, opts?: Record<string, unknown>) => void;
}

export function getSakugaFxRuntime(): SakugaFxRuntime | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { SakugaFX?: SakugaFxRuntime }).SakugaFX;
}

export interface Ink2dEffectDef {
  id: InkItemId;
  mode: 'classic' | 'censor';
  cover?: SakugaCensorCover;
  accentColor: string;
  badgeBg: string;
  badgeText: string;
  triggerImpact2d: (anchorEl: Element | null) => void;
}

function triggerAtAnchor(
  anchorEl: Element | null,
  cb: (fx: SakugaFxRuntime, pt: { x: number; y: number; w: number; h: number }) => void,
): void {
  if (!anchorEl) return;
  const fx = getSakugaFxRuntime();
  if (!fx?.at) return;
  const pt = fx.at(anchorEl);
  cb(fx, pt);
}

export const INK_2D_EFFECTS: Record<InkItemId, Ink2dEffectDef> = {
  ink_classic: {
    id: 'ink_classic',
    mode: 'classic',
    accentColor: '#ff2b8a',
    badgeBg: '#1d1a4a',
    badgeText: '#ffffff',
    triggerImpact2d: (anchorEl) => {
      triggerAtAnchor(anchorEl, (fx, pt) => {
        fx.splash?.(pt.x, pt.y + 8, { w: Math.min(110, pt.w * 0.45), h: 36, life: 0.65 });
        fx.burst?.(pt.x, pt.y, { r: 38, spikes: 12, life: 0.34 });
        fx.sfx?.('pon', pt.x - pt.w * 0.25, pt.y - 44, { size: 84, rot: -0.08, life: 0.65 });
      });
    },
  },
  ink_steam: {
    id: 'ink_steam',
    mode: 'censor',
    cover: 'steam',
    accentColor: '#5a4fd8',
    badgeBg: '#1d1a4a',
    badgeText: '#ffffff',
    triggerImpact2d: (anchorEl) => {
      triggerAtAnchor(anchorEl, (fx, pt) => {
        fx.puff?.(pt.x - pt.w * 0.2, pt.y - 6, { size: 11, n: 4, vx: -14, vy: -24, life: 0.65 });
        fx.puff?.(pt.x + pt.w * 0.2, pt.y - 6, { size: 11, n: 4, vx: 14, vy: -24, life: 0.65 });
        fx.sfx?.('pon', pt.x - pt.w * 0.2, pt.y - 46, { size: 88, rot: 0.06, life: 0.7 });
      });
    },
  },
  ink_bar: {
    id: 'ink_bar',
    mode: 'censor',
    cover: 'bar',
    accentColor: '#1d1a4a',
    badgeBg: '#ff5fa8',
    badgeText: '#ffffff',
    triggerImpact2d: (anchorEl) => {
      triggerAtAnchor(anchorEl, (fx, pt) => {
        fx.slash?.(pt.x, pt.y, { len: Math.min(180, pt.w * 0.65), ang: -0.14, life: 0.36, thick: 12 });
        fx.burst?.(pt.x + pt.w * 0.25, pt.y, { r: 36, spikes: 10, life: 0.32 });
        fx.sfx?.('don', pt.x - pt.w * 0.2, pt.y - 48, { size: 96, rot: -0.1, life: 0.72 });
      });
    },
  },
  ink_tone: {
    id: 'ink_tone',
    mode: 'censor',
    cover: 'tone',
    accentColor: '#7a67e8',
    badgeBg: '#5a4fd8',
    badgeText: '#ffffff',
    triggerImpact2d: (anchorEl) => {
      triggerAtAnchor(anchorEl, (fx, pt) => {
        fx.ticks?.(pt.x, pt.y, { n: 5, r: 40, len: 14, dir: -Math.PI / 2, fan: 0.6, life: 0.42 });
        fx.ring?.(pt.x, pt.y, { rx: 54, ry: 18, life: 0.48 });
        fx.sfx?.('kachi', pt.x - pt.w * 0.2, pt.y - 46, { size: 90, rot: -0.06, life: 0.68 });
      });
    },
  },
  ink_mosaic: {
    id: 'ink_mosaic',
    mode: 'censor',
    cover: 'mosaic',
    accentColor: '#ff5fa8',
    badgeBg: '#1d1a4a',
    badgeText: '#ff5fa8',
    triggerImpact2d: (anchorEl) => {
      triggerAtAnchor(anchorEl, (fx, pt) => {
        fx.shards?.(pt.x, pt.y, { n: 8, speed: 170, size: 4.5, life: 0.6, dir: -Math.PI / 2, arc: Math.PI });
        fx.sfx?.('kachi', pt.x - pt.w * 0.2, pt.y - 46, { size: 88, rot: -0.08, life: 0.68 });
      });
    },
  },
};

export function getInk2dEffect(styleId?: string | null): Ink2dEffectDef {
  const safeId = sanitizeCosmeticForSlot(styleId ?? DEFAULT_INK_ITEM_ID, 'ink') as InkItemId;
  return INK_2D_EFFECTS[safeId] ?? INK_2D_EFFECTS.ink_classic;
}

export const ClassicInkSplatOverlay: React.FC<{ inkedRemaining: number }> = ({ inkedRemaining }) => {
  const inkOpacity = inkedRemaining < 1.2 ? Math.max(0.25, inkedRemaining / 1.2) : 1;
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-[3px] rounded-[12px] overflow-hidden z-10 select-none"
      style={{ opacity: inkOpacity }}
    >
      <svg viewBox="0 0 400 56" preserveAspectRatio="none" className="w-full h-full block">
        <rect x="0" y="0" width="400" height="56" fill="#ff2b8a" opacity="0.24" />
        <g stroke="#1d1a4a" strokeWidth="2.2">
          <ellipse cx="38" cy="27" rx="46" ry="25" fill="#ff2b8a" />
          <circle cx="8" cy="14" r="14" fill="#ffe600" />
          <ellipse cx="96" cy="30" rx="52" ry="26" fill="#00d9ff" />
          <circle cx="136" cy="14" r="17" fill="#ff6b00" />
          <ellipse cx="164" cy="34" rx="48" ry="24" fill="#9dff00" />
          <ellipse cx="222" cy="24" rx="54" ry="27" fill="#9b51e0" />
          <circle cx="256" cy="40" r="16" fill="#ffe600" />
          <ellipse cx="288" cy="28" rx="48" ry="26" fill="#ff6b00" />
          <ellipse cx="346" cy="29" rx="52" ry="27" fill="#00d9ff" />
          <circle cx="386" cy="18" r="18" fill="#ff2b8a" />
          <circle cx="66" cy="42" r="14" fill="#9b51e0" />
          <circle cx="195" cy="13" r="13" fill="#ff2b8a" />
          <circle cx="318" cy="12" r="14" fill="#9dff00" />
        </g>
        <g fill="#ffffff" opacity="0.32">
          <ellipse cx="28" cy="18" rx="12" ry="4" transform="rotate(-12 28 18)" />
          <ellipse cx="104" cy="22" rx="16" ry="4" transform="rotate(8 104 22)" />
          <ellipse cx="218" cy="17" rx="14" ry="4" transform="rotate(-8 218 17)" />
          <ellipse cx="342" cy="20" rx="15" ry="4" transform="rotate(10 342 20)" />
        </g>
      </svg>
      <span className="absolute right-2 top-1/2 -translate-y-1/2 px-1.5 py-0.5 rounded-md bg-[#1d1a4a] text-white font-num text-[11px] font-black leading-none border border-white/70">
        Mực {Math.ceil(inkedRemaining)}s
      </span>
    </div>
  );
};

export interface SakugaCensorFieldHandle {
  focus: () => void;
  clear: () => void;
  getElement: () => HTMLElement | null;
}

type SakugaCensorHostElement = HTMLElement & {
  value?: string;
  disabled?: boolean;
  cover?: string;
  revealed?: boolean;
  inp?: HTMLInputElement;
};

interface SakugaCensorFieldProps {
  value: string;
  cover: SakugaCensorCover;
  placeholder?: string;
  label?: string;
  maxLength?: number;
  disabled?: boolean;
  peek?: 'none' | 'hold' | 'toggle';
  revealed?: boolean;
  inkedRemaining?: number;
  badgeBg?: string;
  badgeText?: string;
  prematureLock?: boolean;
  onChange: (value: string) => void;
  onSubmit?: () => void;
  onPrematureKey?: (key: string) => void;
  className?: string;
  style?: React.CSSProperties;
}

export const SakugaCensorField = React.forwardRef<SakugaCensorFieldHandle, SakugaCensorFieldProps>(
  (
    {
      value,
      cover,
      placeholder,
      label,
      maxLength,
      disabled = false,
      peek = 'none',
      revealed = false,
      inkedRemaining = 0,
      badgeBg = '#1d1a4a',
      badgeText = '#ffffff',
      prematureLock = false,
      onChange,
      onSubmit,
      onPrematureKey,
      className,
      style,
    },
    ref,
  ) => {
    const elRef = useRef<SakugaCensorHostElement>(null);
    const propsRef = useRef({
      maxLength,
      prematureLock,
      onChange,
      onSubmit,
      onPrematureKey,
    });
    propsRef.current = { maxLength, prematureLock, onChange, onSubmit, onPrematureKey };

    useImperativeHandle(ref, () => ({
      focus: () => {
        const el = elRef.current;
        if (!el) return;
        if (el.inp && typeof el.inp.focus === 'function') {
          el.inp.focus();
        } else {
          el.focus();
        }
      },
      clear: () => {
        if (elRef.current) elRef.current.value = '';
        propsRef.current.onChange('');
      },
      getElement: () => elRef.current,
    }));

    useEffect(() => {
      const el = elRef.current;
      if (!el) return;
      if ((el.value ?? '') !== value) {
        el.value = value;
        el.setAttribute('value', value);
      }
    }, [value]);

    useEffect(() => {
      const el = elRef.current;
      if (!el) return;
      el.setAttribute('cover', cover);
      if (peek === 'none') {
        el.setAttribute('peek', 'none');
      } else if (peek === 'hold') {
        el.setAttribute('peek', 'hold');
      } else {
        el.removeAttribute('peek');
      }
      el.toggleAttribute('revealed', revealed);
      el.toggleAttribute('disabled', disabled);
    }, [cover, peek, revealed, disabled]);

    useEffect(() => {
      const el = elRef.current;
      if (!el) return;

      const handleInput = (evt: Event) => {
        const raw =
          typeof el.value === 'string'
            ? el.value
            : (evt.target as HTMLInputElement | null)?.value ?? '';
        const limit = propsRef.current.maxLength;
        const nextVal = typeof limit === 'number' && limit > 0 ? raw.slice(0, limit) : raw;
        if (nextVal !== raw) {
          el.value = nextVal;
        }
        if (propsRef.current.prematureLock) {
          propsRef.current.onPrematureKey?.('input');
        }
        propsRef.current.onChange(nextVal);
      };

      const handleKeyDown = (evt: KeyboardEvent) => {
        if (propsRef.current.prematureLock) {
          if (evt.key === 'Enter') {
            evt.preventDefault();
            return;
          }
          if (evt.key.length === 1 && !evt.ctrlKey && !evt.metaKey && !evt.altKey) {
            propsRef.current.onPrematureKey?.(evt.key);
          }
          return;
        }
        if (evt.key === 'Enter') {
          evt.preventDefault();
          propsRef.current.onSubmit?.();
        }
      };

      el.addEventListener('input', handleInput);
      el.addEventListener('change', handleInput);
      el.addEventListener('keydown', handleKeyDown as EventListener);
      return () => {
        el.removeEventListener('input', handleInput);
        el.removeEventListener('change', handleInput);
        el.removeEventListener('keydown', handleKeyDown as EventListener);
      };
    }, []);

    const showBadge = inkedRemaining > 0;

    return (
      <div
        className={`relative w-[var(--sk-input-width,230px)] max-w-full ${className ?? ''}`}
        style={style}
      >
        <sakuga-censor
          ref={elRef as React.Ref<HTMLElement>}
          cover={cover}
          peek={peek === 'toggle' ? undefined : peek}
          revealed={revealed ? true : undefined}
          disabled={disabled ? true : undefined}
          label={label || 'Đáp án'}
          placeholder={placeholder}
          style={{ '--sk-input-width': '100%', display: 'block', width: '100%' } as React.CSSProperties}
        />
        {showBadge && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 z-20 px-1.5 py-0.5 rounded-md font-num text-[11px] font-black leading-none border border-white/80"
            style={{ backgroundColor: badgeBg, color: badgeText }}
          >
            Mực {Math.ceil(inkedRemaining)}s
          </span>
        )}
      </div>
    );
  },
);
SakugaCensorField.displayName = 'SakugaCensorField';
