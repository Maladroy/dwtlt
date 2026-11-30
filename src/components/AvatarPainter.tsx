import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  Eraser,
  ImagePlus,
  Paintbrush,
  RotateCw,
  Trash2,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';

export type AvatarSide = 'front' | 'back';

interface AvatarPainterProps {
  value: string | null;
  side?: AvatarSide;
  onSideChange?: (side: AvatarSide) => void;
  onChange: (dataUrl: string | null) => void;
}

interface PendingImageState {
  img: HTMLImageElement;
  objectUrl: string;
  offsetX: number;
  offsetY: number;
  scale: number;
  baseScale: number;
  rotation: number;
}

interface HistoryEntry {
  side: AvatarSide;
  imageData: ImageData;
}

const BRUSH_PALETTE = [
  '#1d1a4a',
  '#ff5fa8',
  '#7a67e8',
  '#38bdf8',
  '#10b981',
  '#f59e0b',
  '#ef4444',
  '#ffffff',
];

const CANVAS_W = 256;
const CANVAS_H = 320;
const SHEET_W = CANVAS_W * 2;
const SHEET_H = CANVAS_H;
const SILHOUETTE_CENTER_X = 128;
const SILHOUETTE_CENTER_Y = 162;
const TARGET_BYTE_BUDGET = 68000;
const HARD_BYTE_LIMIT = 118000;

function createSideCanvas(): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = CANVAS_W;
  c.height = CANVAS_H;
  return c;
}

function hasCanvasInk(canvas: HTMLCanvasElement): boolean {
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;
  const pixels = ctx.getImageData(0, 0, CANVAS_W, CANVAS_H).data;
  for (let i = 3; i < pixels.length; i += 16) {
    if (pixels[i] > 8) return true;
  }
  return false;
}

function traceFullBodyClipPath(ctx: CanvasRenderingContext2D) {
  ctx.beginPath();
  // Head ellipse
  ctx.moveTo(128 + 53, 77);
  ctx.ellipse(128, 77, 53, 57, 0, 0, Math.PI * 2);

  // Torso contour
  ctx.moveTo(86, 154);
  ctx.bezierCurveTo(84, 146, 172, 146, 170, 154);
  ctx.lineTo(182, 246);
  ctx.bezierCurveTo(184, 268, 160, 278, 128, 278);
  ctx.bezierCurveTo(96, 278, 72, 268, 74, 246);
  ctx.closePath();

  // Left fist
  ctx.moveTo(40 + 20, 212);
  ctx.arc(40, 212, 20, 0, Math.PI * 2);

  // Right fist
  ctx.moveTo(216 + 20, 212);
  ctx.arc(216, 212, 20, 0, Math.PI * 2);

  // Left foot
  ctx.moveTo(88 + 22, 292);
  ctx.ellipse(88, 292, 22, 13, 0, 0, Math.PI * 2);

  // Right foot
  ctx.moveTo(168 + 22, 292);
  ctx.ellipse(168, 292, 22, 13, 0, 0, Math.PI * 2);
}

function drawPendingImage(ctx: CanvasRenderingContext2D, pending: PendingImageState) {
  const drawW = pending.img.width * pending.scale;
  const drawH = pending.img.height * pending.scale;
  ctx.save();
  ctx.translate(SILHOUETTE_CENTER_X + pending.offsetX, SILHOUETTE_CENTER_Y + pending.offsetY);
  ctx.rotate(pending.rotation);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(pending.img, -drawW / 2, -drawH / 2, drawW, drawH);
  ctx.restore();
}

function encodeCompressedAvatar(sourceCanvas: HTMLCanvasElement): string {
  const tryEncode = (src: HTMLCanvasElement, mime: string, q?: number) =>
    q !== undefined ? src.toDataURL(mime, q) : src.toDataURL(mime);

  let url = tryEncode(sourceCanvas, 'image/webp', 0.72);
  if (url.startsWith('data:image/webp') && url.length <= TARGET_BYTE_BUDGET) {
    return url;
  }

  // Exact 1.6 aspect downscale tiers so Front/Back split stays crisp under server byte limits
  const sizes: [number, number, number][] = [
    [448, 280, 0.62],
    [384, 240, 0.54],
    [320, 200, 0.45],
    [256, 160, 0.4],
  ];
  for (const [w, h, q] of sizes) {
    const tmp = document.createElement('canvas');
    tmp.width = w;
    tmp.height = h;
    const tctx = tmp.getContext('2d');
    if (!tctx) continue;
    tctx.imageSmoothingEnabled = true;
    tctx.imageSmoothingQuality = 'high';
    tctx.drawImage(sourceCanvas, 0, 0, w, h);

    const webp = tryEncode(tmp, 'image/webp', q);
    if (webp.startsWith('data:image/webp') && webp.length <= HARD_BYTE_LIMIT) {
      return webp;
    }
    const png = tryEncode(tmp, 'image/png');
    if (png.length <= HARD_BYTE_LIMIT) {
      return png;
    }
    url = webp.startsWith('data:image/webp') ? webp : png;
  }

  if (url.length <= HARD_BYTE_LIMIT) return url;
  const fallbackPng = sourceCanvas.toDataURL('image/png');
  return fallbackPng.length <= HARD_BYTE_LIMIT ? fallbackPng : url.slice(0, HARD_BYTE_LIMIT);
}

export const AvatarPainter: React.FC<AvatarPainterProps> = ({
  value,
  side: controlledSide,
  onSideChange,
  onChange,
}) => {
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const frontCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const backCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const sheetCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const getSideBacking = useCallback((targetSide: AvatarSide): HTMLCanvasElement => {
    if (!frontCanvasRef.current) frontCanvasRef.current = createSideCanvas();
    if (!backCanvasRef.current) backCanvasRef.current = createSideCanvas();
    return targetSide === 'front' ? frontCanvasRef.current : backCanvasRef.current;
  }, []);

  const [internalSide, setInternalSide] = useState<AvatarSide>('front');
  const activeSide = controlledSide ?? internalSide;
  const activeSideRef = useRef<AvatarSide>(activeSide);
  activeSideRef.current = activeSide;

  const drawingRef = useRef(false);
  const lastPtRef = useRef<{ x: number; y: number } | null>(null);
  const historyRef = useRef<HistoryEntry[]>([]);
  const lastEmittedRef = useRef<string | null>(undefined as unknown as string | null);

  const [brushColor, setBrushColor] = useState('#1d1a4a');
  const [brushSize, setBrushSize] = useState<number>(7);
  const [tool, setTool] = useState<'brush' | 'eraser'>('brush');
  const [canUndo, setCanUndo] = useState(false);

  const [pendingImg, setPendingImg] = useState<PendingImageState | null>(null);
  const pendingImgRef = useRef<PendingImageState | null>(null);
  pendingImgRef.current = pendingImg;
  const dragImgRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    startOffsetX: number;
    startOffsetY: number;
  } | null>(null);

  const loadSideToVisible = useCallback(
    (targetSide: AvatarSide) => {
      const visible = canvasRef.current;
      const vctx = visible?.getContext('2d');
      if (!vctx) return;
      const backing = getSideBacking(targetSide);
      vctx.clearRect(0, 0, CANVAS_W, CANVAS_H);
      vctx.drawImage(backing, 0, 0, CANVAS_W, CANVAS_H);
    },
    [getSideBacking],
  );

  const syncVisibleToBacking = useCallback(
    (targetSide: AvatarSide) => {
      const visible = canvasRef.current;
      if (!visible) return;
      const backing = getSideBacking(targetSide);
      const bctx = backing.getContext('2d');
      if (!bctx) return;
      bctx.clearRect(0, 0, CANVAS_W, CANVAS_H);
      bctx.drawImage(visible, 0, 0, CANVAS_W, CANVAS_H);
    },
    [getSideBacking],
  );

  // Sync external value (e.g., initial mount, profile hydration, or external reset)
  useEffect(() => {
    if (value === lastEmittedRef.current) return;
    lastEmittedRef.current = value;

    const frontC = getSideBacking('front');
    const backC = getSideBacking('back');
    const fctx = frontC.getContext('2d');
    const bctx = backC.getContext('2d');
    fctx?.clearRect(0, 0, CANVAS_W, CANVAS_H);
    bctx?.clearRect(0, 0, CANVAS_W, CANVAS_H);

    historyRef.current = [];
    setCanUndo(false);

    if (!value) {
      loadSideToVisible(activeSideRef.current);
      return;
    }

    const img = new Image();
    img.onload = () => {
      if (!img.width || !img.height) return;
      const hasTwoSides = img.width / img.height > 1.2;
      fctx?.clearRect(0, 0, CANVAS_W, CANVAS_H);
      bctx?.clearRect(0, 0, CANVAS_W, CANVAS_H);
      if (hasTwoSides) {
        const halfW = img.width / 2;
        fctx?.drawImage(img, 0, 0, halfW, img.height, 0, 0, CANVAS_W, CANVAS_H);
        bctx?.drawImage(img, halfW, 0, halfW, img.height, 0, 0, CANVAS_W, CANVAS_H);
      } else {
        fctx?.drawImage(img, 0, 0, CANVAS_W, CANVAS_H);
      }
      loadSideToVisible(activeSideRef.current);
    };
    img.src = value;
  }, [value, getSideBacking, loadSideToVisible]);

  // Reload visible canvas whenever activeSide changes externally or internally
  useEffect(() => {
    loadSideToVisible(activeSide);
  }, [activeSide, loadSideToVisible]);

  // Cleanup pending object URL on unmount
  useEffect(() => {
    return () => {
      if (pendingImgRef.current) {
        URL.revokeObjectURL(pendingImgRef.current.objectUrl);
      }
    };
  }, []);

  // Render live interactive image placement preview (ghost bounds + full-body clipped preview)
  useEffect(() => {
    const pCanvas = previewCanvasRef.current;
    const ctx = pCanvas?.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);
    if (!pendingImg) return;

    ctx.save();
    ctx.globalAlpha = 0.22;
    drawPendingImage(ctx, pendingImg);
    ctx.restore();

    ctx.save();
    traceFullBodyClipPath(ctx);
    ctx.clip();
    drawPendingImage(ctx, pendingImg);
    ctx.restore();

    // Subtle alignment guide lines over placed image
    ctx.save();
    ctx.strokeStyle = 'rgba(29, 26, 74, 0.35)';
    ctx.lineWidth = 2;
    traceFullBodyClipPath(ctx);
    ctx.stroke();
    ctx.restore();
  }, [pendingImg]);

  // Non-passive wheel listener on studio stage for Alt+Scroll zoom & Alt+Shift+Scroll rotate
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;

    const handleWheel = (e: WheelEvent) => {
      if (!pendingImgRef.current || !e.altKey) return;
      e.preventDefault();
      e.stopPropagation();

      const rawDelta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
      if (rawDelta === 0) return;

      if (e.shiftKey) {
        setPendingImg((prev) =>
          prev
            ? {
                ...prev,
                rotation: prev.rotation + rawDelta * 0.0032,
              }
            : null,
        );
      } else {
        const factor = Math.exp(-rawDelta * 0.0018);
        setPendingImg((prev) => {
          if (!prev) return null;
          const minScale = prev.baseScale * 0.2;
          const maxScale = prev.baseScale * 6;
          return {
            ...prev,
            scale: Math.max(minScale, Math.min(maxScale, prev.scale * factor)),
          };
        });
      }
    };

    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, []);

  const emitSheet = useCallback(() => {
    syncVisibleToBacking(activeSideRef.current);
    const frontC = getSideBacking('front');
    const backC = getSideBacking('back');

    if (!hasCanvasInk(frontC) && !hasCanvasInk(backC)) {
      lastEmittedRef.current = null;
      onChange(null);
      return;
    }

    if (!sheetCanvasRef.current) {
      const sc = document.createElement('canvas');
      sc.width = SHEET_W;
      sc.height = SHEET_H;
      sheetCanvasRef.current = sc;
    }
    const sheet = sheetCanvasRef.current;
    const sctx = sheet.getContext('2d');
    if (!sctx) return;

    sctx.clearRect(0, 0, SHEET_W, SHEET_H);
    sctx.drawImage(frontC, 0, 0, CANVAS_W, CANVAS_H);
    sctx.drawImage(backC, CANVAS_W, 0, CANVAS_W, CANVAS_H);

    const url = encodeCompressedAvatar(sheet);
    if (url.length <= HARD_BYTE_LIMIT) {
      lastEmittedRef.current = url;
      onChange(url);
    }
  }, [getSideBacking, onChange, syncVisibleToBacking]);

  const switchSide = useCallback(
    (nextSide: AvatarSide) => {
      if (nextSide === activeSideRef.current) return;
      syncVisibleToBacking(activeSideRef.current);
      if (controlledSide === undefined) {
        setInternalSide(nextSide);
      }
      onSideChange?.(nextSide);
    },
    [controlledSide, onSideChange, syncVisibleToBacking],
  );

  const getCanvasPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * CANVAS_W,
      y: ((e.clientY - rect.top) / rect.height) * CANVAS_H,
    };
  };

  const pushHistory = (targetSide: AvatarSide = activeSideRef.current) => {
    syncVisibleToBacking(activeSideRef.current);
    const ctx = getSideBacking(targetSide).getContext('2d');
    if (!ctx) return;
    historyRef.current.push({
      side: targetSide,
      imageData: ctx.getImageData(0, 0, CANVAS_W, CANVAS_H),
    });
    if (historyRef.current.length > 24) historyRef.current.shift();
    setCanUndo(historyRef.current.length > 0);
  };

  const drawSegment = (from: { x: number; y: number }, to: { x: number; y: number }) => {
    const ctx = canvasRef.current?.getContext('2d');
    if (!ctx) return;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = tool === 'eraser' ? brushSize * 1.9 : brushSize;
    if (tool === 'eraser') {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.strokeStyle = 'rgba(0,0,0,1)';
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = brushColor;
    }
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
    ctx.restore();
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    if (pendingImgRef.current) {
      dragImgRef.current = {
        pointerId: e.pointerId,
        startClientX: e.clientX,
        startClientY: e.clientY,
        startOffsetX: pendingImgRef.current.offsetX,
        startOffsetY: pendingImgRef.current.offsetY,
      };
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ignore synthetic events
      }
      return;
    }

    pushHistory(activeSideRef.current);
    const pt = getCanvasPoint(e);
    drawingRef.current = true;
    lastPtRef.current = pt;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore synthetic events
    }
    drawSegment(pt, { x: pt.x + 0.01, y: pt.y + 0.01 });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (dragImgRef.current && pendingImgRef.current) {
      const rect = e.currentTarget.getBoundingClientRect();
      const dx = ((e.clientX - dragImgRef.current.startClientX) / rect.width) * CANVAS_W;
      const dy = ((e.clientY - dragImgRef.current.startClientY) / rect.height) * CANVAS_H;
      const nextX = dragImgRef.current.startOffsetX + dx;
      const nextY = dragImgRef.current.startOffsetY + dy;
      setPendingImg((prev) => (prev ? { ...prev, offsetX: nextX, offsetY: nextY } : null));
      return;
    }

    if (!drawingRef.current || !lastPtRef.current) return;
    const pt = getCanvasPoint(e);
    drawSegment(lastPtRef.current, pt);
    lastPtRef.current = pt;
  };

  const finishPointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (dragImgRef.current) {
      dragImgRef.current = null;
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // ignore
      }
      return;
    }

    if (!drawingRef.current) return;
    drawingRef.current = false;
    lastPtRef.current = null;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
    emitSheet();
  };

  const handleUndo = () => {
    const prev = historyRef.current.pop();
    if (!prev) return;
    setCanUndo(historyRef.current.length > 0);
    const backing = getSideBacking(prev.side);
    const bctx = backing.getContext('2d');
    bctx?.putImageData(prev.imageData, 0, 0);

    if (prev.side !== activeSideRef.current) {
      activeSideRef.current = prev.side;
      if (controlledSide === undefined) {
        setInternalSide(prev.side);
      }
      onSideChange?.(prev.side);
    }
    loadSideToVisible(prev.side);
    emitSheet();
  };

  const handleClear = () => {
    const ctx = canvasRef.current?.getContext('2d');
    if (!ctx) return;
    pushHistory(activeSideRef.current);
    ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);
    emitSheet();
  };

  const handleCancelPendingImage = () => {
    setPendingImg((prev) => {
      if (prev) URL.revokeObjectURL(prev.objectUrl);
      return null;
    });
  };

  const handleApplyPendingImage = () => {
    const current = pendingImgRef.current;
    const ctx = canvasRef.current?.getContext('2d');
    if (!current || !ctx) return;

    pushHistory(activeSideRef.current);
    ctx.save();
    traceFullBodyClipPath(ctx);
    ctx.clip();
    ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);
    drawPendingImage(ctx, current);
    ctx.restore();

    emitSheet();
    URL.revokeObjectURL(current.objectUrl);
    setPendingImg(null);
  };

  const handleUploadImage = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      if (!img.width || !img.height) {
        URL.revokeObjectURL(objectUrl);
        return;
      }
      // Cover the entire mannequin span (head + torso + both fists + both feet) cleanly
      const fullBodyW = 224;
      const fullBodyH = 296;
      const baseScale = Math.max(fullBodyW / img.width, fullBodyH / img.height);
      setPendingImg((prev) => {
        if (prev) URL.revokeObjectURL(prev.objectUrl);
        return {
          img,
          objectUrl,
          offsetX: 0,
          offsetY: 0,
          scale: baseScale,
          baseScale,
          rotation: 0,
        };
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
    };
    img.src = objectUrl;
  };

  const zoomPercent = pendingImg
    ? Math.round((pendingImg.scale / pendingImg.baseScale) * 100)
    : 100;

  return (
    <div className="sk-panel-soft p-3.5 space-y-3">
      <div className="flex items-center justify-center gap-2">
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          onChange={handleUploadImage}
          className="hidden"
        />
        <button
          type="button"
          onClick={() => switchSide(activeSide === 'front' ? 'back' : 'front')}
          title={activeSide === 'front' ? 'Mặt trước · Nhấp để xoay Mặt sau' : 'Mặt sau · Nhấp để xoay Mặt trước'}
          className={`w-8 h-8 rounded-lg border-2 border-[#1d1a4a] flex items-center justify-center cursor-pointer transition-colors shrink-0 ${
            activeSide === 'back'
              ? 'bg-[#8f8df7] text-white hover:bg-[#7b78f2]'
              : 'bg-white text-[#1d1a4a] hover:bg-[#eceaf9]'
          }`}
          aria-label="Xoay mặt trước hoặc mặt sau"
        >
          <RotateCw className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          title="Dán ảnh lên nhân vật"
          className="w-8 h-8 rounded-lg border-2 border-[#1d1a4a] bg-white text-[#1d1a4a] flex items-center justify-center cursor-pointer hover:bg-[#eceaf9] transition-colors shrink-0"
          aria-label="Chọn ảnh nhân vật"
        >
          <ImagePlus className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={handleUndo}
          disabled={!canUndo}
          title="Hoàn tác"
          className="w-8 h-8 rounded-lg border-2 border-[#1d1a4a] bg-white text-[#1d1a4a] flex items-center justify-center disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed hover:bg-[#eceaf9] transition-colors shrink-0"
          aria-label="Hoàn tác nét vẽ"
        >
          <Undo2 className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={handleClear}
          disabled={Boolean(pendingImg)}
          title={`Xóa ${activeSide === 'front' ? 'mặt trước' : 'mặt sau'}`}
          className="w-8 h-8 rounded-lg border-2 border-[#1d1a4a] bg-white text-[#1d1a4a] flex items-center justify-center disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed hover:bg-[#ffe4ef] transition-colors shrink-0"
          aria-label="Xóa hình vẽ"
        >
          <Trash2 className="w-4 h-4" />
        </button>
      </div>

      {/* Silhouette guide + interactive drawing / image-placement canvas */}
      <div
        ref={stageRef}
        className="relative mx-auto w-[224px] h-[280px] rounded-2xl border-[2.6px] border-[#1d1a4a] bg-white overflow-hidden select-none touch-none"
      >
        <svg
          viewBox="0 0 256 320"
          className="absolute inset-0 w-full h-full pointer-events-none"
          aria-hidden="true"
        >
          <defs>
            <radialGradient id="mannequinBg" cx="50%" cy="42%" r="60%">
              <stop offset="0%" stopColor="#ffffff" />
              <stop offset="100%" stopColor="#f3f1fc" />
            </radialGradient>
          </defs>
          <rect width="256" height="320" fill="url(#mannequinBg)" />
          {/* Floating fists */}
          <circle cx="40" cy="212" r="20" fill="#ffffff" stroke="#1d1a4a" strokeWidth="2.8" />
          <circle cx="216" cy="212" r="20" fill="#ffffff" stroke="#1d1a4a" strokeWidth="2.8" />
          {/* Floating feet */}
          <ellipse cx="88" cy="292" rx="22" ry="13" fill="#ffffff" stroke="#1d1a4a" strokeWidth="2.8" />
          <ellipse cx="168" cy="292" rx="22" ry="13" fill="#ffffff" stroke="#1d1a4a" strokeWidth="2.8" />
          {/* Torso paint zone */}
          <path
            d="M 86 154 C 84 146, 172 146, 170 154 L 182 246 C 184 268, 160 278, 128 278 C 96 278, 72 268, 74 246 Z"
            fill="#ffffff"
            stroke="#1d1a4a"
            strokeWidth="3.2"
          />
          {/* Head paint zone */}
          <ellipse
            cx="128"
            cy="77"
            rx="53"
            ry="57"
            fill="#ffffff"
            stroke="#1d1a4a"
            strokeWidth="3.2"
          />
          {activeSide === 'back' && (
            <path
              d="M 102 168 Q 128 176 154 168"
              fill="none"
              stroke="#d8d3f2"
              strokeWidth="2.5"
              strokeLinecap="round"
            />
          )}
        </svg>

        <canvas
          ref={canvasRef}
          width={CANVAS_W}
          height={CANVAS_H}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishPointer}
          onPointerCancel={finishPointer}
          className={`relative z-10 w-full h-full block ${
            pendingImg ? 'cursor-grab active:cursor-grabbing opacity-20' : 'cursor-crosshair'
          }`}
        />

        <canvas
          ref={previewCanvasRef}
          width={CANVAS_W}
          height={CANVAS_H}
          className={`absolute inset-0 z-20 w-full h-full pointer-events-none block ${
            pendingImg ? 'opacity-100' : 'opacity-0'
          }`}
        />
      </div>

      {pendingImg ? (
        <div className="space-y-2">
          <div className="text-[11px] font-bold text-[#5a4fd8] text-center">
            Kéo để di chuyển · Alt+Cuộn thu phóng ({zoomPercent}%) · Alt+Shift+Cuộn xoay
          </div>
          <div className="flex items-center justify-between gap-1.5">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() =>
                  setPendingImg((prev) =>
                    prev
                      ? {
                          ...prev,
                          scale: Math.max(prev.baseScale * 0.2, prev.scale * 0.88),
                        }
                      : null,
                  )
                }
                title="Thu nhỏ"
                className="w-7 h-7 rounded-lg border-2 border-[#1d1a4a] bg-white text-[#1d1a4a] flex items-center justify-center cursor-pointer hover:bg-[#eceaf9]"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() =>
                  setPendingImg((prev) =>
                    prev
                      ? {
                          ...prev,
                          scale: Math.min(prev.baseScale * 6, prev.scale * 1.14),
                        }
                      : null,
                  )
                }
                title="Phóng to"
                className="w-7 h-7 rounded-lg border-2 border-[#1d1a4a] bg-white text-[#1d1a4a] flex items-center justify-center cursor-pointer hover:bg-[#eceaf9]"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() =>
                  setPendingImg((prev) =>
                    prev ? { ...prev, rotation: prev.rotation + Math.PI / 12 } : null,
                  )
                }
                title="Xoay 15°"
                className="w-7 h-7 rounded-lg border-2 border-[#1d1a4a] bg-white text-[#1d1a4a] flex items-center justify-center cursor-pointer hover:bg-[#eceaf9]"
              >
                <RotateCw className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleCancelPendingImage}
                title="Hủy"
                aria-label="Hủy ảnh"
                className="w-8 h-7 rounded-lg border-2 border-[#1d1a4a] bg-white text-[#1d1a4a] flex items-center justify-center cursor-pointer hover:bg-[#ffe4ef]"
              >
                <X className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={handleApplyPendingImage}
                title="Áp dụng"
                aria-label="Áp dụng ảnh"
                className="w-8 h-7 rounded-lg border-2 border-[#1d1a4a] bg-[#8f8df7] text-white flex items-center justify-center cursor-pointer hover:bg-[#7b78f2]"
              >
                <Check className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-center gap-1.5">
            {BRUSH_PALETTE.map((hex) => {
              const selected = tool === 'brush' && brushColor.toLowerCase() === hex.toLowerCase();
              return (
                <button
                  key={hex}
                  type="button"
                  onClick={() => {
                    setBrushColor(hex);
                    setTool('brush');
                  }}
                  aria-label={`Chọn màu ${hex}`}
                  className={`w-6 h-6 rounded-full border-2 cursor-pointer transition-transform ${
                    selected ? 'border-[#1d1a4a] scale-115 ring-2 ring-[#ff5fa8]' : 'border-[#1d1a4a]/60'
                  }`}
                  style={{ backgroundColor: hex }}
                />
              );
            })}
            <label
              className="w-6 h-6 rounded-full border-2 border-[#1d1a4a] overflow-hidden cursor-pointer shrink-0"
              title="Màu tùy chỉnh"
            >
              <input
                type="color"
                value={brushColor}
                onChange={(e) => {
                  setBrushColor(e.target.value);
                  setTool('brush');
                }}
                className="w-9 h-9 -m-1.5 cursor-pointer"
                aria-label="Chọn màu tùy chỉnh"
              />
            </label>
          </div>

          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setTool('brush')}
                title="Vẽ"
                aria-label="Công cụ vẽ"
                className={`w-8 h-8 rounded-lg border-2 flex items-center justify-center cursor-pointer ${
                  tool === 'brush'
                    ? 'border-[#1d1a4a] bg-[#1d1a4a] text-white'
                    : 'border-[#1d1a4a] bg-white text-[#1d1a4a]'
                }`}
              >
                <Paintbrush className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setTool('eraser')}
                title="Tẩy"
                aria-label="Công cụ tẩy"
                className={`w-8 h-8 rounded-lg border-2 flex items-center justify-center cursor-pointer ${
                  tool === 'eraser'
                    ? 'border-[#1d1a4a] bg-[#ff5fa8] text-white'
                    : 'border-[#1d1a4a] bg-white text-[#1d1a4a]'
                }`}
              >
                <Eraser className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              {[4, 7, 13].map((sz, i) => (
                <button
                  key={sz}
                  type="button"
                  onClick={() => setBrushSize(sz)}
                  title={i === 0 ? 'Nét mảnh' : i === 1 ? 'Nét vừa' : 'Nét đậm'}
                  aria-label={i === 0 ? 'Nét mảnh' : i === 1 ? 'Nét vừa' : 'Nét đậm'}
                  className={`w-8 h-8 rounded-lg border-2 flex items-center justify-center cursor-pointer ${
                    brushSize === sz
                      ? 'border-[#1d1a4a] bg-[#8f8df7] text-white'
                      : 'border-[#d6d1f0] bg-white text-[#1d1a4a]'
                  }`}
                >
                  <span
                    className="rounded-full bg-current block"
                    style={{
                      width: `${i === 0 ? 5 : i === 1 ? 9 : 13}px`,
                      height: `${i === 0 ? 5 : i === 1 ? 9 : 13}px`,
                    }}
                  />
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
