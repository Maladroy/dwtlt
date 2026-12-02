import * as THREE from 'three';
import { createMannequinAnchors, createMannequinCosmetics } from './cosmetics/mannequinCosmetics';
import { getRarityStyle } from '../engine/gameLogic';
import {
  createRagLimbState,
  DisposableResource,
  MannequinGeos,
  PlayerRig,
  STEP_ANGLE,
  STEP_INNER_R,
  STEP_OUTER_R,
  STEP_THICKNESS,
} from './sceneConstants';

export function detectSoftwareGl(): boolean {
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return false;
  }
}

export function createToonGradientTexture(): THREE.DataTexture {
  // 2-tone crisp cel gradient: soft lavender shadow -> bright white lit
  const data = new Uint8Array([188, 188, 188, 255, 255, 255, 255, 255]);
  const tex = new THREE.DataTexture(data, 2, 1, THREE.RGBAFormat);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.needsUpdate = true;
  return tex;
}

export function createOutlineMaterial(thickness = 0.032, colorHex = 0x1f1448): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: THREE.UniformsUtils.merge([
      THREE.UniformsLib.fog,
      {
        uOutline: { value: thickness },
        uColor: { value: new THREE.Color(colorHex) },
      },
    ]),
    vertexShader: `
      uniform float uOutline;
      #include <fog_pars_vertex>
      void main() {
        float nLen = length(normal);
        vec3 nDir = nLen > 0.0001 ? normal / nLen : vec3(0.0);
        vec3 displaced = position + nDir * uOutline;
        vec4 mvPosition = modelViewMatrix * vec4(displaced, 1.0);
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      #include <fog_pars_fragment>
      void main() {
        gl_FragColor = vec4(uColor, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        #include <fog_fragment>
      }
    `,
    side: THREE.BackSide,
    fog: true,
  });
}

export function createCurvedStepGeometry(): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  const arcSpan = STEP_ANGLE * 0.94;
  const half = arcSpan / 2;
  const segs = 12;

  for (let i = 0; i <= segs; i++) {
    const a = -half + (i / segs) * arcSpan;
    const x = Math.cos(a) * STEP_OUTER_R;
    const y = Math.sin(a) * STEP_OUTER_R;
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  for (let i = segs; i >= 0; i--) {
    const a = -half + (i / segs) * arcSpan;
    const x = Math.cos(a) * STEP_INNER_R;
    const y = Math.sin(a) * STEP_INNER_R;
    shape.lineTo(x, y);
  }
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: STEP_THICKNESS,
    bevelEnabled: true,
    bevelThickness: 0.04,
    bevelSize: 0.04,
    bevelSegments: 2,
    curveSegments: 12,
  });
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, -(STEP_THICKNESS + 0.04), 0);
  return geo;
}

export function createTorsoGeometry(): THREE.LatheGeometry {
  const pts: THREE.Vector2[] = [];
  const samples = 24;
  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    let r: number;
    if (t < 0.14) {
      const u = t / 0.14;
      r = 0.2 + 0.14 * Math.sqrt(Math.max(0, 1 - Math.pow(1 - u, 2)));
    } else if (t > 0.86) {
      const u = (t - 0.86) / 0.14;
      r = 0.21 * Math.sqrt(Math.max(0.02, 1 - u * u * 0.92));
    } else {
      const u = (t - 0.14) / 0.72;
      r = 0.34 - 0.13 * Math.pow(u, 1.35);
    }
    pts.push(new THREE.Vector2(r, t * 0.72));
  }
  const geo = new THREE.LatheGeometry(pts, 24, -Math.PI);
  geo.scale(1, 1, 0.84);
  geo.computeVertexNormals();
  return geo;
}

export function createMannequinGeos(toonGrad?: THREE.DataTexture): MannequinGeos {
  const poleHandle = new THREE.CylinderGeometry(0.036, 0.042, 0.34, 10);
  poleHandle.translate(0, 0.17, 0);

  const poleReel = new THREE.CylinderGeometry(0.068, 0.068, 0.065, 12);
  poleReel.rotateZ(Math.PI / 2);

  const shaftCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0.32, 0),
    new THREE.Vector3(0, 0.95, 0.14),
    new THREE.Vector3(0, 1.55, 0.44),
    new THREE.Vector3(0, 1.98, 0.88),
  ]);
  const poleShaft = new THREE.TubeGeometry(shaftCurve, 14, 0.024, 8, false);

  const poleTip = new THREE.TorusGeometry(0.036, 0.012, 8, 12);
  const fishingLine = new THREE.CylinderGeometry(0.016, 0.016, 1, 6);
  fishingLine.translate(0, 0.5, 0);

  const poleWoodMat = new THREE.MeshToonMaterial({
    color: 0x9c5a2c,
    gradientMap: toonGrad ?? null,
  });
  const poleGoldMat = new THREE.MeshToonMaterial({
    color: 0xffd53d,
    gradientMap: toonGrad ?? null,
  });
  const poleRodMat = new THREE.MeshToonMaterial({
    color: 0x1d1a4a,
    gradientMap: toonGrad ?? null,
  });
  const poleLineMat = new THREE.MeshBasicMaterial({
    color: 0xfff8dc,
  });

  const namePlate = new THREE.PlaneGeometry(1, 1, 24, 24);
  namePlate.rotateX(-Math.PI / 2);
  const npPos = namePlate.attributes.position;
  for (let i = 0; i < npPos.count; i++) {
    const vx = npPos.getX(i);
    const vz = npPos.getZ(i);
    const r = Math.hypot(vx, vz);
    npPos.setY(i, Math.max(0, 0.46 - r) * 0.52);
  }
  npPos.needsUpdate = true;
  namePlate.computeVertexNormals();

  const balloonBody = new THREE.SphereGeometry(0.18, 14, 12);
  balloonBody.scale(0.92, 1.18, 0.92);
  const balloonKnot = new THREE.ConeGeometry(0.055, 0.08, 8);
  balloonKnot.rotateX(Math.PI);
  balloonKnot.translate(0, 0.22, 0);

  const inkOverlayTex = createColorfulInkOverlayTexture();

  return {
    head: new THREE.SphereGeometry(1, 24, 20, -Math.PI / 2),
    torso: createTorsoGeometry(),
    palm: new THREE.SphereGeometry(0.118, 16, 14, -Math.PI / 2),
    lobe: new THREE.SphereGeometry(0.115, 14, 12, -Math.PI / 2),
    foot: new THREE.SphereGeometry(1, 18, 14, -Math.PI / 2),
    hitbox: new THREE.CylinderGeometry(0.92, 0.92, 2.4, 12),
    hitboxMat: new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0,
      depthWrite: false,
      colorWrite: false,
    }),
    poleHandle,
    poleReel,
    poleShaft,
    poleTip,
    fishingLine,
    poleWoodMat,
    poleGoldMat,
    poleRodMat,
    poleLineMat,
    balloonBody,
    balloonKnot,
    inkOverlayTex,
    namePlate,
  };
}

function drawHeartPath(ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number) {
  const topY = cy - size * 0.25;
  ctx.beginPath();
  ctx.moveTo(cx, cy + size * 0.82);
  ctx.bezierCurveTo(
    cx - size * 1.15,
    cy + size * 0.12,
    cx - size * 1.05,
    topY - size * 0.72,
    cx,
    topY - size * 0.14,
  );
  ctx.bezierCurveTo(
    cx + size * 1.05,
    topY - size * 0.72,
    cx + size * 1.15,
    cy + size * 0.12,
    cx,
    cy + size * 0.82,
  );
  ctx.closePath();
}

export function drawNameBadgeCanvas(
  c: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  name: string,
  playerColor: string,
  isPotHolder: boolean,
  powerRatio = 0,
  health = 2,
  maxHealth = 3,
  showHearts = true,
  hpAnimKind: 'gain' | 'loss' | null = null,
  hpAnimProgress = 0,
  hpAnimPrevHealth = health,
  highlightState: 'none' | 'eligible' | 'hovered' = 'none',
): void {
  ctx.clearRect(0, 0, c.width, c.height);

  const cx = c.width * 0.5;
  const cy = c.height * 0.5;
  const rText = 172;
  const ratio = Math.max(0, Math.min(1, powerRatio));
  const isTargetGlow = highlightState !== 'none';
  const accentColor =
    highlightState === 'hovered'
      ? '#ff1e4d'
      : highlightState === 'eligible'
      ? '#ff3864'
      : playerColor || '#8f8df7';

  // Minimalist hairline power arc hugging gently inside the curve (zero background box)
  const rBar = 136;
  const barStart = 0.84 * Math.PI;
  const barEnd = 0.16 * Math.PI;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.strokeStyle = 'rgba(31, 20, 72, 0.16)';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.arc(cx, cy, rBar, barStart, barEnd, true);
  ctx.stroke();

  if (ratio > 0) {
    const fillEnd = (0.84 - ratio * 0.68) * Math.PI;
    ctx.strokeStyle = isPotHolder ? '#ff2b6b' : ratio >= 0.99 ? '#10b981' : accentColor;
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.arc(cx, cy, rBar, barStart, fillEnd, true);
    ctx.stroke();
  }
  ctx.restore();

  // Compute total width of [●] [Name] [Hearts] so the whole curved group sits centered around the front
  const slotCount = showHearts
    ? Math.max(1, Math.min(6, Math.max(maxHealth, health, hpAnimKind === 'loss' ? hpAnimPrevHealth : 0)))
    : 0;
  const heartSize = slotCount >= 5 ? 9.5 : 10.8;
  const heartStepPx = slotCount >= 5 ? 23 : 26;
  const heartsGapPx = showHearts && slotCount > 0 ? 14 : 0;
  const heartsTotalPx = showHearts && slotCount > 0 ? heartsGapPx + slotCount * heartStepPx : 0;

  const dotRadius = isTargetGlow ? 13 : isPotHolder ? 12.5 : 11;
  const dotDiameter = dotRadius * 2;
  const dotGapPx = 10;

  ctx.font = '900 34px "Be Vietnam Pro", "Plus Jakarta Sans", sans-serif';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';

  const normalized = name.normalize('NFC');
  let glyphs = Array.from(normalized);
  const tracking = 1.8;
  const measureGlyphs = (arr: string[]) =>
    arr.reduce((sum, ch, i) => sum + ctx.measureText(ch).width + (i > 0 ? tracking : 0), 0);

  const maxSpanPx = 1.18 * Math.PI * rText;
  const maxTextPx = Math.max(80, maxSpanPx - (dotDiameter + dotGapPx) - heartsTotalPx);
  let totalTextW = measureGlyphs(glyphs);
  if (totalTextW > maxTextPx) {
    while (glyphs.length > 1 && measureGlyphs([...glyphs, '…']) > maxTextPx) {
      glyphs = glyphs.slice(0, -1);
    }
    glyphs = [...glyphs, '…'];
    totalTextW = measureGlyphs(glyphs);
  }

  const totalGroupPx = dotDiameter + dotGapPx + totalTextW + heartsTotalPx;
  let cursorTheta = 0.5 * Math.PI + (totalGroupPx * 0.5) / rText;

  // 1. Color dot on the left of the name
  cursorTheta -= dotRadius / rText;
  const dx = cx + Math.cos(cursorTheta) * rText;
  const dy = cy + Math.sin(cursorTheta) * rText;
  ctx.save();
  if (isPotHolder || isTargetGlow) {
    ctx.shadowColor = isTargetGlow ? '#ff1e4d' : '#ff2b6b';
    ctx.shadowBlur = highlightState === 'hovered' ? 14 : 10;
  }
  ctx.beginPath();
  ctx.arc(dx, dy, dotRadius + 2.5, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();

  ctx.beginPath();
  ctx.arc(dx, dy, dotRadius, 0, Math.PI * 2);
  ctx.fillStyle = accentColor;
  ctx.fill();
  ctx.lineWidth = 2.6;
  ctx.strokeStyle = '#1f1448';
  ctx.stroke();
  ctx.restore();
  cursorTheta -= (dotRadius + dotGapPx) / rText;

  // 2. Curved black text (with subtle crisp white halo for instant legibility without any black box)
  for (let i = 0; i < glyphs.length; i++) {
    const ch = glyphs[i];
    const cw = ctx.measureText(ch).width;
    cursorTheta -= (cw * 0.5) / rText;
    const gx = cx + Math.cos(cursorTheta) * rText;
    const gy = cy + Math.sin(cursorTheta) * rText;

    ctx.save();
    ctx.translate(gx, gy);
    ctx.rotate(cursorTheta - Math.PI * 0.5);
    ctx.lineJoin = 'round';
    ctx.lineWidth = 6.5;
    ctx.strokeStyle = isTargetGlow ? 'rgba(255, 232, 238, 0.96)' : 'rgba(255, 255, 255, 0.92)';
    ctx.strokeText(ch, 0, 0);
    ctx.fillStyle = isTargetGlow ? '#c80036' : '#1f1448';
    ctx.fillText(ch, 0, 0);
    ctx.restore();

    cursorTheta -= (cw * 0.5 + tracking) / rText;
  }

  // 3. Curved health hearts on the right of the name
  if (showHearts && slotCount > 0) {
    cursorTheta -= heartsGapPx / rText;
    for (let i = 0; i < slotCount; i++) {
      cursorTheta -= (heartStepPx * 0.5) / rText;
      const hTheta = cursorTheta;
      const hx = cx + Math.cos(hTheta) * rText;
      const hy = cy + Math.sin(hTheta) * rText;
      const hRot = hTheta - Math.PI * 0.5;
      const isFilled = i < health;
      const isNewlyGained = hpAnimKind === 'gain' && isFilled && i >= hpAnimPrevHealth && hpAnimProgress < 1;
      const isJustLost =
        hpAnimKind === 'loss' && !isFilled && i >= health && i < hpAnimPrevHealth && hpAnimProgress < 1;

      if (isFilled) {
        const popScale = isNewlyGained
          ? 1 + Math.sin(Math.min(1, hpAnimProgress * 1.35) * Math.PI) * 0.48
          : 1;
        ctx.save();
        ctx.translate(hx, hy);
        ctx.rotate(hRot);
        ctx.scale(popScale, popScale);
        if (isNewlyGained) {
          ctx.shadowColor = '#ffd53d';
          ctx.shadowBlur = 10;
        }
        drawHeartPath(ctx, 0, 0, heartSize);
        ctx.lineWidth = 4.6;
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
        ctx.lineJoin = 'round';
        ctx.stroke();

        ctx.fillStyle = isNewlyGained ? '#ff5fa8' : '#ff3b6e';
        ctx.fill();
        ctx.lineWidth = 2.2;
        ctx.strokeStyle = '#1f1448';
        ctx.stroke();
        ctx.restore();
      } else {
        ctx.save();
        ctx.translate(hx, hy);
        ctx.rotate(hRot);
        drawHeartPath(ctx, 0, 0, heartSize);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = 'rgba(117, 111, 166, 0.85)';
        ctx.lineJoin = 'round';
        ctx.stroke();
        ctx.restore();

        if (isJustLost) {
          const shakeX = Math.sin(hpAnimProgress * Math.PI * 7) * 4 * (1 - hpAnimProgress);
          const fallY = hpAnimProgress * 10;
          const shrink = Math.max(0.15, 1.15 * (1 - hpAnimProgress));
          ctx.save();
          ctx.globalAlpha = Math.max(0, 1 - hpAnimProgress);
          ctx.translate(hx, hy);
          ctx.rotate(hRot);
          ctx.translate(shakeX, fallY);
          ctx.scale(shrink, shrink);
          drawHeartPath(ctx, 0, 0, heartSize);
          ctx.fillStyle = '#ff3b6e';
          ctx.fill();
          ctx.lineWidth = 2.2;
          ctx.strokeStyle = '#1f1448';
          ctx.lineJoin = 'round';
          ctx.stroke();
          ctx.restore();
        }
      }

      cursorTheta -= (heartStepPx * 0.5) / rText;
    }
  }
}

export function drawChatBubbleCanvas(
  c: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  text: string,
  rarity = 1,
  isTyping = false,
  caretVisible = false,
  isInked = false,
): void {
  ctx.clearRect(0, 0, c.width, c.height);

  const rarityStyle = !isTyping ? getRarityStyle(rarity) : null;
  const bx = 16;
  const by = 22;
  const totalW = c.width - 42;
  const tabW = rarityStyle ? 46 : 0;
  const contentW = totalW - tabW;
  const bh = 114;
  const br = 24;
  const tailCx = Math.round(bx + contentW * 0.5);
  const tailTipY = by + bh + 28;
  const tailLeft = tailCx - 16;
  const tailRight = tailCx + 16;

  const traceBubblePath = (ox: number, oy: number) => {
    const x = bx + ox;
    const y = by + oy;
    ctx.beginPath();
    ctx.moveTo(x + br, y);
    ctx.lineTo(x + totalW - br, y);
    ctx.quadraticCurveTo(x + totalW, y, x + totalW, y + br);
    ctx.lineTo(x + totalW, y + bh - br);
    ctx.quadraticCurveTo(x + totalW, y + bh, x + totalW - br, y + bh);
    ctx.lineTo(tailRight + ox, y + bh);
    ctx.lineTo(tailCx + ox, tailTipY + oy);
    ctx.lineTo(tailLeft + ox, y + bh);
    ctx.lineTo(x + br, y + bh);
    ctx.quadraticCurveTo(x, y + bh, x, y + bh - br);
    ctx.lineTo(x, y + br);
    ctx.quadraticCurveTo(x, y, x + br, y);
    ctx.closePath();
  };

  // Hard Sakuga offset shadow in rarity shadow hue (or neutral lavender while typing)
  ctx.fillStyle = rarityStyle ? rarityStyle.bubbleShadow : '#c9c4ff';
  traceBubblePath(7, 8);
  ctx.fill();

  // Entire bubble background tinted in rarity color (or crisp soft white while typing)
  ctx.fillStyle = rarityStyle ? rarityStyle.bubbleBg : '#faf9ff';
  traceBubblePath(0, 0);
  ctx.fill();

  // Attached 90-degree rotated rarity strip on the right side
  if (rarityStyle) {
    const divX = bx + contentW;
    ctx.save();
    traceBubblePath(0, 0);
    ctx.clip();
    ctx.fillStyle = rarityStyle.tabBg;
    ctx.fillRect(divX, by, tabW + 4, bh);

    ctx.strokeStyle = '#1f1448';
    ctx.lineWidth = 4.5;
    ctx.beginPath();
    ctx.moveTo(divX, by);
    ctx.lineTo(divX, by + bh);
    ctx.stroke();

    // 90-degree rotated rarity name along the right side
    const rLabel = rarityStyle.label.toUpperCase();
    let tabFont = 16;
    ctx.font = `900 ${tabFont}px "Be Vietnam Pro", "Plus Jakarta Sans", sans-serif`;
    const maxTabTextH = bh - 18;
    while (tabFont > 10 && ctx.measureText(rLabel).width > maxTabTextH) {
      tabFont -= 1;
      ctx.font = `900 ${tabFont}px "Be Vietnam Pro", "Plus Jakarta Sans", sans-serif`;
    }

    ctx.translate(divX + tabW * 0.5, by + bh * 0.5);
    ctx.rotate(Math.PI * 0.5);
    ctx.fillStyle = rarityStyle.tabText;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(rLabel, 0, 0.5);
    ctx.restore();
  }

  // Crisp Sakuga ink outline around bubble + tail
  ctx.strokeStyle = isTyping ? '#5a4fd8' : '#1f1448';
  ctx.lineWidth = isTyping ? 5.5 : 6.2;
  ctx.lineJoin = 'round';
  traceBubblePath(0, 0);
  ctx.stroke();

  const clean = isTyping ? text.replace(/\s+/g, ' ').trimStart() : text.trim();
  const maxTextW = contentW - 38;
  const textCenterX = bx + contentW * 0.5;
  const textCenterY = by + bh * 0.5;
  ctx.fillStyle = rarityStyle ? rarityStyle.bubbleText : '#382f85';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  if (isTyping) {
    if (isInked) {
      ctx.save();
      traceBubblePath(0, 0);
      ctx.clip();
      const splats = [
        { x: bx + 68, y: by + 56, rx: 48, ry: 34, c: '#ff2b8a', r: -0.2 },
        { x: bx + 150, y: by + 44, rx: 52, ry: 36, c: '#00d9ff', r: 0.25 },
        { x: bx + 235, y: by + 64, rx: 56, ry: 35, c: '#9b51e0', r: -0.15 },
        { x: bx + 298, y: by + 50, rx: 46, ry: 34, c: '#a8ff00', r: 0.3 },
        { x: bx + 115, y: by + 76, rx: 44, ry: 28, c: '#ff6b00', r: 0.1 },
        { x: bx + 205, y: by + 40, rx: 40, ry: 26, c: '#ffe600', r: -0.3 },
      ];
      for (const sp of splats) {
        ctx.save();
        ctx.translate(sp.x, sp.y);
        ctx.rotate(sp.r);
        ctx.fillStyle = sp.c;
        ctx.beginPath();
        ctx.ellipse(0, 0, sp.rx, sp.ry, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.lineWidth = 3;
        ctx.strokeStyle = '#1f1448';
        ctx.stroke();
        ctx.restore();
      }
      ctx.restore();
      return;
    }

    const caret = caretVisible ? '|' : '\u2009';
    let fontSize = 31;
    let display = clean;
    ctx.font = `800 ${fontSize}px "Be Vietnam Pro", "Plus Jakarta Sans", sans-serif`;

    while (fontSize > 21 && ctx.measureText(display + '|').width > maxTextW) {
      fontSize -= 2;
      ctx.font = `800 ${fontSize}px "Be Vietnam Pro", "Plus Jakarta Sans", sans-serif`;
    }

    if (ctx.measureText(display + '|').width > maxTextW) {
      let trimmed = display;
      while (trimmed.length > 2 && ctx.measureText('…' + trimmed + '|').width > maxTextW) {
        trimmed = trimmed.slice(1);
      }
      display = '…' + trimmed;
    }

    ctx.fillText(display + caret, textCenterX, textCenterY);
    return;
  }

  let fontSize = 33;
  ctx.font = `900 ${fontSize}px "Be Vietnam Pro", "Plus Jakarta Sans", sans-serif`;
  if (ctx.measureText(clean).width <= maxTextW) {
    ctx.fillText(clean, textCenterX, textCenterY);
  } else {
    fontSize = 26;
    ctx.font = `900 ${fontSize}px "Be Vietnam Pro", "Plus Jakarta Sans", sans-serif`;
    if (ctx.measureText(clean).width <= maxTextW) {
      ctx.fillText(clean, textCenterX, textCenterY);
    } else {
      const words = clean.split(/\s+/);
      let line1 = '';
      let line2 = '';
      if (words.length >= 2) {
        let bestSplit = 1;
        let bestDiff = Infinity;
        for (let i = 1; i < words.length; i++) {
          const a = words.slice(0, i).join(' ');
          const b = words.slice(i).join(' ');
          const diff = Math.abs(a.length - b.length);
          if (diff < bestDiff) {
            bestDiff = diff;
            bestSplit = i;
          }
        }
        line1 = words.slice(0, bestSplit).join(' ');
        line2 = words.slice(bestSplit).join(' ');
      } else {
        const mid = Math.ceil(clean.length / 2);
        line1 = clean.slice(0, mid);
        line2 = clean.slice(mid);
      }

      fontSize = 22;
      ctx.font = `900 ${fontSize}px "Be Vietnam Pro", "Plus Jakarta Sans", sans-serif`;
      while (
        fontSize > 15 &&
        (ctx.measureText(line1).width > maxTextW || ctx.measureText(line2).width > maxTextW)
      ) {
        fontSize -= 2;
        ctx.font = `900 ${fontSize}px "Be Vietnam Pro", "Plus Jakarta Sans", sans-serif`;
      }
      const lineGap = fontSize * 1.14;
      ctx.fillText(line1, textCenterX, textCenterY - lineGap * 0.5);
      ctx.fillText(line2, textCenterX, textCenterY + lineGap * 0.5);
    }
  }
}

export function buildMannequinRig(
  playerId: string,
  name: string,
  color: string,
  toonGrad: THREE.DataTexture,
  outlineMat: THREE.Material,
  hoverOutlineMat: THREE.Material,
  sharedGeos: MannequinGeos,
): PlayerRig {
  const root = new THREE.Group();
  const ragPivot = new THREE.Group();
  ragPivot.position.set(0, 0.85, 0);
  root.add(ragPivot);

  const bodyGroup = new THREE.Group();
  bodyGroup.position.set(0, -0.85, 0);
  ragPivot.add(bodyGroup);

  const whiteMat = new THREE.MeshToonMaterial({
    color: 0xffffff,
    gradientMap: toonGrad,
  });
  const headMat = whiteMat.clone();
  const torsoMat = whiteMat.clone();
  const handLMat = whiteMat.clone();
  const handRMat = whiteMat.clone();
  const footLMat = whiteMat.clone();
  const footRMat = whiteMat.clone();
  const inkOverlayMat = new THREE.MeshToonMaterial({
    map: sharedGeos.inkOverlayTex,
    gradientMap: toonGrad,
    transparent: true,
    opacity: 1,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  });
  const inkOverPhysicalMat = inkOverlayMat.clone();
  const hoverOutlines: THREE.Mesh[] = [];
  const inkOverlayMeshes: THREE.Mesh[] = [];

  const addInkOverlay = (geo: THREE.BufferGeometry, targetMesh: THREE.Mesh, inflate = 1.018) => {
    const ov = new THREE.Mesh(geo, inkOverlayMat);
    ov.scale.setScalar(inflate);
    ov.visible = false;
    ov.renderOrder = 4;
    targetMesh.add(ov);
    inkOverlayMeshes.push(ov);
    return { mesh: ov, overPhysical: inkOverPhysicalMat };
  };

  const addOutlined = (geo: THREE.BufferGeometry, mat: THREE.Material, parent: THREE.Object3D) => {
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = true;
    m.receiveShadow = true;
    const out = new THREE.Mesh(geo, outlineMat);
    m.add(out);
    const hoverOut = new THREE.Mesh(geo, hoverOutlineMat);
    hoverOut.visible = false;
    m.add(hoverOut);
    hoverOutlines.push(hoverOut);
    parent.add(m);
    return m;
  };

  const head = addOutlined(sharedGeos.head, headMat, bodyGroup);
  head.position.set(0, 1.44, 0);
  head.scale.set(0.36, 0.38, 0.34);
  const headInk = addInkOverlay(sharedGeos.head, head, 1.018);

  const torso = addOutlined(sharedGeos.torso, torsoMat, bodyGroup);
  torso.position.set(0, 0.34, 0);
  const torsoInk = addInkOverlay(sharedGeos.torso, torso, 1.022);

  const buildHand = (side: -1 | 1, mat: THREE.MeshToonMaterial) => {
    const g = new THREE.Group();
    const palm = addOutlined(sharedGeos.palm, mat, g);
    palm.position.set(side * 0.025, -0.01, 0);
    addInkOverlay(sharedGeos.palm, palm, 1.025);

    const thumb = addOutlined(sharedGeos.lobe, mat, g);
    thumb.position.set(-side * 0.055, 0.06, 0.025);
    thumb.scale.setScalar(0.7);

    const curl = addOutlined(sharedGeos.lobe, mat, g);
    curl.position.set(-side * 0.048, -0.06, 0.02);
    curl.scale.setScalar(0.64);

    g.position.set(side * 0.56, 0.78, 0.06);
    bodyGroup.add(g);
    return g;
  };

  const handL = buildHand(-1, handLMat);
  const handR = buildHand(1, handRMat);

  const footL = addOutlined(sharedGeos.foot, footLMat, bodyGroup);
  footL.position.set(-0.27, 0.11, 0.02);
  footL.scale.set(0.2, 0.13, 0.18);
  addInkOverlay(sharedGeos.foot, footL, 1.025);

  const footR = addOutlined(sharedGeos.foot, footRMat, bodyGroup);
  footR.position.set(0.27, 0.11, 0.02);
  footR.scale.set(0.2, 0.13, 0.18);
  addInkOverlay(sharedGeos.foot, footR, 1.025);

  // Articulated 3D Fishing Pole attached near right hand for off-screen target auto-reel
  const fishingPole = new THREE.Group();
  fishingPole.position.set(0.05, 0.02, 0.06);
  fishingPole.visible = false;
  handR.add(fishingPole);

  const pHandle = new THREE.Mesh(sharedGeos.poleHandle, sharedGeos.poleWoodMat);
  pHandle.add(new THREE.Mesh(sharedGeos.poleHandle, outlineMat));
  fishingPole.add(pHandle);

  const pReel = new THREE.Mesh(sharedGeos.poleReel, sharedGeos.poleGoldMat);
  pReel.position.set(0.06, 0.3, 0.04);
  pReel.add(new THREE.Mesh(sharedGeos.poleReel, outlineMat));
  fishingPole.add(pReel);

  const pShaft = new THREE.Mesh(sharedGeos.poleShaft, sharedGeos.poleRodMat);
  pShaft.add(new THREE.Mesh(sharedGeos.poleShaft, outlineMat));
  fishingPole.add(pShaft);

  const pTipMesh = new THREE.Mesh(sharedGeos.poleTip, sharedGeos.poleGoldMat);
  pTipMesh.position.set(0, 1.98, 0.88);
  fishingPole.add(pTipMesh);

  const fishingPoleTip = new THREE.Object3D();
  fishingPoleTip.position.set(0, 1.98, 0.88);
  fishingPole.add(fishingPoleTip);

  const fishingLine = new THREE.Mesh(sharedGeos.fishingLine, sharedGeos.poleLineMat);
  fishingLine.visible = false;
  fishingLine.frustumCulled = false;
  fishingLine.renderOrder = 12;

  // 3D Water Balloon held in handR during Ink throw wind-up
  const handBalloon = new THREE.Group();
  handBalloon.position.set(0.04, 0.16, 0.06);
  handBalloon.visible = false;
  const handBalloonMat = new THREE.MeshToonMaterial({ color: 0xff2b8a, gradientMap: toonGrad });
  const hbBody = new THREE.Mesh(sharedGeos.balloonBody, handBalloonMat);
  hbBody.add(new THREE.Mesh(sharedGeos.balloonBody, outlineMat));
  handBalloon.add(hbBody);
  const hbKnot = new THREE.Mesh(sharedGeos.balloonKnot, handBalloonMat);
  hbKnot.add(new THREE.Mesh(sharedGeos.balloonKnot, outlineMat));
  handBalloon.add(hbKnot);
  handR.add(handBalloon);

  const hitbox = new THREE.Mesh(sharedGeos.hitbox, sharedGeos.hitboxMat);
  hitbox.position.y = 0.95;
  hitbox.userData.playerId = playerId;
  hitbox.layers.set(1);
  root.add(hitbox);

  // Flat circular floor ring wrapping around the player's feet (name, hearts & power curved along the ring)
  const badgeCanvas = document.createElement('canvas');
  badgeCanvas.width = 512;
  badgeCanvas.height = 512;
  const badgeCtx = badgeCanvas.getContext('2d')!;
  drawNameBadgeCanvas(badgeCanvas, badgeCtx, name, color, false, 0, 2, 3, false);

  const badgeTex = new THREE.CanvasTexture(badgeCanvas);
  badgeTex.colorSpace = THREE.SRGBColorSpace;
  badgeTex.anisotropy = 4;

  const namePlateMat = new THREE.MeshBasicMaterial({
    map: badgeTex,
    transparent: true,
    side: THREE.DoubleSide,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const namePlate = new THREE.Mesh(sharedGeos.namePlate, namePlateMat);
  namePlate.position.set(0, 0.01, 0);
  namePlate.scale.set(1.62, 1, 1.62);
  namePlate.renderOrder = 18;
  root.add(namePlate);

  // Sakuga speech bubble sprite anchored cleanly above the head
  const chatCanvas = document.createElement('canvas');
  chatCanvas.width = 400;
  chatCanvas.height = 184;
  const chatCtx = chatCanvas.getContext('2d')!;
  const chatTex = new THREE.CanvasTexture(chatCanvas);
  chatTex.colorSpace = THREE.SRGBColorSpace;
  chatTex.anisotropy = 4;

  const chatSpriteMat = new THREE.SpriteMaterial({
    map: chatTex,
    transparent: true,
    depthTest: false,
  });
  const chatSprite = new THREE.Sprite(chatSpriteMat);
  chatSprite.center.set(0.5, 0);
  chatSprite.position.set(0, 1.94, 0);
  chatSprite.scale.set(2.38, 1.09, 1);
  chatSprite.renderOrder = 25;
  chatSprite.visible = false;
  root.add(chatSprite);

  return {
    root,
    ragPivot,
    bodyGroup,
    head,
    torso,
    cosmetics: createMannequinCosmetics({
      anchors: createMannequinAnchors(head, torso, handL, handR),
      surfaces: { head: { mesh: head, base: headMat, ink: headInk }, torso: { mesh: torso, base: torsoMat, ink: torsoInk } },
    }),
    handL,
    handR,
    footL,
    footR,
    fishingPole,
    fishingPoleTip,
    fishingLine,
    handBalloon,
    handBalloonMat,
    inkOverlayMat,
    inkOverPhysicalMat,
    inkOverlayMeshes,
    hoverOutlines,
    hitbox,
    whiteMat,
    headMat,
    torsoMat,
    headTex: null,
    torsoTex: null,
    handLTex: null,
    handRTex: null,
    footLTex: null,
    footRTex: null,
    avatarDataUrl: null,
    handLMat,
    handRMat,
    footLMat,
    footRMat,
    homeFlipAngle: 0,
    badgeCanvas,
    badgeCtx,
    badgeTex,
    namePlateMat,
    chatCanvas,
    chatCtx,
    chatTex,
    chatSpriteMat,
    chatSprite,
    chatTimer: 0,
    chatDuration: 2.35,
    persistedAnswer: null,
    persistedAnswerFloor: 0,
    currentY: 0,
    currentAngle: 0,
    currentRadius: 4.3,
    hopTimer: 0,
    hopDuration: 0.45,
    hopHeight: 0.65,
    burnTimer: 0,
    inkImpactDelay: 0,
    fallTimer: 0,
    ragdollTimer: 0,
    tossActive: false,
    vel: new THREE.Vector3(),
    angVel: new THREE.Vector3(),
    bodyTilt: new THREE.Vector3(),
    limbs: {
      head: createRagLimbState(),
      handL: createRagLimbState(),
      handR: createRagLimbState(),
      footL: createRagLimbState(),
      footR: createRagLimbState(),
    },
    lastHealth: 2,
    prevHealth: 2,
    hpAnimTimer: 0,
    hpAnimDuration: 0.8,
    hpAnimKind: null,
    hpAnimPrevHealth: 2,
    lastCutStep: 0,
    wasLobby: true,
    lastBadgeKey: '',
    lastChatKey: '',
    facingOffset: 0,
    jumpAnim: {
      active: false,
      t: 0,
      duration: 0.56,
      height: 0.92,
      startAngle: 0,
      startRadius: 4.3,
      startY: 0,
      headingOffset: 0,
    },
    throwAnim: {
      active: false,
      t: 0,
      duration: 0.65,
      yawOffset: 0,
    },
    catchAnim: {
      active: false,
      t: 0,
      duration: 1.15,
      yawOffset: 0,
    },
    cheerAnim: {
      active: false,
      t: 0,
      duration: 0.75,
    },
    grabStrikeAnim: {
      active: false,
      kind: 'punchR',
      t: 0,
      duration: 0.34,
    },
    grabWalkActive: false,
    grabWalkPhase: 0,
    grabReelActive: false,
    potBashAnim: {
      active: false,
      t: 0,
      duration: 0.62,
      yawOffset: 0,
    },
    namePlate,
  };
}

export function updateRigAvatarTexture(rig: PlayerRig, nextDataUrl: string | null): void {
  const normalized = nextDataUrl && nextDataUrl.length > 0 ? nextDataUrl : null;
  if (rig.avatarDataUrl === normalized) return;
  rig.avatarDataUrl = normalized;

  if (!normalized) {
    rig.headMat.map = null;
    rig.torsoMat.map = null;
    rig.handLMat.map = null;
    rig.handRMat.map = null;
    rig.footLMat.map = null;
    rig.footRMat.map = null;
    rig.headMat.needsUpdate = true;
    rig.torsoMat.needsUpdate = true;
    rig.handLMat.needsUpdate = true;
    rig.handRMat.needsUpdate = true;
    rig.footLMat.needsUpdate = true;
    rig.footRMat.needsUpdate = true;
    rig.cosmetics.syncPaint();
    rig.headTex?.dispose();
    rig.torsoTex?.dispose();
    rig.handLTex?.dispose();
    rig.handRTex?.dispose();
    rig.footLTex?.dispose();
    rig.footRTex?.dispose();
    rig.headTex = null;
    rig.torsoTex = null;
    rig.handLTex = null;
    rig.handRTex = null;
    rig.footLTex = null;
    rig.footRTex = null;
    return;
  }

  const img = new Image();
  img.onload = () => {
    if (rig.avatarDataUrl !== normalized || !img.width || !img.height) return;

    // 512x320 sheets (aspect > 1.2) encode Front on left half & Back on right half
    const hasBack = img.width / img.height > 1.2;
    const sideW = hasBack ? img.width / 2 : img.width;
    const scaleX = sideW / 256;
    const scaleY = img.height / 320;

    interface Region {
      x: number;
      y: number;
      w: number;
      h: number;
    }

    const makeEquirectPartTex = (
      front: Region,
      back: Region | null,
      texW: number,
      texH: number,
    ): THREE.CanvasTexture => {
      const c = document.createElement('canvas');
      c.width = texW;
      c.height = texH;
      const ctx = c.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, texW, texH);

        // Front hemisphere occupies u in [0.25 .. 0.75]
        ctx.drawImage(
          img,
          front.x * scaleX,
          front.y * scaleY,
          front.w * scaleX,
          front.h * scaleY,
          texW * 0.25,
          0,
          texW * 0.5,
          texH,
        );

        // Back hemisphere splits seamlessly across u in [0.75 .. 1.0] (viewer left) and [0.0 .. 0.25] (viewer right)
        if (hasBack && back) {
          const bx = sideW + back.x * scaleX;
          const by = back.y * scaleY;
          const bw = back.w * scaleX;
          const bh = back.h * scaleY;
          ctx.drawImage(img, bx, by, bw * 0.5, bh, texW * 0.75, 0, texW * 0.25, texH);
          ctx.drawImage(img, bx + bw * 0.5, by, bw * 0.5, bh, 0, 0, texW * 0.25, texH);
        }
      }
      const tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.anisotropy = 4;
      tex.needsUpdate = true;
      return tex;
    };

    const nextHeadTex = makeEquirectPartTex(
      { x: 72, y: 18, w: 112, h: 118 },
      { x: 72, y: 18, w: 112, h: 118 },
      256,
      128,
    );
    const nextTorsoTex = makeEquirectPartTex(
      { x: 72, y: 144, w: 112, h: 136 },
      { x: 72, y: 144, w: 112, h: 136 },
      256,
      128,
    );
    // In Front (+Z) view, viewer left is -X (handL/footL). In Back (-Z) view, -X is viewer right.
    const nextHandLTex = makeEquirectPartTex(
      { x: 18, y: 190, w: 44, h: 44 },
      { x: 194, y: 190, w: 44, h: 44 },
      128,
      64,
    );
    const nextHandRTex = makeEquirectPartTex(
      { x: 194, y: 190, w: 44, h: 44 },
      { x: 18, y: 190, w: 44, h: 44 },
      128,
      64,
    );
    const nextFootLTex = makeEquirectPartTex(
      { x: 64, y: 276, w: 48, h: 32 },
      { x: 144, y: 276, w: 48, h: 32 },
      128,
      64,
    );
    const nextFootRTex = makeEquirectPartTex(
      { x: 144, y: 276, w: 48, h: 32 },
      { x: 64, y: 276, w: 48, h: 32 },
      128,
      64,
    );

    rig.headTex?.dispose();
    rig.torsoTex?.dispose();
    rig.handLTex?.dispose();
    rig.handRTex?.dispose();
    rig.footLTex?.dispose();
    rig.footRTex?.dispose();

    rig.headTex = nextHeadTex;
    rig.torsoTex = nextTorsoTex;
    rig.handLTex = nextHandLTex;
    rig.handRTex = nextHandRTex;
    rig.footLTex = nextFootLTex;
    rig.footRTex = nextFootRTex;

    rig.headMat.map = nextHeadTex;
    rig.torsoMat.map = nextTorsoTex;
    rig.handLMat.map = nextHandLTex;
    rig.handRMat.map = nextHandRTex;
    rig.footLMat.map = nextFootLTex;
    rig.footRMat.map = nextFootRTex;

    rig.headMat.needsUpdate = true;
    rig.torsoMat.needsUpdate = true;
    rig.handLMat.needsUpdate = true;
    rig.handRMat.needsUpdate = true;
    rig.footLMat.needsUpdate = true;
    rig.footRMat.needsUpdate = true;
    rig.cosmetics.syncPaint();
  };
  img.src = normalized;
}

export function disposePlayerRig(rig: PlayerRig): void {
  rig.fishingLine.parent?.remove(rig.fishingLine);
  rig.avatarDataUrl = null;
  rig.cosmetics.dispose();
  rig.headTex?.dispose();
  rig.torsoTex?.dispose();
  rig.handLTex?.dispose();
  rig.handRTex?.dispose();
  rig.footLTex?.dispose();
  rig.footRTex?.dispose();
  rig.whiteMat.dispose();
  rig.headMat.dispose();
  rig.torsoMat.dispose();
  rig.handLMat.dispose();
  rig.handRMat.dispose();
  rig.footLMat.dispose();
  rig.footRMat.dispose();
  rig.handBalloonMat.dispose();
  rig.inkOverlayMat.dispose();
  rig.inkOverPhysicalMat.dispose();
  rig.badgeTex.dispose();
  rig.namePlateMat.dispose();
  rig.chatTex.dispose();
  rig.chatSpriteMat.dispose();
}

export function buildHotWaterPot(
  toonGrad: THREE.DataTexture,
  outlineMat: THREE.Material,
  disposables: DisposableResource[],
): {
  group: THREE.Group;
  steamPuffs: THREE.Mesh[];
  potMat: THREE.MeshToonMaterial;
  accentMat: THREE.MeshToonMaterial;
} {
  const group = new THREE.Group();
  const potMat = new THREE.MeshToonMaterial({ color: 0xffffff, gradientMap: toonGrad });
  const accentMat = new THREE.MeshToonMaterial({ color: 0xff5fa8, gradientMap: toonGrad });
  const waterMat = new THREE.MeshBasicMaterial({ color: 0xff7a45 });
  disposables.push(potMat, accentMat, waterMat);

  const pts = [
    new THREE.Vector2(0, 0),
    new THREE.Vector2(0.24, 0),
    new THREE.Vector2(0.32, 0.12),
    new THREE.Vector2(0.31, 0.28),
    new THREE.Vector2(0.22, 0.38),
    new THREE.Vector2(0.25, 0.42),
    new THREE.Vector2(0.18, 0.42),
  ];
  const bodyGeo = new THREE.LatheGeometry(pts, 20);
  disposables.push(bodyGeo);
  const body = new THREE.Mesh(bodyGeo, potMat);
  body.castShadow = true;
  body.add(new THREE.Mesh(bodyGeo, outlineMat));
  group.add(body);

  const lidGeo = new THREE.CylinderGeometry(0.21, 0.22, 0.06, 18);
  disposables.push(lidGeo);
  const lid = new THREE.Mesh(lidGeo, accentMat);
  lid.position.y = 0.43;
  lid.add(new THREE.Mesh(lidGeo, outlineMat));
  group.add(lid);

  const knobGeo = new THREE.SphereGeometry(0.06, 12, 12);
  disposables.push(knobGeo);
  const knob = new THREE.Mesh(knobGeo, potMat);
  knob.position.y = 0.49;
  knob.add(new THREE.Mesh(knobGeo, outlineMat));
  group.add(knob);

  const spoutCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.25, 0.16, 0),
    new THREE.Vector3(0.4, 0.26, 0),
    new THREE.Vector3(0.46, 0.38, 0),
  ]);
  const spoutGeo = new THREE.TubeGeometry(spoutCurve, 10, 0.045, 8, false);
  disposables.push(spoutGeo);
  const spout = new THREE.Mesh(spoutGeo, potMat);
  spout.add(new THREE.Mesh(spoutGeo, outlineMat));
  group.add(spout);

  const handleCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.22, 0.34, 0),
    new THREE.Vector3(-0.38, 0.45, 0),
    new THREE.Vector3(-0.38, 0.2, 0),
    new THREE.Vector3(-0.26, 0.14, 0),
  ]);
  const handleGeo = new THREE.TubeGeometry(handleCurve, 14, 0.035, 8, false);
  disposables.push(handleGeo);
  const handle = new THREE.Mesh(handleGeo, accentMat);
  handle.add(new THREE.Mesh(handleGeo, outlineMat));
  group.add(handle);

  const glowGeo = new THREE.CircleGeometry(0.19, 16);
  disposables.push(glowGeo);
  const glow = new THREE.Mesh(glowGeo, waterMat);
  glow.rotation.x = -Math.PI / 2;
  glow.position.y = 0.41;
  group.add(glow);

  const steamPuffs: THREE.Mesh[] = [];
  const puffGeo = new THREE.SphereGeometry(0.075, 10, 10);
  disposables.push(puffGeo);
  for (let i = 0; i < 4; i++) {
    const p = new THREE.Mesh(puffGeo, potMat);
    p.add(new THREE.Mesh(puffGeo, outlineMat));
    p.userData.phase = i * 0.25;
    group.add(p);
    steamPuffs.push(p);
  }

  return { group, steamPuffs, potMat, accentMat };
}

export function createPaintSplatTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 512;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, 512, 512);

  // Deterministic seeded PRNG so each splash texture is crisp, asymmetric, and rag-slap ragged
  let seed = 918273;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  ctx.fillStyle = '#ffffff';
  const cx = 248;
  const cy = 262;

  // 1. Asymmetric, ragged impact body (offset & squashed like a wet rag slap)
  ctx.beginPath();
  const steps = 96;
  for (let i = 0; i <= steps; i++) {
    const t = (i / steps) * Math.PI * 2;
    const baseR =
      108 +
      Math.sin(t * 2 - 0.5) * 32 +
      Math.cos(t * 3 + 0.8) * 26 +
      Math.sin(t * 7 + 1.4) * 18 +
      Math.cos(t * 13) * 9;
    const stretch = 1 + 0.28 * Math.cos(t - 0.65);
    const r = Math.max(42, baseR * stretch);
    const x = cx + Math.cos(t) * r;
    const y = cy + Math.sin(t) * r * 0.88;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fill();

  // 2. Jagged paint whip streaks flung outward from the soaked rag
  const streaks = [
    { ang: -0.45, len: 222, w: 32, curve: 0.24 },
    { ang: 0.28, len: 205, w: 26, curve: -0.22 },
    { ang: 1.05, len: 190, w: 22, curve: 0.18 },
    { ang: 2.15, len: 215, w: 28, curve: -0.26 },
    { ang: 2.95, len: 185, w: 24, curve: 0.2 },
    { ang: -1.35, len: 210, w: 25, curve: -0.18 },
    { ang: -2.2, len: 175, w: 20, curve: 0.16 },
  ];

  for (const s of streaks) {
    const startR = 68;
    const sx = cx + Math.cos(s.ang) * startR;
    const sy = cy + Math.sin(s.ang) * startR;
    const ex = cx + Math.cos(s.ang + s.curve * 0.45) * s.len;
    const ey = cy + Math.sin(s.ang + s.curve * 0.45) * s.len;
    const mx = cx + Math.cos(s.ang + s.curve * 0.15) * ((startR + s.len) * 0.56);
    const my = cy + Math.sin(s.ang + s.curve * 0.15) * ((startR + s.len) * 0.56);
    const nx = -Math.sin(s.ang);
    const ny = Math.cos(s.ang);

    ctx.beginPath();
    ctx.moveTo(sx + nx * s.w, sy + ny * s.w);
    ctx.quadraticCurveTo(mx + nx * (s.w * 0.45), my + ny * (s.w * 0.45), ex, ey);
    ctx.quadraticCurveTo(mx - nx * (s.w * 0.35), my - ny * (s.w * 0.35), sx - nx * s.w, sy - ny * s.w);
    ctx.closePath();
    ctx.fill();

    // Detached flying droplets trailing beyond the tip of each whip
    const tipDrops = 4;
    for (let d = 1; d <= tipDrops; d++) {
      const dist = s.len + d * (12 + rand() * 14);
      if (dist > 246) continue;
      const spreadA = s.ang + s.curve * 0.48 + (rand() - 0.5) * 0.14;
      const dx = cx + Math.cos(spreadA) * dist;
      const dy = cy + Math.sin(spreadA) * dist;
      const rx = Math.max(4, 15 - d * 2.6 + rand() * 3);
      const ry = Math.max(3, rx * 0.52);
      ctx.save();
      ctx.translate(dx, dy);
      ctx.rotate(spreadA);
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  // 3. Asymmetric fine spray & satellite flecks
  for (let i = 0; i < 42; i++) {
    const a = rand() * Math.PI * 2;
    const dist = 128 + rand() * 112;
    const dx = cx + Math.cos(a) * dist;
    const dy = cy + Math.sin(a) * dist * 0.92;
    const rx = 3 + rand() * 8;
    const ry = rx * (0.45 + rand() * 0.45);
    ctx.save();
    ctx.translate(dx, dy);
    ctx.rotate(a);
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // 4. Carve subtle rag-fiber voids inside the body for an organic splashed look
  ctx.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 14; i++) {
    const a = rand() * Math.PI * 2;
    const dist = 24 + rand() * 82;
    const vx = cx + Math.cos(a) * dist;
    const vy = cy + Math.sin(a) * dist * 0.86;
    ctx.save();
    ctx.translate(vx, vy);
    ctx.rotate(a + (rand() - 0.5) * 0.8);
    ctx.beginPath();
    ctx.ellipse(0, 0, 5 + rand() * 11, 2.5 + rand() * 4, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  ctx.globalCompositeOperation = 'source-over';

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createColorfulInkOverlayTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, 512, 256);

  let seed = 427193;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const colors = ['#ff2b8a', '#00d9ff', '#9dff00', '#9b51e0', '#ff6b00', '#ffe600'];

  // Splatter colorful paint blobs and drips across front & sides of equirectangular UV
  for (let i = 0; i < 34; i++) {
    const color = colors[i % colors.length];
    // Bias splashes toward front hemisphere [0.2 .. 0.8] with wrap coverage
    const u = 0.08 + rand() * 0.84;
    const v = 0.14 + rand() * 0.72;
    const cx = u * 512;
    const cy = v * 256;
    const rx = 16 + rand() * 34;
    const ry = 14 + rand() * 28;

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(rand() * Math.PI);
    ctx.fillStyle = color;
    ctx.beginPath();
    const segs = 16;
    for (let s = 0; s <= segs; s++) {
      const a = (s / segs) * Math.PI * 2;
      const wobble = 0.72 + 0.36 * Math.sin(a * 3 + i) + 0.18 * Math.cos(a * 5 - i);
      const px = Math.cos(a) * rx * wobble;
      const py = Math.sin(a) * ry * wobble;
      if (s === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
    ctx.lineWidth = 2.4;
    ctx.strokeStyle = 'rgba(29, 26, 74, 0.75)';
    ctx.stroke();

    // Glossy specular drop highlight
    ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
    ctx.beginPath();
    ctx.ellipse(-rx * 0.25, -ry * 0.25, rx * 0.2, ry * 0.14, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Paint drip streaks downward
    if (i % 2 === 0) {
      ctx.fillStyle = color;
      const dripW = 3 + rand() * 5;
      const dripH = 14 + rand() * 30;
      ctx.beginPath();
      ctx.roundRect(cx - dripW * 0.5, cy + ry * 0.45, dripW, dripH, dripW * 0.5);
      ctx.fill();
    }

    // Satellite droplets
    for (let d = 0; d < 3; d++) {
      const da = rand() * Math.PI * 2;
      const dist = rx * 1.05 + rand() * 18;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(cx + Math.cos(da) * dist, cy + Math.sin(da) * dist, 2.5 + rand() * 4.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 4;
  return tex;
}

export function buildVictoryCrown(
  toonGrad: THREE.DataTexture,
  outlineMat: THREE.Material,
  disposables: DisposableResource[],
): THREE.Group {
  const crown = new THREE.Group();
  const goldMat = new THREE.MeshToonMaterial({
    color: 0xffd53d,
    emissive: 0xffaa00,
    emissiveIntensity: 0.3,
    gradientMap: toonGrad,
  });
  const gemMat = new THREE.MeshBasicMaterial({ color: 0xff2b8a });
  disposables.push(goldMat, gemMat);

  const bandGeo = new THREE.CylinderGeometry(0.29, 0.24, 0.16, 16, 1, true);
  const spikeGeo = new THREE.ConeGeometry(0.085, 0.22, 8);
  const pearlGeo = new THREE.SphereGeometry(0.045, 10, 10);
  const gemGeo = new THREE.OctahedronGeometry(0.075, 0);
  disposables.push(bandGeo, spikeGeo, pearlGeo, gemGeo);

  const band = new THREE.Mesh(bandGeo, goldMat);
  band.add(new THREE.Mesh(bandGeo, outlineMat));
  crown.add(band);

  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    const sx = Math.cos(a) * 0.25;
    const sz = Math.sin(a) * 0.25;
    const spike = new THREE.Mesh(spikeGeo, goldMat);
    spike.position.set(sx, 0.16, sz);
    spike.add(new THREE.Mesh(spikeGeo, outlineMat));
    crown.add(spike);

    const pearl = new THREE.Mesh(pearlGeo, gemMat);
    pearl.position.set(sx, 0.28, sz);
    crown.add(pearl);
  }

  const centerGem = new THREE.Mesh(gemGeo, gemMat);
  centerGem.position.set(0, 0.02, 0.27);
  crown.add(centerGem);

  return crown;
}
