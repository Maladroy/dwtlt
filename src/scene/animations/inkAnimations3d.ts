import * as THREE from 'three';
import {
  COSMETIC_CATALOG,
  DEFAULT_INK_ITEM_ID,
  InkItemId,
  sanitizeCosmeticForSlot,
} from '../../config/cosmetics';
import { MatchState, PlayerState } from '../../engine/gameTypes';
import { injectRagdollImpulse } from '../ragdollPhysics';
import {
  _v1,
  DisposableResource,
  MannequinGeos,
  NEON_COLORS,
  PlayerRig,
} from '../sceneConstants';
import { SceneVfxManager } from '../sceneVfx';

export interface Ink3dImpactContext {
  preset: Ink3dAnimPreset;
  actorRig: PlayerRig | undefined;
  targetRig: PlayerRig;
  worldPos: THREE.Vector3;
  vfx: SceneVfxManager;
}

export interface Ink3dAnimPreset {
  id: InkItemId;
  presetKey: string;
  /** null = classic random neon palette per throw; otherwise fixed catalog hex */
  balloonHex: number | null;
  overlayTintHex: number;
  burstCount: number;
  speedScale: number;
  /** Optional extension hook for bespoke 3D impact geometry/particles */
  onImpact?: (ctx: Ink3dImpactContext) => void;
}

function catalogInkItem(id: InkItemId) {
  return COSMETIC_CATALOG.find((item) => item.id === id);
}

export const INK_3D_ANIMATIONS: Record<InkItemId, Ink3dAnimPreset> = {
  ink_classic: {
    id: 'ink_classic',
    presetKey: catalogInkItem('ink_classic')?.anim3dPreset ?? 'ink-balloon-classic',
    balloonHex: null,
    overlayTintHex: catalogInkItem('ink_classic')?.overlayTintHex ?? 0xffffff,
    burstCount: 28,
    speedScale: 1.15,
  },
  ink_steam: {
    id: 'ink_steam',
    presetKey: catalogInkItem('ink_steam')?.anim3dPreset ?? 'ink-steam-cloud',
    balloonHex: catalogInkItem('ink_steam')?.projectileHex ?? 0xb8b3ff,
    overlayTintHex: catalogInkItem('ink_steam')?.overlayTintHex ?? 0xe9e6ff,
    burstCount: 26,
    speedScale: 1.0,
  },
  ink_bar: {
    id: 'ink_bar',
    presetKey: catalogInkItem('ink_bar')?.anim3dPreset ?? 'ink-censor-slam',
    balloonHex: catalogInkItem('ink_bar')?.projectileHex ?? 0x1d1a4a,
    overlayTintHex: catalogInkItem('ink_bar')?.overlayTintHex ?? 0xc9c6e8,
    burstCount: 24,
    speedScale: 1.25,
  },
  ink_tone: {
    id: 'ink_tone',
    presetKey: catalogInkItem('ink_tone')?.anim3dPreset ?? 'ink-manga-tone',
    balloonHex: catalogInkItem('ink_tone')?.projectileHex ?? 0x8f8df7,
    overlayTintHex: catalogInkItem('ink_tone')?.overlayTintHex ?? 0xd9d4ff,
    burstCount: 26,
    speedScale: 1.1,
  },
  ink_mosaic: {
    id: 'ink_mosaic',
    presetKey: catalogInkItem('ink_mosaic')?.anim3dPreset ?? 'ink-mosaic-cubes',
    balloonHex: catalogInkItem('ink_mosaic')?.projectileHex ?? 0xff5fa8,
    overlayTintHex: catalogInkItem('ink_mosaic')?.overlayTintHex ?? 0xffd2e8,
    burstCount: 30,
    speedScale: 1.2,
  },
};

export function getInk3dPreset(styleId?: string | null): Ink3dAnimPreset {
  const safeId = sanitizeCosmeticForSlot(styleId ?? DEFAULT_INK_ITEM_ID, 'ink') as InkItemId;
  return INK_3D_ANIMATIONS[safeId] ?? INK_3D_ANIMATIONS.ink_classic;
}

function wrapAngle(a: number): number {
  return Math.atan2(Math.sin(a), Math.cos(a));
}

export interface InkThrowControllerDeps {
  towerGroup: THREE.Group;
  toonGrad: THREE.DataTexture;
  outlineMat: THREE.ShaderMaterial;
  mannequinGeos: MannequinGeos;
  playerRigs: Map<string, PlayerRig>;
  stepMeshes: Map<number, { mesh: THREE.Mesh }>;
  vfx: SceneVfxManager;
  disposables: DisposableResource[];
  onInkImpact?: () => void;
}

export function createInkThrowController3d(deps: InkThrowControllerDeps) {
  const {
    towerGroup,
    toonGrad,
    outlineMat,
    mannequinGeos,
    playerRigs,
    stepMeshes,
    vfx,
    disposables,
    onInkImpact,
  } = deps;

  const inkThrows = Array.from({ length: 4 }, () => {
    const group = new THREE.Group();
    const mat = new THREE.MeshToonMaterial({ color: 0xff2b8a, gradientMap: toonGrad });
    const body = new THREE.Mesh(mannequinGeos.balloonBody, mat);
    body.add(new THREE.Mesh(mannequinGeos.balloonBody, outlineMat));
    group.add(body);
    const knot = new THREE.Mesh(mannequinGeos.balloonKnot, mat);
    knot.add(new THREE.Mesh(mannequinGeos.balloonKnot, outlineMat));
    group.add(knot);
    group.visible = false;
    towerGroup.add(group);
    disposables.push(mat);
    return {
      active: false,
      group,
      mat,
      actorId: '',
      targetId: '',
      styleId: DEFAULT_INK_ITEM_ID as string,
      t: 0,
      windupDur: 0.28,
      flightDur: 0.34,
      released: false,
      startPos: new THREE.Vector3(),
      lastTargetPos: new THREE.Vector3(),
    };
  });

  function triggerThrow(actorId: string | undefined, targetId: string, styleId?: string) {
    const actorRig = actorId ? playerRigs.get(actorId) : null;
    const targetRig = playerRigs.get(targetId);
    if (!actorRig || !targetRig) return;

    const preset = getInk3dPreset(styleId);
    const dx = targetRig.root.position.x - actorRig.root.position.x;
    const dz = targetRig.root.position.z - actorRig.root.position.z;
    const actorIdleRot = Math.PI / 2 - actorRig.currentAngle;
    actorRig.throwAnim.active = true;
    actorRig.throwAnim.t = 0;
    actorRig.throwAnim.duration = 0.65;
    actorRig.throwAnim.yawOffset = wrapAngle(Math.atan2(dx, dz) - actorIdleRot);

    const slot = inkThrows.find((s) => !s.active) ?? inkThrows[0];
    const inkCol =
      preset.balloonHex !== null
        ? preset.balloonHex
        : NEON_COLORS[Math.floor(Math.random() * NEON_COLORS.length)];
    slot.active = true;
    slot.actorId = actorId ?? '';
    slot.targetId = targetId;
    slot.styleId = preset.id;
    slot.t = 0;
    slot.windupDur = 0.26;
    slot.flightDur = 0.34;
    slot.released = false;
    slot.mat.color.setHex(inkCol);
    slot.group.visible = false;
    actorRig.handBalloonMat.color.setHex(inkCol);
    actorRig.handBalloon.visible = true;
    targetRig.inkImpactDelay = Math.max(targetRig.inkImpactDelay, slot.windupDur + slot.flightDur);
  }

  function update(dt: number, ms: MatchState, cutStep: number) {
    for (let i = 0; i < inkThrows.length; i++) {
      const slot = inkThrows[i];
      if (!slot.active) continue;
      const actorRig = playerRigs.get(slot.actorId);
      const targetRig = playerRigs.get(slot.targetId);
      if (!targetRig) {
        slot.active = false;
        slot.group.visible = false;
        if (actorRig) actorRig.handBalloon.visible = false;
        continue;
      }

      slot.t += dt;
      if (slot.t < slot.windupDur) {
        if (actorRig) {
          actorRig.handBalloon.visible = true;
          const squash = 1 + Math.sin((slot.t / slot.windupDur) * Math.PI) * 0.16;
          actorRig.handBalloon.scale.set(squash, 2 - squash, squash);
        }
        slot.group.visible = false;
        continue;
      }

      if (!slot.released) {
        slot.released = true;
        if (actorRig) {
          actorRig.handBalloon.visible = false;
          actorRig.root.updateMatrixWorld(true);
          actorRig.handBalloon.getWorldPosition(_v1);
          towerGroup.worldToLocal(_v1);
          slot.startPos.copy(_v1);
        } else {
          slot.startPos.set(0, 2, 0);
        }
      }

      const u = Math.min(1, (slot.t - slot.windupDur) / slot.flightDur);
      const ts = targetRig.root.scale.y;
      slot.lastTargetPos.set(
        targetRig.root.position.x,
        targetRig.root.position.y + 1.05 * ts,
        targetRig.root.position.z,
      );

      slot.group.visible = true;
      slot.group.position.lerpVectors(slot.startPos, slot.lastTargetPos, u);
      slot.group.position.y += Math.sin(u * Math.PI) * 1.45;
      slot.group.rotation.x += dt * 16;
      slot.group.rotation.z += dt * 11;
      const bScale = (actorRig ? actorRig.root.scale.x : 1) * (1 + Math.sin(u * Math.PI) * 0.2);
      slot.group.scale.setScalar(bScale);

      if (u >= 1) {
        slot.active = false;
        slot.group.visible = false;
        targetRig.inkImpactDelay = 0;

        const preset = getInk3dPreset(slot.styleId);
        _v1.copy(slot.lastTargetPos);
        towerGroup.localToWorld(_v1);
        vfx.spawnPaintExplosion(_v1, preset.burstCount, preset.speedScale);
        vfx.triggerSakugaAtWorld(_v1, 'ink');
        preset.onImpact?.({
          preset,
          actorRig,
          targetRig,
          worldPos: _v1,
          vfx,
        });

        const dx = targetRig.root.position.x - slot.startPos.x;
        const dz = targetRig.root.position.z - slot.startPos.z;
        const dist = Math.hypot(dx, dz) || 1;
        targetRig.ragdollTimer = Math.max(targetRig.ragdollTimer, 0.45);
        injectRagdollImpulse(targetRig, (dx / dist) * 2.4, 2.0, (dz / dist) * 2.4, 0.9);

        const targetPlayer = ms.players.find((pl) => pl.id === slot.targetId);
        const splashStep = cutStep + (targetPlayer?.health ?? 1);
        if (stepMeshes.has(splashStep)) {
          vfx.spawnPaintDecalOnStep(splashStep, targetRig.root.position.x, targetRig.root.position.z, 1.2);
        }
        vfx.spawnPaintDecalOnPillar(targetRig.currentAngle, targetRig.root.position.y + 0.35, 1.05);
        onInkImpact?.();
      }
    }
  }

  return {
    triggerThrow,
    update,
  };
}

export function updateTargetInkOverlay3d(
  rig: PlayerRig,
  player: Pick<PlayerState, 'alive' | 'inkRemaining' | 'inkStyleId'>,
  isLobby: boolean,
  dt: number,
): boolean {
  if (rig.inkImpactDelay > 0) {
    rig.inkImpactDelay = Math.max(0, rig.inkImpactDelay - dt);
  }
  const showInkOverlay =
    !isLobby && player.alive && player.inkRemaining > 0 && rig.inkImpactDelay <= 0;
  if (showInkOverlay) {
    const preset = getInk3dPreset(player.inkStyleId);
    rig.inkOverlayMat.color.setHex(preset.overlayTintHex);
    rig.inkOverlayMat.opacity = Math.min(1, player.inkRemaining / 1.2);
  } else {
    rig.inkOverlayMat.opacity = 0;
  }
  for (let ii = 0; ii < rig.inkOverlayMeshes.length; ii++) {
    rig.inkOverlayMeshes[ii].visible = showInkOverlay;
  }
  return showInkOverlay;
}
