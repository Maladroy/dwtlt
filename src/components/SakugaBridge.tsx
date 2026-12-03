import React, { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import {
  ClassicInkSplatOverlay,
  getInk2dEffect,
  SakugaCensorField,
  SakugaCensorFieldHandle,
} from '../vfx/inkEffects2d';

type SakugaIntrinsicElements = {
  'sakuga-tooltip': React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement> & {
    text?: string;
    label?: string;
  };
  'sakuga-slider': React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement> & {
    value?: string | number;
    min?: string | number;
    max?: string | number;
    step?: string | number;
    unit?: string;
    label?: string;
    disabled?: boolean;
  };
  'sakuga-toggle': React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement> & {
    checked?: boolean;
    disabled?: boolean;
    label?: string;
  };
  'sakuga-censor': React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement> & {
    value?: string;
    placeholder?: string;
    disabled?: boolean;
    label?: string;
    revealed?: boolean;
    cover?: 'steam' | 'bar' | 'tone' | 'mosaic';
    peek?: 'none' | 'hold' | string;
    type?: string;
  };
  'sakuga-toast': React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement> & {
    duration?: string | number;
    message?: string;
    variant?: SakugaToastVariant;
  };
  'sakuga-button': React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement> & {
    variant?: 'primary' | 'secondary';
    disabled?: boolean;
    type?: 'button' | 'submit';
  };
};

declare global {
  namespace JSX {
    interface IntrinsicElements extends SakugaIntrinsicElements { }
  }
}

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements extends SakugaIntrinsicElements { }
  }
}

type SakugaFxApi = {
  at?: (el: Element, fx?: number, fy?: number) => { x: number; y: number; w: number; h: number };
  burst?: (x: number, y: number, opts?: Record<string, unknown>) => void;
  kira?: (x: number, y: number, opts?: Record<string, unknown>) => void;
  ticks?: (x: number, y: number, opts?: Record<string, unknown>) => void;
  puff?: (x: number, y: number, opts?: Record<string, unknown>) => void;
  ring?: (x: number, y: number, opts?: Record<string, unknown>) => void;
};

function getSakugaFx(): SakugaFxApi | undefined {
  return (window as unknown as { SakugaFX?: SakugaFxApi }).SakugaFX;
}

export interface SakugaButtonHandle {
  done: (hold?: number) => void;
  impact: () => void;
}

interface SakugaButtonProps {
  children: React.ReactNode;
  variant?: 'primary' | 'secondary';
  disabled?: boolean;
  onClick?: () => void;
  stageTransition?: boolean;
  className?: string;
  style?: React.CSSProperties;
}

export const SakugaButton = React.forwardRef<SakugaButtonHandle, SakugaButtonProps>(
  ({ children, variant = 'primary', disabled = false, onClick, stageTransition, className, style }, ref) => {
    const btnRef = useRef<HTMLButtonElement>(null);
    const [popActive, setPopActive] = useState(false);
    const popTimerRef = useRef<number | null>(null);

    useEffect(() => {
      return () => {
        if (popTimerRef.current !== null) window.clearTimeout(popTimerRef.current);
      };
    }, []);

    const triggerButtonFx = (kind: 'done' | 'impact', holdSec = 0.6) => {
      const btn = btnRef.current;
      const fx = getSakugaFx();
      if (btn && fx?.at) {
        const pt = fx.at(btn);
        if (kind === 'done') {
          fx.kira?.(pt.x + pt.w * 0.36, pt.y - pt.h * 0.32, { r: 13, life: 0.55 });
          fx.ticks?.(pt.x, pt.y - pt.h * 0.45, { n: 3, r: 10, len: 11, dir: -Math.PI / 2, life: 0.4 });
        } else {
          fx.burst?.(pt.x, pt.y, { r: 34, spikes: 11, life: 0.32 });
        }
      }
      setPopActive(true);
      if (popTimerRef.current !== null) window.clearTimeout(popTimerRef.current);
      popTimerRef.current = window.setTimeout(() => {
        setPopActive(false);
      }, Math.min(360, Math.round(holdSec * 220)));
    };

    useImperativeHandle(ref, () => ({
      done: (hold = 1.6) => triggerButtonFx('done', hold),
      impact: () => triggerButtonFx('impact', 0.4),
    }));

    const variantClasses =
      variant === 'secondary'
        ? 'bg-white text-[#1d1a4a] hover:bg-[#f4f2fc]'
        : 'bg-[#8f8df7] text-white hover:bg-[#7f7cf5]';

    return (
      <button
        ref={btnRef}
        type="button"
        disabled={disabled}
        data-stage-transition={stageTransition ? '' : undefined}
        onClick={() => {
          if (disabled) return;
          const btn = btnRef.current;
          const fx = getSakugaFx();
          if (btn && fx?.at) {
            const pt = fx.at(btn);
            fx.ticks?.(pt.x + pt.w * 0.34, pt.y - pt.h * 0.34, {
              n: 3,
              r: 6,
              len: 9,
              dir: -0.75,
              life: 0.32,
            });
          }
          onClick?.();
        }}
        className={`relative inline-flex items-center justify-center gap-1.5 px-[18px] py-[10px] border-[3.2px] border-[#1d1a4a] rounded-[15px] shadow-[5px_6px_0_#b8b3ff] font-display text-[15px] font-extrabold leading-none whitespace-nowrap shrink-0 select-none transition-all duration-100 cursor-pointer active:translate-x-[2px] active:translate-y-[2px] active:shadow-[3px_4px_0_#b8b3ff] focus-visible:outline-[2.5px] focus-visible:outline-[#ff5fa8] focus-visible:outline-offset-[3px] disabled:opacity-50 disabled:cursor-not-allowed disabled:shadow-[3px_4px_0_#d8d4f5] disabled:active:translate-x-0 disabled:active:translate-y-0 ${variantClasses} ${popActive ? 'scale-[1.06] ring-2 ring-[#ff5fa8]' : ''
          } ${className ?? ''}`}
        style={style}
      >
        {children}
      </button>
    );
  },
);
SakugaButton.displayName = 'SakugaButton';

type SakugaButtonHostElement = HTMLElement & {
  disabled?: boolean;
  done?: (hold?: number) => void;
  impact?: () => void;
};

export const SakugaPrimaryButton = React.forwardRef<SakugaButtonHandle, SakugaButtonProps>(
  ({ children, variant = 'primary', disabled = false, onClick, stageTransition, className, style }, ref) => {
    const elRef = useRef<SakugaButtonHostElement>(null);

    useEffect(() => {
      elRef.current?.toggleAttribute('disabled', disabled);
    }, [disabled]);

    useImperativeHandle(
      ref,
      () => ({
        done: (hold = 1.6) => {
          elRef.current?.done?.(hold);
        },
        impact: () => {
          elRef.current?.impact?.();
        },
      }),
      [],
    );

    return (
      <sakuga-button
        ref={elRef as React.Ref<HTMLElement>}
        variant={variant === 'secondary' ? 'secondary' : undefined}
        disabled={disabled ? true : undefined}
        data-stage-transition={stageTransition ? '' : undefined}
        onClick={() => {
          if (disabled) return;
          onClick?.();
        }}
        className={className}
        style={style}
      >
        {children}
      </sakuga-button>
    );
  },
);
SakugaPrimaryButton.displayName = 'SakugaPrimaryButton';

export interface SakugaInputHandle {
  focus: () => void;
  clear: () => void;
}

interface SakugaInputProps {
  value: string;
  placeholder?: string;
  label?: string;
  maxLength?: number;
  disabled?: boolean;
  inkedRemaining?: number;
  inkStyleId?: string | null;
  showTimer?: boolean;
  onChange: (value: string) => void;
  onSubmit?: () => void;
  prematureLock?: boolean;
  className?: string;
  style?: React.CSSProperties;
}

export const SakugaInput = React.forwardRef<SakugaInputHandle, SakugaInputProps>(
  (
    {
      value,
      placeholder,
      label,
      maxLength,
      disabled = false,
      inkedRemaining = 0,
      inkStyleId = null,
      onChange,
      onSubmit,
      prematureLock = false,
      className,
      style,
    },
    ref,
  ) => {
    const inpRef = useRef<HTMLInputElement>(null);
    const censorRef = useRef<SakugaCensorFieldHandle>(null);
    const wrapRef = useRef<HTMLDivElement>(null);
    const wasFocusedRef = useRef(false);

    const showInkOverlay = inkedRemaining > 0;
    const inkEffect = getInk2dEffect(inkStyleId);
    const useSakugaCensorCover = showInkOverlay && inkEffect.mode === 'censor' && Boolean(inkEffect.cover);

    const focus = () => {
      if (useSakugaCensorCover) censorRef.current?.focus();
      else inpRef.current?.focus();
    };

    // Ink styles may swap the native field for a shadow-DOM field. Restore focus
    // only when the field had it, not when a player is using another control.
    useLayoutEffect(() => {
      if (wasFocusedRef.current && !disabled && document.activeElement === document.body) focus();
    }, [useSakugaCensorCover, disabled]);

    const prevInkedRef = useRef(showInkOverlay);
    useEffect(() => {
      if (showInkOverlay && !prevInkedRef.current && !useSakugaCensorCover) {
        inkEffect.triggerImpact2d(wrapRef.current);
      }
      prevInkedRef.current = showInkOverlay;
    }, [showInkOverlay, useSakugaCensorCover, inkEffect]);

    useImperativeHandle(ref, () => ({
      focus,
      clear: () => {
        onChange('');
      },
    }), [useSakugaCensorCover, onChange]);

    return (
      <div ref={wrapRef} className="relative w-[var(--sk-input-width,230px)] max-w-full" style={style}
        onFocusCapture={() => { wasFocusedRef.current = true; }}
        onBlurCapture={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) wasFocusedRef.current = false;
        }}>
        {useSakugaCensorCover && inkEffect.cover ? (
          <SakugaCensorField
            ref={censorRef}
            value={value}
            cover={inkEffect.cover}
            placeholder={placeholder}
            label={label || 'Đáp án'}
            maxLength={maxLength}
            disabled={disabled}
            badgeBg={inkEffect.badgeBg}
            badgeText={inkEffect.badgeText}
            prematureLock={prematureLock}
            onChange={onChange}
            onSubmit={onSubmit}
            className={className}
            style={{ '--sk-input-width': '100%' } as React.CSSProperties}
          />
        ) : (
          <>
            <input
              ref={inpRef}
              type="text"
              value={value}
              placeholder={placeholder}
              aria-label={label || 'Text'}
              maxLength={maxLength}
              autoComplete="off"
              disabled={disabled}
              onChange={(e) => onChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                  e.preventDefault();
                  if (!prematureLock) onSubmit?.();
                }
              }}
              className={`w-full px-4 py-[11px] border-[3.2px] border-[#1d1a4a] rounded-[15px] bg-white shadow-[6px_7px_0_#b8b3ff] font-semibold text-base outline-none focus-visible:outline-[2.5px] focus-visible:outline-[#ff5fa8] focus-visible:outline-offset-[3px] disabled:opacity-50 ${showInkOverlay
                ? 'text-transparent caret-transparent placeholder:text-transparent select-none [-webkit-text-security:disc]'
                : 'text-[#1d1a4a] placeholder:text-[#8580b0] caret-[#1d1a4a]'
                } ${className ?? ''}`}
            />
            {showInkOverlay && <ClassicInkSplatOverlay inkedRemaining={inkedRemaining} />}
          </>
        )}
      </div>
    );
  },
);
SakugaInput.displayName = 'SakugaInput';

export type SakugaToastVariant = 'default' | 'success' | 'error' | 'warning' | 'info';

export interface SakugaToastHandle {
  show: (text: string, variant?: SakugaToastVariant) => void;
  hide: () => void;
}

type SakugaToastHostElement = HTMLElement & {
  show?: (
    text?: string,
    opts?: SakugaToastVariant | { variant?: SakugaToastVariant },
  ) => void;
  hide?: () => void;
  open?: boolean;
};

export const SakugaToast = React.forwardRef<
  SakugaToastHandle,
  { duration?: number; variant?: SakugaToastVariant; className?: string; style?: React.CSSProperties }
>(({ duration = 2.6, variant = 'default', className, style }, ref) => {
  const elRef = useRef<SakugaToastHostElement>(null);

  useImperativeHandle(
    ref,
    () => ({
      show: (text: string, nextVariant?: SakugaToastVariant) => {
        const el = elRef.current;
        if (!el) return;
        const resolvedVariant = nextVariant ?? variant ?? 'default';
        el.setAttribute('message', text);
        el.setAttribute('variant', resolvedVariant);
        el.show?.(text, resolvedVariant);
      },
      hide: () => {
        elRef.current?.hide?.();
      },
    }),
    [variant],
  );

  return (
    <sakuga-toast
      ref={elRef as React.Ref<HTMLElement>}
      duration={duration}
      variant={variant}
      className={className}
      style={style}
    />
  );
});
SakugaToast.displayName = 'SakugaToast';

export const SakugaTooltip: React.FC<{
  text: string;
  label?: string;
  children?: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
}> = ({ text, label, children, className, style }) => {
  return (
    <sakuga-tooltip text={text} label={label} className={className} style={style}>
      {children}
    </sakuga-tooltip>
  );
};

interface SakugaSliderProps {
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  label: string;
  disabled?: boolean;
  onChange: (val: number) => void;
  className?: string;
  style?: React.CSSProperties;
}

export const SakugaSlider: React.FC<SakugaSliderProps> = ({
  value,
  min,
  max,
  step = 1,
  unit = '',
  label,
  disabled = false,
  onChange,
  className,
  style,
}) => {
  const elRef = useRef<HTMLElement & { value: string }>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    const el = elRef.current;
    if (!el) return;
    if (Number(el.value) !== value) {
      el.value = String(value);
    }
  }, [value]);

  useEffect(() => {
    const el = elRef.current;
    if (!el) return;
    const handle = () => {
      onChangeRef.current(Number(el.value));
    };
    el.addEventListener('input', handle);
    el.addEventListener('change', handle);
    return () => {
      el.removeEventListener('input', handle);
      el.removeEventListener('change', handle);
    };
  }, []);

  useEffect(() => {
    elRef.current?.toggleAttribute('disabled', disabled);
  }, [disabled]);

  return (
    <sakuga-slider
      ref={elRef as React.Ref<HTMLElement>}
      value={value}
      min={min}
      max={max}
      step={step}
      unit={unit}
      label={label}
      className={className}
      style={style}
    />
  );
};

export const SakugaCheckbox: React.FC<{
  checked: boolean;
  children: React.ReactNode;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  className?: string;
  style?: React.CSSProperties;
}> = ({ checked, children, disabled = false, onChange, className, style }) => {
  const boxRef = useRef<HTMLSpanElement>(null);

  return (
    <label
      className={`flex items-start gap-3 select-none ${disabled ? 'opacity-70 cursor-not-allowed' : 'cursor-pointer'
        } ${className ?? ''}`}
      style={style}
    >
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => {
          const next = e.target.checked;
          if (next && boxRef.current) {
            const fx = getSakugaFx();
            if (fx?.at) {
              const pt = fx.at(boxRef.current);
              fx.ticks?.(pt.x, pt.y, { n: 2, r: 7, len: 5, dir: -Math.PI / 4, life: 0.22 });
            }
          }
          onChange(next);
        }}
        className="sr-only"
      />
      <span
        ref={boxRef}
        aria-hidden="true"
        className={`mt-0.5 w-6 h-6 rounded-[8px] border-[2.8px] border-[#1d1a4a] flex items-center justify-center shrink-0 transition-all shadow-[2px_3px_0_#b8b3ff] ${checked ? 'bg-[#8f8df7] text-white' : 'bg-white text-transparent'
          }`}
      >
        <svg viewBox="0 0 16 16" className="w-3.5 h-3.5 stroke-current" fill="none" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
          <polyline points="3.2 8.5 6.8 12 13 4.5" />
        </svg>
      </span>
      <span className="flex-1 min-w-0">{children}</span>
    </label>
  );
};

export const SakugaToggle: React.FC<{
  checked: boolean;
  label: string;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  className?: string;
  style?: React.CSSProperties;
}> = ({ checked, label, disabled = false, onChange, className, style }) => {
  const elRef = useRef<HTMLElement & { checked: boolean; disabled: boolean }>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    const el = elRef.current;
    if (!el) return;
    if (Boolean(el.checked) !== checked) {
      el.checked = checked;
    }
  }, [checked]);

  useEffect(() => {
    const el = elRef.current;
    if (!el) return;
    el.toggleAttribute('disabled', disabled);
  }, [disabled]);

  useEffect(() => {
    const el = elRef.current;
    if (!el) return;
    const handleChange = () => {
      onChangeRef.current(Boolean(el.checked));
    };
    el.addEventListener('change', handleChange);
    return () => {
      el.removeEventListener('change', handleChange);
    };
  }, []);

  return (
    <sakuga-toggle
      ref={elRef as React.Ref<HTMLElement>}
      label={label}
      checked={checked ? true : undefined}
      disabled={disabled ? true : undefined}
      className={className}
      style={style}
    />
  );
};