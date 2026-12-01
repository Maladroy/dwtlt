import React, { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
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


const INK = '#1d1a4a';     // the splat
const RIM = '#5a4fd8';     // violet outline around the whole shape
const SHEEN = '#8f8df7';   // gloss strokes
const SHADOW = '#b8b3ff';  // hard offset shadow
const PINK = '#ff5fa8';    // the one hot colour, on two drops
const RIM_W = 3;           // px of rim
const RECEDE = 1.2;        // seconds the ink takes to shrink away at the end

const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

const seeded = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

interface Blob { x: number; y: number; r: number; pos: number }
interface Drip { x: number; y0: number; y1: number; w: number; pos: number }
interface Drop extends Blob { pink: boolean }
interface Gloss { d: string; ox: number; oy: number; pos: number }
interface Splat { blobs: Blob[]; drips: Drip[]; drops: Drop[]; gloss: Gloss[] }

/** The layout for a w x h field. Same size and seed always give the same splat. */
function makeSplat(w: number, h: number, seed: number): Splat {
  const rand = seeded(seed), jit = (a: number) => (rand() - 0.5) * 2 * a;

  // The body: round blobs along the field, big enough to cover it edge to edge. They overshoot the frame a few pixels.
  const blobs: Blob[] = [], edge = h * 0.52, span = Math.max(0, w - edge * 2), n = Math.max(1, Math.ceil(span / (h * 0.46)));
  for (let i = 0; i <= n; i++) {
    const x = edge + (span * i) / n + (i && i < n ? jit(h * 0.06) : 0);
    blobs.push({ x, y: h / 2 + jit(h * 0.06), r: h * (0.57 + rand() * 0.16), pos: x / w });
  }
  const bodyCount = blobs.length;
  // Caps in the four corners: the field's own rounded border must never peek out from under the ink.
  for (const [cx, pos] of [[h * 0.26, h * 0.26 / w], [w - h * 0.26, 1 - h * 0.26 / w]] as const) {
    blobs.push({ x: cx, y: h * 0.27, r: h * 0.3, pos }, { x: cx, y: h * 0.73, r: h * 0.3, pos });
  }
  // Lumps on the top and bottom edge, so the outline isn't a clean bar.
  for (let x = h * (0.5 + rand() * 0.3); x < w - h * 0.3; x += h * (0.8 + rand() * 0.8)) {
    blobs.push({ x, y: rand() < 0.5 ? h * 0.03 : h * 0.97, r: h * (0.14 + rand() * 0.12), pos: x / w });
  }

  // Drips run down from the bottom edge, each with a drop falling off the end of some.
  const drips: Drip[] = [], drops: Drop[] = [], count = Math.min(5, Math.max(2, Math.round(w / 130)));
  for (let i = 0; i < count; i++) {
    const x = (w * (i + 0.5 + jit(0.22))) / count, y1 = h * (1.15 + rand() * 0.3);
    drips.push({ x, y0: h * 0.7, y1, w: h * (0.07 + rand() * 0.04), pos: x / w });
    if (rand() < 0.6) drops.push({ x: x + jit(2), y: y1 + h * (0.22 + rand() * 0.14), r: h * (0.04 + rand() * 0.03), pos: x / w, pink: false });
  }
  // Flecks thrown over the top edge and off both ends.
  const flecks = Math.max(4, Math.round(w / 70));
  for (let i = 0; i < flecks; i++) {
    const side = rand();
    const x = side < 0.7 ? rand() * w : side < 0.85 ? -h * (0.14 + rand() * 0.14) : w + h * (0.14 + rand() * 0.14);
    const y = side < 0.7 ? -h * (0.12 + rand() * 0.12) : h * (0.2 + rand() * 0.6);
    drops.push({ x, y, r: h * (0.04 + rand() * 0.04), pos: Math.min(1, Math.max(0, x / w)), pink: false });
  }
  // Two pink drops, spread apart: the only hot colour.
  const pinkable = drops.map((_, i) => i);
  for (const k of [Math.floor(pinkable.length * 0.25), Math.floor(pinkable.length * 0.75)]) if (drops[k]) drops[k].pink = true;

  // Gloss: a short curved stroke and a dot on the upper left of some blobs, not all.
  const gloss: Gloss[] = [];
  for (let i = 0; i < bodyCount; i += 2 + (rand() < 0.5 ? 1 : 0)) {
    const b = blobs[i], k = 0.75 + rand() * 0.5;
    gloss.push({ d: `M ${b.x - b.r * 0.5 * k} ${b.y - b.r * 0.15} Q ${b.x - b.r * 0.42 * k} ${b.y - b.r * 0.5} ${b.x - b.r * 0.08 * k} ${b.y - b.r * 0.58} M ${b.x + b.r * 0.06} ${b.y - b.r * 0.6} L ${b.x + b.r * 0.08} ${b.y - b.r * 0.6}`, ox: b.x, oy: b.y, pos: b.pos });
  }
  return { blobs, drips, drops, gloss };
}

function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ w: 400, h: 56 });
  useIsoLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setSize((s) => (s.w === el.offsetWidth && s.h === el.offsetHeight ? s : { w: el.offsetWidth, h: el.offsetHeight }));
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size] as const;
}

function usePrefersReducedMotion() {
  const [calm, setCalm] = useState(false);
  useEffect(() => {
    const q = window.matchMedia('(prefers-reduced-motion: reduce)');
    setCalm(q.matches);
    const on = () => setCalm(q.matches);
    q.addEventListener('change', on);
    return () => q.removeEventListener('change', on);
  }, []);
  return calm;
}

export const ClassicInkSplatOverlay: React.FC<{ inkedRemaining: number; seed?: number }> = ({ inkedRemaining, seed = 7 }) => {
  const [ref, { w, h }] = useSize<HTMLDivElement>();
  const calm = usePrefersReducedMotion();
  const [armed, setArmed] = useState(false);     // false for the first frame, so the ink pops on from nothing
  const [settled, setSettled] = useState(false); // after the pop, the left-to-right stagger stops
  useEffect(() => {
    const a = requestAnimationFrame(() => requestAnimationFrame(() => setArmed(true)));
    const b = window.setTimeout(() => setSettled(true), 700);
    return () => { cancelAnimationFrame(a); clearTimeout(b); };
  }, []);

  const splat = useMemo(() => makeSplat(w, h, seed), [w, h, seed]);
  if (inkedRemaining <= 0) return null;

  const c = Math.min(1, inkedRemaining / RECEDE);   // 1 until the last RECEDE seconds, then down to 0
  const live = armed || calm;
  // How much of a piece is showing: pieces on the left leave first. Pops on with overshoot, leaves with an ease-in.
  const piece = (pos: number, ox: number, oy: number): React.CSSProperties => {
    const s = live ? Math.min(1, Math.max(0, c * 1.6 - (1 - pos) * 0.6)) : 0;
    return {
      transform: `scale(${s})`, transformBox: 'view-box', transformOrigin: `${ox}px ${oy}px`,
      transition: calm ? 'none' : c < 1 ? 'transform 240ms ease-in' : 'transform 340ms cubic-bezier(.34,1.56,.64,1)',
      transitionDelay: calm || settled || c < 1 ? '0ms' : `${Math.round(pos * 90)}ms`,
    };
  };

  /** Every shape once per pass: shadow, then rim (a bigger copy in the rim colour), then ink. Rim-then-ink makes one outline around the union. */
  const shapes = (pass: 'shadow' | 'rim' | 'ink') => {
    const grow = pass === 'ink' ? 0 : RIM_W, fill = pass === 'shadow' ? SHADOW : pass === 'rim' ? RIM : INK;
    return (
      <>
        {splat.blobs.map((b, i) => <circle key={`b${i}`} cx={b.x} cy={b.y} r={b.r + grow} fill={fill} style={piece(b.pos, b.x, b.y)} />)}
        {splat.drips.map((d, i) => (
          <g key={`d${i}`} style={piece(d.pos, d.x, d.y0)}>
            <line x1={d.x} y1={d.y0} x2={d.x} y2={d.y1} stroke={fill} strokeWidth={d.w + grow * 2} strokeLinecap="round" />
            <circle cx={d.x} cy={d.y1} r={d.w * 0.85 + grow} fill={fill} />
          </g>
        ))}
        {splat.drops.map((d, i) => (
          <circle key={`p${i}`} cx={d.x} cy={d.y} r={d.r + grow * 0.7} fill={pass === 'ink' && d.pink ? PINK : fill} style={piece(d.pos, d.x, d.y)} />
        ))}
      </>
    );
  };

  return (
    <div ref={ref} aria-hidden="true" className="pointer-events-none absolute inset-0 z-10 select-none">
      <svg width={w} height={h} className="absolute left-0 top-0 block" style={{ overflow: 'visible' }}>
        <g transform="translate(3 4)">{shapes('shadow')}</g>
        {shapes('rim')}
        {shapes('ink')}
        {splat.gloss.map((g, i) => (
          <path key={`g${i}`} d={g.d} fill="none" stroke={SHEEN} strokeWidth={2.2} strokeLinecap="round" style={piece(g.pos, g.ox, g.oy)} />
        ))}
      </svg>
      {/* <span className="absolute right-3 top-1/2 -translate-y-1/2 rounded-lg border-2 border-[#1d1a4a] bg-white px-2 py-[3px] font-num text-[11px] font-black leading-none text-[#1d1a4a] shadow-[2px_3px_0_#b8b3ff]">
        Mực {Math.ceil(inkedRemaining)}s
      </span> */}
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
  slamOnMount?: boolean;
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
      slamOnMount = false,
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
    // starts uncovered, then flips to covered so the cover slams on
    const [armed, setArmed] = useState(slamOnMount);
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
      el.setAttribute('peek', 'none');
      el.toggleAttribute('revealed', armed);
      el.toggleAttribute('disabled', disabled);
    }, [cover, armed, disabled]);

    useEffect(() => {
      if (!slamOnMount) return;
      const id = window.setTimeout(() => setArmed(false), 80);
      return () => window.clearTimeout(id);
    }, [slamOnMount]);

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
          peek="none"
          revealed={armed ? true : undefined}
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