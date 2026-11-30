import * as THREE from 'three';
import { createPaintSplatTexture } from './sceneAssets';
import {
  _proj,
  DisposableResource,
  NEON_COLORS,
  STEP_ANGLE,
  STEP_INNER_R,
  STEP_OUTER_R,
  STEP_RISE,
  TOWER_RADIUS,
} from './sceneConstants';

interface PooledBurst {
  active: boolean;
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
  gravity: number;
  baseScale: number;
}

interface PooledChunk {
  active: boolean;
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  rotVel: THREE.Vector3;
  life: number;
  maxLife: number;
  baseScale: number;
}

interface PooledDecal {
  active: boolean;
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  stepIdx: number | null;
  age: number;
  maxAge: number;
  baseScale: number;
}

export type SakugaEffectType =
  | 'burn'
  | 'ink'
  | 'heal'
  | 'skip'
  | 'impact'
  | 'punch'
  | 'heavyHit'
  | 'victory'
  | 'chat';

export interface SceneVfxManager {
  spawnPaintDecalOnPillar: (angle: number, y: number, scale?: number) => void;
  spawnPaintDecalOnStep: (stepIdx: number, lx: number, lz: number, scale?: number) => void;
  spawnPaintExplosion: (worldPos: THREE.Vector3, count?: number, speedScale?: number) => void;
  spawn3DBurst: (worldPos: THREE.Vector3, kind: 'burn' | 'mine' | 'ink' | 'heal') => void;
  spawnStepCrumble: (stepIdx: number) => void;
  triggerSakugaAtWorld: (worldPos: THREE.Vector3, effectType: SakugaEffectType) => void;
  update: (dt: number, cutStep: number) => void;
}

const BURST_POOL_SIZE = 220;
const CHUNK_POOL_SIZE = 32;
const DECAL_POOL_SIZE = 64;

export function createSceneVfxManager(params: {
  scene: THREE.Scene;
  towerGroup: THREE.Group;
  camera: THREE.PerspectiveCamera;
  getViewportRect: () => DOMRect;
  stepMeshes: Map<number, { mesh: THREE.Mesh }>;
  toonGrad: THREE.DataTexture;
  outlineMat: THREE.Material;
  stepMatDanger: THREE.Material;
  maxAnisotropy: number;
  disposables: DisposableResource[];
}): SceneVfxManager {
  const {
    scene,
    towerGroup,
    camera,
    getViewportRect,
    stepMeshes,
    toonGrad,
    outlineMat,
    stepMatDanger,
    maxAnisotropy,
    disposables,
  } = params;

  // Shared Paint Decal Assets & Pools
  const splatTex = createPaintSplatTexture();
  splatTex.anisotropy = maxAnisotropy;
  const paintDecalGeoStep = new THREE.PlaneGeometry(2.65, 2.65);
  const paintDecalGeoPillar = new THREE.CylinderGeometry(
    TOWER_RADIUS + 0.025,
    TOWER_RADIUS + 0.025,
    2.55,
    20,
    1,
    true,
    -0.58,
    1.16,
  );
  const decalBaseMatParams = {
    map: splatTex,
    transparent: true,
    opacity: 0.92,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    side: THREE.DoubleSide,
  };
  const paintDropMats = NEON_COLORS.map((hex) => new THREE.MeshBasicMaterial({ color: hex }));
  disposables.push(splatTex, paintDecalGeoStep, paintDecalGeoPillar, ...paintDropMats);

  // Separate pre-allocated step vs pillar decal pools with per-slot materials for smooth alpha fade
  const stepDecalPool: PooledDecal[] = [];
  const pillarDecalPool: PooledDecal[] = [];
  let stepDecalCursor = 0;
  let pillarDecalCursor = 0;

  for (let i = 0; i < DECAL_POOL_SIZE; i++) {
    const stepMat = new THREE.MeshBasicMaterial({ ...decalBaseMatParams, color: NEON_COLORS[0] });
    disposables.push(stepMat);
    const stepMesh = new THREE.Mesh(paintDecalGeoStep, stepMat);
    stepMesh.visible = false;
    stepMesh.rotation.x = -Math.PI / 2;
    stepMesh.renderOrder = 6;
    towerGroup.add(stepMesh);
    stepDecalPool.push({
      active: false,
      mesh: stepMesh,
      mat: stepMat,
      stepIdx: null,
      age: 0,
      maxAge: 14,
      baseScale: 1,
    });

    const pillarMat = new THREE.MeshBasicMaterial({ ...decalBaseMatParams, color: NEON_COLORS[0] });
    disposables.push(pillarMat);
    const pillarMesh = new THREE.Mesh(paintDecalGeoPillar, pillarMat);
    pillarMesh.visible = false;
    pillarMesh.renderOrder = 6;
    towerGroup.add(pillarMesh);
    pillarDecalPool.push({
      active: false,
      mesh: pillarMesh,
      mat: pillarMat,
      stepIdx: null,
      age: 0,
      maxAge: 14,
      baseScale: 1,
    });
  }

  function acquireStepDecal(): PooledDecal {
    for (let i = 0; i < stepDecalPool.length; i++) {
      if (!stepDecalPool[i].active) return stepDecalPool[i];
    }
    const slot = stepDecalPool[stepDecalCursor];
    stepDecalCursor = (stepDecalCursor + 1) % stepDecalPool.length;
    return slot;
  }

  function acquirePillarDecal(): PooledDecal {
    for (let i = 0; i < pillarDecalPool.length; i++) {
      if (!pillarDecalPool[i].active) return pillarDecalPool[i];
    }
    const slot = pillarDecalPool[pillarDecalCursor];
    pillarDecalCursor = (pillarDecalCursor + 1) % pillarDecalPool.length;
    return slot;
  }

  function spawnPaintDecalOnPillar(angle: number, y: number, scale = 1) {
    const slot = acquirePillarDecal();
    slot.active = true;
    slot.stepIdx = null;
    slot.age = 0;
    slot.maxAge = 14;
    slot.baseScale = scale;
    slot.mat.color.setHex(NEON_COLORS[Math.floor(Math.random() * NEON_COLORS.length)]);
    slot.mat.opacity = 0.92;
    slot.mesh.position.set(0, Math.max(0.85, y + 0.65), 0);
    slot.mesh.rotation.set(0, Math.PI / 2 - angle, 0);
    slot.mesh.scale.set(0.75, scale * 0.75, 1);
    slot.mesh.visible = true;
  }

  function spawnPaintDecalOnStep(stepIdx: number, lx: number, lz: number, scale = 1) {
    const slot = acquireStepDecal();
    slot.active = true;
    slot.stepIdx = stepIdx;
    slot.age = 0;
    slot.maxAge = 14;
    slot.baseScale = scale;
    slot.mat.color.setHex(NEON_COLORS[Math.floor(Math.random() * NEON_COLORS.length)]);
    slot.mat.opacity = 0.92;

    const rRaw = Math.hypot(lx, lz);
    const rClamped = Math.max(STEP_INNER_R + 1.15, Math.min(STEP_OUTER_R - 1.15, rRaw || (STEP_INNER_R + STEP_OUTER_R) * 0.5));
    const centerA = stepIdx * STEP_ANGLE;
    const rawA = Math.atan2(lz, lx);
    const da = Math.atan2(Math.sin(rawA - centerA), Math.cos(rawA - centerA));
    const maxArc = STEP_ANGLE * 0.22;
    const aClamped = centerA + Math.max(-maxArc, Math.min(maxArc, da));

    slot.mesh.position.set(
      Math.cos(aClamped) * rClamped,
      stepIdx * STEP_RISE + 0.015,
      Math.sin(aClamped) * rClamped,
    );
    slot.mesh.rotation.set(-Math.PI / 2, 0, Math.random() * Math.PI * 2);
    slot.mesh.scale.setScalar(scale * 0.75);
    slot.mesh.visible = true;
  }

  // Pooled Crumble Chunks
  const chunkGeo = new THREE.BoxGeometry(0.62, 0.26, 0.56);
  disposables.push(chunkGeo);
  const chunkPool: PooledChunk[] = [];
  let chunkCursor = 0;
  for (let i = 0; i < CHUNK_POOL_SIZE; i++) {
    const chunk = new THREE.Mesh(chunkGeo, stepMatDanger);
    chunk.castShadow = true;
    chunk.visible = false;
    chunk.add(new THREE.Mesh(chunkGeo, outlineMat));
    towerGroup.add(chunk);
    chunkPool.push({
      active: false,
      mesh: chunk,
      vel: new THREE.Vector3(),
      rotVel: new THREE.Vector3(),
      life: 0,
      maxLife: 1.5,
      baseScale: 1,
    });
  }

  function spawnStepCrumble(stepIdx: number) {
    const baseAngle = stepIdx * STEP_ANGLE;
    const baseY = stepIdx * STEP_RISE + 0.14;
    for (let i = 0; i < 8; i++) {
      let slot: PooledChunk | null = null;
      for (let j = 0; j < chunkPool.length; j++) {
        if (!chunkPool[j].active) {
          slot = chunkPool[j];
          break;
        }
      }
      if (!slot) {
        slot = chunkPool[chunkCursor];
        chunkCursor = (chunkCursor + 1) % chunkPool.length;
      }

      const frac = i / 7 - 0.5;
      const a = baseAngle + frac * STEP_ANGLE * 0.85;
      const r = STEP_INNER_R + (STEP_OUTER_R - STEP_INNER_R) * (0.25 + (i % 3) * 0.28);
      const baseScale = 0.75 + Math.random() * 0.55;

      slot.active = true;
      slot.life = 0;
      slot.maxLife = 1.5;
      slot.baseScale = baseScale;
      slot.mesh.position.set(Math.cos(a) * r, baseY, Math.sin(a) * r);
      slot.mesh.rotation.set(Math.random(), Math.random(), Math.random());
      slot.mesh.scale.setScalar(baseScale);
      slot.mesh.visible = true;
      slot.vel.set(
        Math.cos(a) * (1.1 + Math.random() * 1.4),
        -0.5 + Math.random() * 1.6,
        Math.sin(a) * (1.1 + Math.random() * 1.4),
      );
      slot.rotVel.set(
        (Math.random() - 0.5) * 6,
        (Math.random() - 0.5) * 6,
        (Math.random() - 0.5) * 6,
      );
    }
  }

  // Pooled 3D Splash & Paint Explosion Particles
  const dropGeo = new THREE.SphereGeometry(0.16, 8, 8);
  const waterMat = new THREE.MeshToonMaterial({ color: 0xff7043, gradientMap: toonGrad });
  const steamMat = new THREE.MeshToonMaterial({ color: 0xffffff, gradientMap: toonGrad });
  const sparkMat = new THREE.MeshBasicMaterial({ color: 0xff5fa8 });
  disposables.push(dropGeo, waterMat, steamMat, sparkMat);

  const burstPool: PooledBurst[] = [];
  let burstCursor = 0;
  for (let i = 0; i < BURST_POOL_SIZE; i++) {
    const m = new THREE.Mesh(dropGeo, sparkMat);
    m.visible = false;
    scene.add(m);
    burstPool.push({
      active: false,
      mesh: m,
      vel: new THREE.Vector3(),
      life: 0,
      maxLife: 1,
      gravity: 11,
      baseScale: 1,
    });
  }

  function acquireBurst(): PooledBurst {
    for (let i = 0; i < burstPool.length; i++) {
      if (!burstPool[i].active) return burstPool[i];
    }
    const slot = burstPool[burstCursor];
    burstCursor = (burstCursor + 1) % burstPool.length;
    return slot;
  }

  function spawnPaintExplosion(worldPos: THREE.Vector3, count = 38, speedScale = 1.15) {
    for (let i = 0; i < count; i++) {
      const slot = acquireBurst();
      const sc = 0.85 + Math.random() * 1.15;
      const a = Math.random() * Math.PI * 2;
      const spd = (2.6 + Math.random() * 5.6) * speedScale;
      const up = (2.8 + Math.random() * 5.5) * speedScale;
      slot.active = true;
      slot.life = 0;
      slot.maxLife = 0.72 + Math.random() * 0.58;
      slot.gravity = 11.2;
      slot.baseScale = sc;
      slot.mesh.material = paintDropMats[i % paintDropMats.length];
      slot.mesh.position.copy(worldPos);
      slot.mesh.scale.setScalar(sc);
      slot.mesh.visible = true;
      slot.vel.set(Math.cos(a) * spd, up, Math.sin(a) * spd);
    }
  }

  function spawn3DBurst(worldPos: THREE.Vector3, kind: 'burn' | 'mine' | 'ink' | 'heal') {
    if (kind === 'ink') {
      spawnPaintExplosion(worldPos, 28, 1.15);
      return;
    }
    const count = kind === 'burn' ? 18 : kind === 'mine' ? 22 : 12;
    for (let i = 0; i < count; i++) {
      const slot = acquireBurst();
      const mat =
        kind === 'burn'
          ? i % 2 === 0
            ? waterMat
            : steamMat
          : kind === 'mine'
          ? i % 2 === 0
            ? waterMat
            : sparkMat
          : sparkMat;
      const a = Math.random() * Math.PI * 2;
      const spd = 1.8 + Math.random() * 3.8;
      const up = kind === 'heal' ? 2.5 + Math.random() * 2.5 : 2.2 + Math.random() * 4.2;

      slot.active = true;
      slot.life = 0;
      slot.maxLife = 0.65 + Math.random() * 0.45;
      slot.gravity = kind === 'heal' ? -1.5 : 11.5;
      slot.baseScale = 1;
      slot.mesh.material = mat;
      slot.mesh.position.copy(worldPos);
      slot.mesh.scale.setScalar(1);
      slot.mesh.visible = true;
      slot.vel.set(Math.cos(a) * spd, up, Math.sin(a) * spd);
    }
  }

  function triggerSakugaAtWorld(worldPos: THREE.Vector3, effectType: SakugaEffectType) {
    const fx = (window as unknown as { SakugaFX?: Record<string, (...args: unknown[]) => void> }).SakugaFX;
    if (!fx) return;
    _proj.copy(worldPos).project(camera);
    const rect = getViewportRect();
    const sx = rect.left + ((_proj.x + 1) / 2) * rect.width;
    const sy = rect.top + ((-_proj.y + 1) / 2) * rect.height;

    if (effectType === 'burn') {
      fx.splash?.(sx, sy, { w: 58, h: 42, life: 0.8 });
      fx.burst?.(sx, sy - 20, { r: 62, spikes: 15, life: 0.45 });
      fx.puff?.(sx, sy - 10, { size: 15, n: 6, vy: -30, life: 0.85 });
    } else if (effectType === 'ink') {
      fx.splash?.(sx, sy, { w: 68, h: 52, life: 0.72 });
      fx.burst?.(sx, sy, { r: 48, spikes: 12, life: 0.34 });
      fx.sfx?.('baam', sx, sy - 60, { size: 96, rot: -0.06, life: 0.58 });
    } else if (effectType === 'heal') {
      fx.kira?.(sx, sy - 30, { r: 16, life: 0.75 });
      fx.ring?.(sx, sy, { rx: 46, ry: 16, life: 0.55 });
    } else if (effectType === 'skip') {
      fx.puff?.(sx, sy + 14, { size: 11, n: 4, vy: -24, life: 0.6 });
      fx.sfx?.('pon', sx, sy - 70, { size: 95, rot: 0.06, life: 0.75 });
    } else if (effectType === 'impact') {
      fx.burst?.(sx, sy, { r: 44, spikes: 12, life: 0.32 });
      fx.lines?.(sx, sy, { n: 7, len: 42, life: 0.25 });
    } else if (effectType === 'punch') {
      fx.burst?.(sx, sy, { r: 24, spikes: 7, life: 0.2 });
      fx.lines?.(sx, sy, { n: 4, len: 22, life: 0.16 });
    } else if (effectType === 'heavyHit') {
      const ang = (Math.random() - 0.5) * 1.1;
      fx.slash?.(sx, sy, { len: 74, ang, life: 0.22, thick: 9 });
      fx.burst?.(sx, sy, { r: 36, spikes: 10, life: 0.24 });
      fx.lines?.(sx, sy, { n: 6, len: 34, life: 0.2 });
      const words = ['don', 'kachi'];
      fx.sfx?.(words[Math.floor(Math.random() * words.length)], sx + (Math.random() - 0.5) * 32, sy - 46, {
        size: 56,
        rot: (Math.random() - 0.5) * 0.2,
        life: 0.36,
      });
    } else if (effectType === 'victory') {
      fx.kira?.(sx, sy - 60, { r: 22, life: 0.95 });
      fx.burst?.(sx, sy - 30, { r: 78, spikes: 18, life: 0.55 });
      fx.ring?.(sx, sy, { rx: 64, ry: 22, life: 0.65 });
    } else if (effectType === 'chat') {
      fx.ticks?.(sx, sy - 24, { n: 4, r: 16, len: 12, dir: -Math.PI / 3, life: 0.42 });
      fx.puff?.(sx - 34, sy - 10, { size: 7, n: 3, vx: -12, vy: -8, life: 0.55 });
    }
  }

  function updateDecalPool(pool: PooledDecal[], dt: number, cutStep: number) {
    const fadeDuration = 2.2;
    for (let i = 0; i < pool.length; i++) {
      const dec = pool[i];
      if (!dec.active) continue;
      dec.age += dt;
      const stepGone = dec.stepIdx !== null && (dec.stepIdx <= cutStep || !stepMeshes.has(dec.stepIdx));
      if (stepGone || dec.age >= dec.maxAge) {
        dec.active = false;
        dec.mesh.visible = false;
        continue;
      }

      // Crisp slap pop-in during initial 0.09s, then hold steady size
      const pop = dec.age < 0.09 ? 0.75 + 0.25 * (dec.age / 0.09) : 1;
      if (dec.stepIdx === null) {
        dec.mesh.scale.set(pop, dec.baseScale * pop, 1);
      } else {
        dec.mesh.scale.setScalar(dec.baseScale * pop);
      }

      // Smooth alpha dissolve over final 2.2s instead of squashing geometry
      const remaining = dec.maxAge - dec.age;
      if (remaining < fadeDuration) {
        const remFrac = Math.max(0, remaining / fadeDuration);
        dec.mat.opacity = 0.92 * Math.pow(remFrac, 1.35);
      } else {
        dec.mat.opacity = 0.92;
      }
    }
  }

  function update(dt: number, cutStep: number) {
    updateDecalPool(stepDecalPool, dt, cutStep);
    updateDecalPool(pillarDecalPool, dt, cutStep);

    for (let i = 0; i < chunkPool.length; i++) {
      const ch = chunkPool[i];
      if (!ch.active) continue;
      ch.life += dt;
      if (ch.life >= ch.maxLife) {
        ch.active = false;
        ch.mesh.visible = false;
        continue;
      }
      ch.vel.y -= 13 * dt;
      ch.mesh.position.addScaledVector(ch.vel, dt);
      ch.mesh.rotation.x += ch.rotVel.x * dt;
      ch.mesh.rotation.y += ch.rotVel.y * dt;
      ch.mesh.rotation.z += ch.rotVel.z * dt;
      ch.mesh.scale.setScalar(ch.baseScale * Math.max(0.01, 1 - ch.life / ch.maxLife));
    }

    for (let i = 0; i < burstPool.length; i++) {
      const pt = burstPool[i];
      if (!pt.active) continue;
      pt.life += dt;
      if (pt.life >= pt.maxLife) {
        pt.active = false;
        pt.mesh.visible = false;
        continue;
      }
      pt.vel.y -= pt.gravity * dt;
      pt.mesh.position.addScaledVector(pt.vel, dt);
      pt.mesh.scale.setScalar(pt.baseScale * Math.max(0.01, 1 - pt.life / pt.maxLife));
    }
  }

  return {
    spawnPaintDecalOnPillar,
    spawnPaintDecalOnStep,
    spawnPaintExplosion,
    spawn3DBurst,
    spawnStepCrumble,
    triggerSakugaAtWorld,
    update,
  };
}
