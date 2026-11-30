import * as THREE from 'three';
import {
  COSMETIC_CATALOG,
  DEFAULT_GRAB_ITEM_ID,
  GrabItemId,
  sanitizeCosmeticForSlot,
} from '../../config/cosmetics';
import { GamePhase } from '../../engine/gameTypes';
import { injectRagdollImpulse, PhysicsCallbacks } from '../ragdollPhysics';
import {
  _proj,
  _v1,
  _v2,
  _v3,
  _v4,
  _yAxis,
  GrabBeatdownInfo,
  PlayerRig,
  STEP_INNER_R,
  STEP_RISE,
} from '../sceneConstants';
import { SakugaEffectType, SceneVfxManager } from '../sceneVfx';

const _qScratch = new THREE.Quaternion();

export type GrabStrikeKind = 'punchL' | 'punchR' | 'kickL' | 'kickR' | 'uppercut';

export interface Grab3dAnimPreset {
  id: GrabItemId;
  presetKey: string;
  comboSequence: readonly GrabStrikeKind[];
  sakugaLightHit: SakugaEffectType;
  sakugaHeavyHit: SakugaEffectType;
  shakeScale: number;
  approachSpeed: number;
  /** Extension point for future bespoke per-item 3D beatdown choreography (see TODOLIST.md). */
  customBeatdownHook?: (ctx: {
    actorRig: PlayerRig;
    targetRig: PlayerRig;
    dt: number;
    hitCount: number;
  }) => void;
}

function catalogGrabItem(id: GrabItemId) {
  return COSMETIC_CATALOG.find((item) => item.id === id);
}

export const GRAB_3D_ANIMATIONS: Record<GrabItemId, Grab3dAnimPreset> = {
  grab_classic: {
    id: 'grab_classic',
    presetKey: catalogGrabItem('grab_classic')?.anim3dPreset ?? 'grab-classic-combo',
    comboSequence: ['punchR', 'punchL', 'kickR', 'punchL', 'kickL', 'uppercut'],
    sakugaLightHit: 'punch',
    sakugaHeavyHit: 'heavyHit',
    shakeScale: 1.0,
    approachSpeed: 9.8,
  },
  grab_cyclone: {
    id: 'grab_cyclone',
    presetKey: catalogGrabItem('grab_cyclone')?.anim3dPreset ?? 'grab-cyclone-spin',
    comboSequence: ['kickR', 'kickL', 'punchR', 'kickL', 'kickR', 'uppercut'],
    sakugaLightHit: 'punch',
    sakugaHeavyHit: 'heavyHit',
    shakeScale: 1.05,
    approachSpeed: 10.6,
  },
  grab_slam: {
    id: 'grab_slam',
    presetKey: catalogGrabItem('grab_slam')?.anim3dPreset ?? 'grab-meteor-slam',
    comboSequence: ['punchR', 'uppercut', 'punchL', 'uppercut'],
    sakugaLightHit: 'punch',
    sakugaHeavyHit: 'heavyHit',
    shakeScale: 1.15,
    approachSpeed: 9.4,
  },
  grab_phantom: {
    id: 'grab_phantom',
    presetKey: catalogGrabItem('grab_phantom')?.anim3dPreset ?? 'grab-phantom-dash',
    comboSequence: ['punchL', 'punchR', 'kickL', 'punchR', 'uppercut'],
    sakugaLightHit: 'punch',
    sakugaHeavyHit: 'heavyHit',
    shakeScale: 0.95,
    approachSpeed: 11.4,
  },
};

export function getGrab3dPreset(styleId?: string | null): Grab3dAnimPreset {
  const safeId = sanitizeCosmeticForSlot(styleId ?? DEFAULT_GRAB_ITEM_ID, 'grab') as GrabItemId;
  return GRAB_3D_ANIMATIONS[safeId] ?? GRAB_3D_ANIMATIONS.grab_classic;
}

export interface GrabAnimationControllerDeps {
  camera: THREE.PerspectiveCamera;
  towerGroup: THREE.Group;
  playerRigs: Map<string, PlayerRig>;
  stepMeshes: Map<number, { mesh: THREE.Mesh }>;
  vfx: SceneVfxManager;
  physicsCallbacks: PhysicsCallbacks;
}

export function createGrabAnimationController3d(deps: GrabAnimationControllerDeps) {
  const { camera, towerGroup, playerRigs, stepMeshes, vfx, physicsCallbacks } = deps;

  const state = {
    active: false,
    actorId: '',
    targetId: '',
    styleId: DEFAULT_GRAB_ITEM_ID as string,
    phase: 'approach' as 'approach' | 'strike' | 'reel',
    strikeCooldown: 0.05,
    strikeImpacted: false,
    strikePower: 1.0,
    strikeDirX: 0,
    strikeDirZ: 1,
    reelTimer: 0,
    walkDustTimer: 0,
    hitCount: 0,
  };

  function triggerReturnJump(rig: PlayerRig) {
    rig.fishingPole.visible = false;
    rig.fishingLine.visible = false;
    rig.grabStrikeAnim.active = false;
    rig.grabWalkActive = false;
    rig.grabReelActive = false;
    rig.tossActive = false;
    rig.vel.set(0, 0, 0);
    rig.ragdollTimer = Math.min(rig.ragdollTimer, 0.22);

    const ang = Math.atan2(rig.root.position.z, rig.root.position.x);
    const rad = Math.max(STEP_INNER_R, Math.hypot(rig.root.position.x, rig.root.position.z));
    rig.currentAngle = ang;
    rig.currentRadius = rad;
    rig.currentY = rig.root.position.y;

    rig.jumpAnim.active = true;
    rig.jumpAnim.t = 0;
    rig.jumpAnim.duration = 0.56;
    rig.jumpAnim.height = 1.05;
    rig.jumpAnim.startAngle = ang;
    rig.jumpAnim.startRadius = rad;
    rig.jumpAnim.startY = rig.root.position.y;
    rig.jumpAnim.headingOffset = 0;
  }

  function updateBeatdown(
    dt: number,
    grabBeatdown: GrabBeatdownInfo | null,
    isLobby: boolean,
    phase: GamePhase,
    cutStep: number,
  ) {
    const beatStillValid =
      !isLobby &&
      phase !== 'victory' &&
      grabBeatdown !== null &&
      Boolean(playerRigs.get(grabBeatdown.actorId)) &&
      Boolean(playerRigs.get(grabBeatdown.targetId));

    if (!beatStillValid) {
      if (state.active) {
        const oldActor = playerRigs.get(state.actorId);
        const oldTarget = playerRigs.get(state.targetId);
        if (oldActor) triggerReturnJump(oldActor);
        if (oldTarget) triggerReturnJump(oldTarget);
        state.active = false;
        state.actorId = '';
        state.targetId = '';
      }
      return;
    }

    if (!grabBeatdown) return;

    if (
      !state.active ||
      state.actorId !== grabBeatdown.actorId ||
      state.targetId !== grabBeatdown.targetId
    ) {
      if (state.active) {
        const prevA = playerRigs.get(state.actorId);
        const prevT = playerRigs.get(state.targetId);
        if (prevA) triggerReturnJump(prevA);
        if (prevT) triggerReturnJump(prevT);
      }
      state.active = true;
      state.actorId = grabBeatdown.actorId;
      state.targetId = grabBeatdown.targetId;
      state.styleId = grabBeatdown.styleId ?? DEFAULT_GRAB_ITEM_ID;
      state.phase = 'approach';
      state.strikeCooldown = 0.04;
      state.strikeImpacted = false;
      state.reelTimer = 0;
      state.walkDustTimer = 0;
      state.hitCount = 0;
    } else if (grabBeatdown.styleId) {
      state.styleId = grabBeatdown.styleId;
    }

    const preset = getGrab3dPreset(state.styleId);
    const gActorRig = playerRigs.get(state.actorId)!;
    const gTargetRig = playerRigs.get(state.targetId)!;
    const gScale = gActorRig.root.scale.x;

    preset.customBeatdownHook?.({
      actorRig: gActorRig,
      targetRig: gTargetRig,
      dt,
      hitCount: state.hitCount,
    });

    const dx = gTargetRig.root.position.x - gActorRig.root.position.x;
    const dy = gTargetRig.root.position.y - gActorRig.root.position.y;
    const dz = gTargetRig.root.position.z - gActorRig.root.position.z;
    const horizDist = Math.hypot(dx, dz);
    const dirX = horizDist > 0.001 ? dx / horizDist : 0;
    const dirZ = horizDist > 0.001 ? dz / horizDist : 1;

    camera.updateMatrixWorld();
    _v1.copy(gTargetRig.root.position);
    _v1.y += 0.85 * gTargetRig.root.scale.y;
    towerGroup.localToWorld(_v1);
    _proj.copy(_v1).project(camera);
    const targetOffScreen =
      _proj.z > 1 ||
      _proj.z < -1 ||
      Math.abs(_proj.x) > 0.86 ||
      Math.abs(_proj.y) > 0.84;

    gActorRig.jumpAnim.active = false;
    gActorRig.throwAnim.active = false;
    gActorRig.catchAnim.active = false;

    if (gActorRig.potBashAnim.active) {
      gActorRig.fishingPole.visible = false;
      gActorRig.fishingLine.visible = false;
      gActorRig.grabWalkActive = false;
      gActorRig.grabStrikeAnim.active = false;
      gActorRig.grabReelActive = false;
      gActorRig.root.rotation.y = Math.atan2(dirX, dirZ);
      if (horizDist > 1.75 * gScale) {
        const bashLunge = Math.min(horizDist - 1.35 * gScale, 15.0 * dt);
        gActorRig.root.position.x += dirX * bashLunge;
        gActorRig.root.position.z += dirZ * bashLunge;
        gActorRig.root.position.y = THREE.MathUtils.damp(
          gActorRig.root.position.y,
          gTargetRig.root.position.y,
          12,
          dt,
        );
      }
    } else if (state.phase === 'reel') {
      state.reelTimer += dt;
      gActorRig.grabWalkActive = false;
      gActorRig.grabStrikeAnim.active = false;
      gActorRig.grabReelActive = true;
      gActorRig.fishingPole.visible = true;

      gActorRig.root.rotation.y = Math.atan2(dirX, dirZ);

      const destX = gActorRig.root.position.x + dirX * 1.15 * gScale;
      const destY = gActorRig.root.position.y + 0.35;
      const destZ = gActorRig.root.position.z + dirZ * 1.15 * gScale;
      _v2.set(
        destX - gTargetRig.root.position.x,
        destY - gTargetRig.root.position.y,
        destZ - gTargetRig.root.position.z,
      );
      const pullDist = _v2.length();
      if (pullDist > 0.001) _v2.divideScalar(pullDist);

      const reelSpeed = Math.min(34, 19 + state.reelTimer * 18);
      const stepMove = Math.min(pullDist, reelSpeed * dt);
      gTargetRig.tossActive = true;
      gTargetRig.ragdollTimer = Math.max(gTargetRig.ragdollTimer, 0.9);
      gTargetRig.root.position.addScaledVector(_v2, stepMove);
      gTargetRig.vel.copy(_v2).multiplyScalar(reelSpeed * 0.45);
      gTargetRig.angVel.set(10, 12, -9);

      gActorRig.root.updateMatrixWorld(true);
      gActorRig.fishingPoleTip.getWorldPosition(_v1);
      towerGroup.worldToLocal(_v1);
      _v3.copy(gTargetRig.root.position);
      _v3.y += 0.82 * gTargetRig.root.scale.y;
      _v4.copy(_v3).sub(_v1);
      const lineLen = Math.max(0.05, _v4.length());
      _v4.normalize();
      _qScratch.setFromUnitVectors(_yAxis, _v4);
      gActorRig.fishingLine.visible = true;
      gActorRig.fishingLine.position.copy(_v1);
      gActorRig.fishingLine.quaternion.copy(_qScratch);
      gActorRig.fishingLine.scale.set(1, lineLen, 1);

      if (pullDist <= 1.48 * gScale || state.reelTimer > 1.25) {
        gActorRig.fishingPole.visible = false;
        gActorRig.fishingLine.visible = false;
        gActorRig.grabReelActive = false;
        gTargetRig.vel.set(0, 0.8, 0);
        gTargetRig.root.position.set(destX, gActorRig.root.position.y + 0.05, destZ);
        state.phase = 'strike';
        state.strikeCooldown = 0.02;
        gActorRig.root.getWorldPosition(_v1);
        _v1.y += 1.0;
        vfx.triggerSakugaAtWorld(_v1, 'skip');
      }
    } else {
      gActorRig.fishingPole.visible = false;
      gActorRig.fishingLine.visible = false;
      gActorRig.grabReelActive = false;

      if (
        state.phase === 'strike' &&
        gTargetRig.tossActive &&
        (targetOffScreen || horizDist > 5.8 || Math.abs(dy) > 4.2)
      ) {
        state.phase = 'reel';
        state.reelTimer = 0;
        gActorRig.grabWalkActive = false;
        gActorRig.grabStrikeAnim.active = false;
        gActorRig.grabReelActive = true;
        gActorRig.fishingPole.visible = true;
        gActorRig.root.getWorldPosition(_v1);
        _v1.y += 1.2;
        vfx.triggerSakugaAtWorld(_v1, 'skip');
      } else if (state.phase === 'approach') {
        gActorRig.grabWalkActive = true;
        gActorRig.grabWalkPhase += dt * 15.5;
        gActorRig.root.rotation.y = Math.atan2(dirX, dirZ);

        const targetStandX = gTargetRig.root.position.x - dirX * 1.15 * gScale;
        const targetStandZ = gTargetRig.root.position.z - dirZ * 1.15 * gScale;
        const moveDx = targetStandX - gActorRig.root.position.x;
        const moveDz = targetStandZ - gActorRig.root.position.z;
        const moveDy = gTargetRig.root.position.y - gActorRig.root.position.y;
        const moveHoriz = Math.hypot(moveDx, moveDz);
        const walkStep = Math.min(moveHoriz, preset.approachSpeed * dt);
        if (moveHoriz > 0.001) {
          gActorRig.root.position.x += (moveDx / moveHoriz) * walkStep;
          gActorRig.root.position.z += (moveDz / moveHoriz) * walkStep;
        }
        gActorRig.root.position.y = THREE.MathUtils.damp(
          gActorRig.root.position.y,
          gTargetRig.root.position.y,
          8.5,
          dt,
        );
        const aCoreR = Math.hypot(gActorRig.root.position.x, gActorRig.root.position.z);
        const minCoreR = STEP_INNER_R + 0.15;
        if (aCoreR < minCoreR && aCoreR > 0.001) {
          gActorRig.root.position.x = (gActorRig.root.position.x / aCoreR) * minCoreR;
          gActorRig.root.position.z = (gActorRig.root.position.z / aCoreR) * minCoreR;
        }

        state.walkDustTimer -= dt;
        if (state.walkDustTimer <= 0) {
          state.walkDustTimer = 0.28;
        }

        if (horizDist <= 1.48 * gScale && Math.abs(moveDy) <= 1.05) {
          state.phase = 'strike';
          state.strikeCooldown = 0.03;
          gActorRig.grabWalkActive = false;
        }
      } else {
        gActorRig.root.rotation.y = Math.atan2(dirX, dirZ);

        if (!gActorRig.grabStrikeAnim.active) {
          if (horizDist > 1.58 * gScale || Math.abs(dy) > 1.0) {
            gActorRig.grabWalkActive = true;
            gActorRig.grabWalkPhase += dt * 16.5;
            const lungeStep = Math.min(Math.max(0, horizDist - 1.15 * gScale), 11.2 * dt);
            gActorRig.root.position.x += dirX * lungeStep;
            gActorRig.root.position.z += dirZ * lungeStep;
            gActorRig.root.position.y = THREE.MathUtils.damp(
              gActorRig.root.position.y,
              gTargetRig.root.position.y,
              9.5,
              dt,
            );
          } else {
            gActorRig.grabWalkActive = false;
            state.strikeCooldown -= dt;
            if (state.strikeCooldown <= 0) {
              const comboIdx = state.hitCount;
              state.hitCount++;
              const kinds = preset.comboSequence;
              const chosenKind = kinds[comboIdx % kinds.length];

              const isKnockback = chosenKind === 'uppercut' || comboIdx % 4 === 3;
              const power = isKnockback
                ? 1.7 + Math.random() * 0.6
                : chosenKind === 'kickR' || chosenKind === 'kickL'
                ? 1.05 + Math.random() * 0.35
                : 0.68 + Math.random() * 0.3;

              let hitX = dirX;
              let hitZ = dirZ;
              const tRad = Math.hypot(gTargetRig.root.position.x, gTargetRig.root.position.z);
              if (isKnockback && tRad > 0.001) {
                const outX = gTargetRig.root.position.x / tRad;
                const outZ = gTargetRig.root.position.z / tRad;
                if (hitX * outX + hitZ * outZ < 0.25) {
                  const sideSign = comboIdx % 2 === 0 ? 1 : -1;
                  hitX = outX * 0.68 - outZ * 0.73 * sideSign;
                  hitZ = outZ * 0.68 + outX * 0.73 * sideSign;
                  const hl = Math.hypot(hitX, hitZ) || 1;
                  hitX /= hl;
                  hitZ /= hl;
                }
              }

              gActorRig.grabStrikeAnim.active = true;
              gActorRig.grabStrikeAnim.kind = chosenKind;
              gActorRig.grabStrikeAnim.t = 0;
              gActorRig.grabStrikeAnim.duration = isKnockback ? 0.36 : 0.22;
              state.strikeImpacted = false;
              state.strikePower = power;
              state.strikeDirX = hitX;
              state.strikeDirZ = hitZ;
              state.strikeCooldown = isKnockback ? 0.09 : 0.04;
            }
          }
        }

        if (gActorRig.grabStrikeAnim.active) {
          gActorRig.grabWalkActive = false;
          gActorRig.grabStrikeAnim.t += dt;
          const su = gActorRig.grabStrikeAnim.t / gActorRig.grabStrikeAnim.duration;
          if (su >= 0.34 && !state.strikeImpacted) {
            state.strikeImpacted = true;
            const pwr = state.strikePower;
            const isUppercut = gActorRig.grabStrikeAnim.kind === 'uppercut';
            const isHeavyStrike = pwr >= 1.55;

            if (isHeavyStrike) {
              const horizKnock = (7.2 + pwr * 9.2) * (isUppercut ? 0.76 : 1.0);
              const upKnock = (3.8 + pwr * 4.4) * (isUppercut ? 1.25 : 1.0);
              const swirl = (Math.random() - 0.5) * 4.0 * pwr;
              const perpX = -state.strikeDirZ;
              const perpZ = state.strikeDirX;

              gTargetRig.tossActive = true;
              gTargetRig.ragdollTimer = Math.max(gTargetRig.ragdollTimer, 1.35);
              gTargetRig.vel.set(
                state.strikeDirX * horizKnock + perpX * swirl,
                upKnock,
                state.strikeDirZ * horizKnock + perpZ * swirl,
              );
              gTargetRig.angVel.set(0, 0, 0);
              injectRagdollImpulse(
                gTargetRig,
                state.strikeDirX * pwr * 3.5,
                pwr * 2.5,
                state.strikeDirZ * pwr * 3.5,
                1.55 * pwr,
              );
            } else {
              gTargetRig.tossActive = false;
              gTargetRig.ragdollTimer = Math.max(gTargetRig.ragdollTimer, 0.52);
              gTargetRig.root.position.x += state.strikeDirX * 0.14;
              gTargetRig.root.position.z += state.strikeDirZ * 0.14;
              injectRagdollImpulse(
                gTargetRig,
                state.strikeDirX * (1.5 + pwr * 1.1),
                1.1 + pwr * 0.7,
                state.strikeDirZ * (1.5 + pwr * 1.1),
                1.35 * pwr,
              );
            }

            _v1.copy(gTargetRig.root.position);
            _v1.y += 0.9 * gTargetRig.root.scale.y;
            towerGroup.localToWorld(_v1);
            vfx.triggerSakugaAtWorld(
              _v1,
              isHeavyStrike ? preset.sakugaHeavyHit : preset.sakugaLightHit,
            );
            vfx.spawnPaintExplosion(_v1, isHeavyStrike ? 8 : 4, 0.72 + pwr * 0.18);
            if (isHeavyStrike && stepMeshes.has(cutStep + 1)) {
              vfx.spawnPaintDecalOnStep(
                cutStep + Math.max(1, Math.round(gTargetRig.root.position.y / STEP_RISE)),
                gTargetRig.root.position.x,
                gTargetRig.root.position.z,
                0.85,
              );
            }
            const hitShake = Math.min(1.25, (0.44 + pwr * 0.36) * preset.shakeScale);
            const hitstopSec = isHeavyStrike ? 0.095 : 0.05;
            if (physicsCallbacks.onHitShake) {
              physicsCallbacks.onHitShake(hitShake, hitstopSec);
            } else {
              physicsCallbacks.onImpact(gTargetRig.root.position, hitShake);
            }
          }
          if (gActorRig.grabStrikeAnim.t >= gActorRig.grabStrikeAnim.duration) {
            gActorRig.grabStrikeAnim.active = false;
          }
        }
      }
    }

    gActorRig.currentAngle = Math.atan2(gActorRig.root.position.z, gActorRig.root.position.x);
    gActorRig.currentRadius = Math.hypot(gActorRig.root.position.x, gActorRig.root.position.z);
    gActorRig.currentY = gActorRig.root.position.y;
  }

  function triggerEventEffect(
    eventType: 'grab' | 'grabKnock',
    targetId: string,
    styleId?: string,
  ) {
    const rig = playerRigs.get(targetId);
    if (!rig) return;
    const preset = getGrab3dPreset(styleId);
    rig.root.getWorldPosition(_v1);
    _v1.y += 0.9;
    vfx.triggerSakugaAtWorld(_v1, eventType === 'grabKnock' ? preset.sakugaHeavyHit : 'impact');
    if (eventType === 'grabKnock') {
      vfx.spawnPaintExplosion(_v1, 16, 1.0 * preset.shakeScale);
    }
  }

  function onPotBashImpact(targetRigId: string) {
    if (state.active && state.targetId === targetRigId) {
      state.phase = 'strike';
      state.strikeCooldown = 0.35;
    }
  }

  return {
    state,
    triggerReturnJump,
    updateBeatdown,
    triggerEventEffect,
    onPotBashImpact,
  };
}

export function applyGrabActorBodyPose3d(rig: PlayerRig, elapsed: number, dt: number): void {
  let desiredBodyPitch = 0;
  let desiredBodyYaw = 0;

  if (rig.potBashAnim.active) {
    const bu = rig.potBashAnim.t / rig.potBashAnim.duration;
    if (bu < 0.36) {
      const w = bu / 0.36;
      desiredBodyPitch = -0.34 * w;
      desiredBodyYaw = -0.45 * w;
    } else if (bu < 0.64) {
      const sm = Math.sin(((bu - 0.36) / 0.28) * Math.PI);
      desiredBodyPitch = 0.44 * sm;
      desiredBodyYaw = 0.58 * sm;
    } else {
      const fl = (bu - 0.64) / 0.36;
      desiredBodyPitch = (1 - fl) * 0.16;
      desiredBodyYaw = (1 - fl) * 0.2;
    }
  } else if (rig.grabStrikeAnim.active) {
    const su = rig.grabStrikeAnim.t / rig.grabStrikeAnim.duration;
    const lunge = Math.sin(su * Math.PI);
    if (rig.grabStrikeAnim.kind === 'punchL' || rig.grabStrikeAnim.kind === 'punchR') {
      const side = rig.grabStrikeAnim.kind === 'punchR' ? -1 : 1;
      desiredBodyPitch = 0.28 * lunge;
      desiredBodyYaw = 0.56 * side * lunge;
    } else if (rig.grabStrikeAnim.kind === 'kickL' || rig.grabStrikeAnim.kind === 'kickR') {
      const side = rig.grabStrikeAnim.kind === 'kickR' ? -1 : 1;
      desiredBodyPitch = -0.26 * lunge;
      desiredBodyYaw = 0.34 * side * lunge;
    } else {
      desiredBodyPitch = -0.18 * lunge;
      desiredBodyYaw = -0.45 * lunge;
    }
  } else if (rig.grabReelActive) {
    desiredBodyPitch = -0.32 + Math.sin(elapsed * 20) * 0.08;
    desiredBodyYaw = 0.25;
  } else if (rig.grabWalkActive) {
    desiredBodyPitch = 0.2;
    desiredBodyYaw = Math.sin(rig.grabWalkPhase) * 0.14;
  }

  rig.ragPivot.rotation.x = THREE.MathUtils.damp(rig.ragPivot.rotation.x, desiredBodyPitch, 18, dt);
  rig.ragPivot.rotation.y = THREE.MathUtils.damp(rig.ragPivot.rotation.y, desiredBodyYaw, 18, dt);
  rig.ragPivot.rotation.z = THREE.MathUtils.damp(rig.ragPivot.rotation.z, 0, 18, dt);
}

export interface GrabLimbPoseTarget {
  torsoY: number;
  headY: number;
  hLx: number;
  hLy: number;
  hLz: number;
  hRx: number;
  hRy: number;
  hRz: number;
  fLy: number;
  fLz: number;
  fLxRot: number;
  fRy: number;
  fRz: number;
  fRxRot: number;
}

export function applyGrabActorLimbPose3d(
  rig: PlayerRig,
  elapsed: number,
  pose: GrabLimbPoseTarget,
): void {
  if (rig.grabReelActive) {
    const yank = Math.sin(elapsed * 20) * 0.14;
    pose.torsoY = 0.34 - 0.04;
    pose.headY = 1.44 - 0.04;
    pose.hRx = 0.34;
    pose.hRy = 1.02 + yank;
    pose.hRz = 0.24 - yank * 0.6;
    pose.hLx = -0.22;
    pose.hLy = 0.94 + yank;
    pose.hLz = 0.28;
    rig.fishingPole.rotation.x = -0.35 + yank * 1.1;
    rig.fishingPole.rotation.z = -0.15;
    pose.fLz = 0.16;
    pose.fRz = -0.12;
  } else if (rig.grabStrikeAnim.active) {
    const su = rig.grabStrikeAnim.t / rig.grabStrikeAnim.duration;
    const snap = su < 0.34 ? su / 0.34 : Math.max(0, 1 - (su - 0.34) / 0.66);
    const thrust = Math.pow(Math.sin(Math.min(1, snap) * Math.PI * 0.5), 0.75);
    if (rig.grabStrikeAnim.kind === 'punchR') {
      pose.hRx = 0.14;
      pose.hRy = 0.92 + thrust * 0.12;
      pose.hRz = 0.14 + thrust * 0.96;
      pose.hLx = -0.48;
      pose.hLy = 0.76;
      pose.hLz = -0.18;
      pose.fRz = 0.22;
      pose.fLz = -0.18;
    } else if (rig.grabStrikeAnim.kind === 'punchL') {
      pose.hLx = -0.14;
      pose.hLy = 0.92 + thrust * 0.12;
      pose.hLz = 0.14 + thrust * 0.96;
      pose.hRx = 0.48;
      pose.hRy = 0.76;
      pose.hRz = -0.18;
      pose.fLz = 0.22;
      pose.fRz = -0.18;
    } else if (rig.grabStrikeAnim.kind === 'kickR') {
      pose.fRy = 0.11 + thrust * 0.66;
      pose.fRz = 0.08 + thrust * 0.92;
      pose.fRxRot = -thrust * 1.42;
      pose.hLx = -0.68;
      pose.hRx = 0.68;
      pose.hLy = 1.02;
      pose.hRy = 0.98;
    } else if (rig.grabStrikeAnim.kind === 'kickL') {
      pose.fLy = 0.11 + thrust * 0.66;
      pose.fLz = 0.08 + thrust * 0.92;
      pose.fLxRot = -thrust * 1.42;
      pose.hLx = -0.68;
      pose.hRx = 0.68;
      pose.hLy = 0.98;
      pose.hRy = 1.02;
    } else {
      pose.torsoY += thrust * 0.16;
      pose.headY += thrust * 0.2;
      pose.hRx = 0.16;
      pose.hRy = 0.72 + thrust * 1.05;
      pose.hRz = 0.16 + thrust * 0.52;
      pose.hLx = -0.48;
      pose.hLy = 0.72;
      pose.hLz = -0.14;
    }
  } else if (rig.grabWalkActive) {
    const wp = rig.grabWalkPhase;
    const stride = Math.sin(wp);
    pose.torsoY = 0.34 + Math.abs(stride) * 0.07;
    pose.headY = 1.44 + Math.abs(stride) * 0.08;
    pose.fLy = 0.11 + Math.max(0, stride) * 0.24;
    pose.fLz = stride * 0.32;
    pose.fLxRot = -stride * 0.52;
    pose.fRy = 0.11 + Math.max(0, -stride) * 0.24;
    pose.fRz = -stride * 0.32;
    pose.fRxRot = stride * 0.52;
    pose.hLy = 0.84 + Math.max(0, -stride) * 0.14;
    pose.hLz = -stride * 0.36;
    pose.hRy = 0.84 + Math.max(0, stride) * 0.14;
    pose.hRz = stride * 0.36;
  }
}
