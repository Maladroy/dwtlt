import * as THREE from 'three';
import {
  DragState,
  PlayerRig,
  RagLimbState,
  STEP_ANGLE,
  STEP_INNER_R,
  STEP_OUTER_R,
  STEP_RISE,
  STEP_THICKNESS,
  TOWER_RADIUS,
} from './sceneConstants';

export function injectRagdollImpulse(rig: PlayerRig, vx: number, vy: number, vz: number, spin = 1): void {
  rig.vel.x += vx;
  rig.vel.y += vy;
  rig.vel.z += vz;
  rig.angVel.x += (vz * 0.45 + (Math.random() - 0.5) * 4.5) * spin;
  rig.angVel.y += ((Math.random() - 0.5) * 6.5) * spin;
  rig.angVel.z += (-vx * 0.45 + (Math.random() - 0.5) * 4.5) * spin;

  const list = [
    rig.limbs.head,
    rig.limbs.handL,
    rig.limbs.handR,
    rig.limbs.footL,
    rig.limbs.footR,
  ];
  for (let i = 0; i < list.length; i++) {
    const limb = list[i];
    const amp = i === 0 ? 0.55 : 1.15;
    limb.vel.x += (-vx * 0.14 + (Math.random() - 0.5) * 3.2) * amp;
    limb.vel.y += (-vy * 0.12 + (Math.random() - 0.35) * 3.0) * amp;
    limb.vel.z += (-vz * 0.14 + (Math.random() - 0.5) * 3.2) * amp;
    limb.rotVel.x += (Math.random() - 0.5) * 14 * amp;
    limb.rotVel.y += (Math.random() - 0.5) * 14 * amp;
    limb.rotVel.z += (Math.random() - 0.5) * 14 * amp;
  }
}

export function stepLimbSpring(
  obj: THREE.Object3D,
  limb: RagLimbState,
  tx: number,
  ty: number,
  tz: number,
  trx: number,
  tryRot: number,
  trz: number,
  isRag: boolean,
  stiffness: number,
  damping: number,
  dt: number,
): void {
  if (isRag) {
    const damp = Math.exp(-damping * dt);
    limb.vel.x = (limb.vel.x - limb.off.x * stiffness * dt) * damp;
    limb.vel.y = (limb.vel.y - limb.off.y * stiffness * dt) * damp;
    limb.vel.z = (limb.vel.z - limb.off.z * stiffness * dt) * damp;
    limb.off.addScaledVector(limb.vel, dt).clampLength(0, 0.55);

    limb.rotVel.x = (limb.rotVel.x - limb.rot.x * stiffness * 1.15 * dt) * damp;
    limb.rotVel.y = (limb.rotVel.y - limb.rot.y * stiffness * 1.15 * dt) * damp;
    limb.rotVel.z = (limb.rotVel.z - limb.rot.z * stiffness * 1.15 * dt) * damp;
    limb.rot.addScaledVector(limb.rotVel, dt);
  } else {
    limb.vel.set(0, 0, 0);
    limb.rotVel.set(0, 0, 0);
    limb.off.x = THREE.MathUtils.damp(limb.off.x, 0, 14, dt);
    limb.off.y = THREE.MathUtils.damp(limb.off.y, 0, 14, dt);
    limb.off.z = THREE.MathUtils.damp(limb.off.z, 0, 14, dt);
    limb.rot.x = THREE.MathUtils.damp(limb.rot.x, 0, 14, dt);
    limb.rot.y = THREE.MathUtils.damp(limb.rot.y, 0, 14, dt);
    limb.rot.z = THREE.MathUtils.damp(limb.rot.z, 0, 14, dt);
  }
  obj.position.set(tx + limb.off.x, ty + limb.off.y, tz + limb.off.z);
  obj.rotation.set(trx + limb.rot.x, tryRot + limb.rot.y, trz + limb.rot.z);
}

export interface PhysicsCallbacks {
  stepMeshes: Map<number, { mesh: THREE.Mesh }>;
  playerRigs: Map<string, PlayerRig>;
  spawnPaintDecalOnPillar: (angle: number, y: number, scale?: number) => void;
  spawnPaintDecalOnStep: (stepIdx: number, lx: number, lz: number, scale?: number) => void;
  onImpact: (localPos: THREE.Vector3, strength: number) => void;
  onHitShake?: (strength: number, hitstopSec: number) => void;
}

export function resolveDraggedCollisions(
  dragState: DragState,
  targetId: string,
  speed: number,
  cb: PhysicsCallbacks,
): void {
  let collidedStrength = 0;
  const lx = dragState.localPos.x;
  const ly = dragState.localPos.y;
  const lz = dragState.localPos.z;
  const rig = cb.playerRigs.get(targetId);
  const rigScale = rig ? rig.root.scale.x : 1;

  // 1. Tower core cylinder collision -> bright neon paint splash onto pillar
  const coreDist = Math.hypot(lx, lz);
  const minCoreDist = TOWER_RADIUS + 0.56 * rigScale;
  if (coreDist < minCoreDist && ly > -1 && ly < 42) {
    const nx = coreDist > 0.001 ? lx / coreDist : 1;
    const nz = coreDist > 0.001 ? lz / coreDist : 0;
    dragState.localPos.x = nx * minCoreDist;
    dragState.localPos.z = nz * minCoreDist;
    collidedStrength = Math.max(collidedStrength, THREE.MathUtils.clamp(speed / 11, 0.25, 1));
    if (rig) injectRagdollImpulse(rig, nx * 2.5, 1.2, nz * 2.5, 0.65);
    if (dragState.impactCooldown <= 0 && speed > 1.2) {
      const baseAngle = Math.atan2(nz, nx);
      cb.spawnPaintDecalOnPillar(baseAngle, ly, 1.1 + Math.random() * 0.5);
      if (speed > 4.2) {
        cb.spawnPaintDecalOnPillar(baseAngle + (Math.random() - 0.5) * 0.35, ly + (Math.random() - 0.5) * 0.6, 0.85 + Math.random() * 0.4);
      }
    }
  }

  // 2. Visible stair steps collision (pruned to Y-band) -> bright neon paint splash onto step
  const rNow = Math.hypot(dragState.localPos.x, dragState.localPos.z);
  if (rNow >= STEP_INNER_R - 0.35 && rNow <= STEP_OUTER_R + 0.35) {
    const aNow = Math.atan2(dragState.localPos.z, dragState.localPos.x);
    const sMin = Math.floor((dragState.localPos.y - 0.5) / STEP_RISE);
    const sMax = Math.ceil((dragState.localPos.y + 1.6 * rigScale) / STEP_RISE);
    const halfArc = STEP_ANGLE * 0.49;

    for (let stepIdx = sMin; stepIdx <= sMax; stepIdx++) {
      if (!cb.stepMeshes.has(stepIdx)) continue;
      const stepTop = stepIdx * STEP_RISE + 0.04;
      const stepBottom = stepTop - STEP_THICKNESS - 0.12;
      if (dragState.localPos.y < stepTop && dragState.localPos.y + 1.55 * rigScale > stepBottom) {
        const stepCenterAngle = stepIdx * STEP_ANGLE;
        const da = Math.atan2(Math.sin(aNow - stepCenterAngle), Math.cos(aNow - stepCenterAngle));
        if (Math.abs(da) < halfArc + 0.1) {
          const penTop = stepTop - dragState.localPos.y;
          if (penTop > 0 && penTop < 0.72) {
            dragState.localPos.y = stepTop;
            if (rig) injectRagdollImpulse(rig, 0, 1.8, 0, 0.45);
          } else {
            const sign = da >= 0 ? 1 : -1;
            const clampedA = stepCenterAngle + sign * (halfArc + 0.11);
            dragState.localPos.x = Math.cos(clampedA) * rNow;
            dragState.localPos.z = Math.sin(clampedA) * rNow;
            if (rig) injectRagdollImpulse(rig, -Math.sin(clampedA) * sign * 2, 0.8, Math.cos(clampedA) * sign * 2, 0.55);
          }
          if (dragState.impactCooldown <= 0 && speed > 1.2) {
            cb.spawnPaintDecalOnStep(stepIdx, dragState.localPos.x, dragState.localPos.z, 1.05 + Math.random() * 0.45);
            if (speed > 4.2) {
              cb.spawnPaintDecalOnStep(stepIdx, dragState.localPos.x + (Math.random() - 0.5) * 0.5, dragState.localPos.z + (Math.random() - 0.5) * 0.5, 0.85 + Math.random() * 0.35);
            }
          }
          collidedStrength = Math.max(collidedStrength, THREE.MathUtils.clamp(speed / 12, 0.22, 0.95));
        }
      }
    }
  }

  // 3. Other alive players collision
  for (const [otherId, otherRig] of cb.playerRigs.entries()) {
    if (otherId === targetId || !otherRig.root.visible) continue;
    const minPairHoriz = (rigScale + otherRig.root.scale.x) * 0.48;
    const maxPairVert = (rigScale + otherRig.root.scale.y) * 0.8;
    const dx = dragState.localPos.x - otherRig.root.position.x;
    const dy = dragState.localPos.y - otherRig.root.position.y;
    const dz = dragState.localPos.z - otherRig.root.position.z;
    const horiz = Math.hypot(dx, dz);
    if (horiz < minPairHoriz && Math.abs(dy) < maxPairVert) {
      const pushOut = minPairHoriz - horiz;
      const nx = horiz > 0.001 ? dx / horiz : 1;
      const nz = horiz > 0.001 ? dz / horiz : 0;
      dragState.localPos.x += nx * pushOut;
      dragState.localPos.z += nz * pushOut;
      otherRig.ragdollTimer = Math.max(otherRig.ragdollTimer, 0.55);
      injectRagdollImpulse(otherRig, -nx * Math.min(7, speed * 0.45), 2.2, -nz * Math.min(7, speed * 0.45), 1.1);
      if (rig) injectRagdollImpulse(rig, nx * 2.5, 1.4, nz * 2.5, 0.7);
      collidedStrength = Math.max(collidedStrength, THREE.MathUtils.clamp(speed / 10, 0.28, 1));
    }
  }

  // Clamp outer arena bounds
  const finalR = Math.hypot(dragState.localPos.x, dragState.localPos.z);
  if (finalR > STEP_OUTER_R + 3.2) {
    const sc = (STEP_OUTER_R + 3.2) / finalR;
    dragState.localPos.x *= sc;
    dragState.localPos.z *= sc;
  }

  if (collidedStrength > 0.15 && dragState.impactCooldown <= 0) {
    dragState.impactCooldown = 0.09;
    cb.onImpact(dragState.localPos, collidedStrength);
  }
}

export function resolveTossBounces(
  dragState: DragState,
  targetId: string,
  rig: PlayerRig,
  cutStep: number,
  cb: PhysicsCallbacks,
  outerBoundExtra = 3.2,
): void {
  const pos = rig.root.position;
  const vel = rig.vel;
  const rigScale = rig.root.scale.x;
  let hitStrength = 0;

  // 1. Tower core bounce -> bright neon paint splash on pillar
  const coreDist = Math.hypot(pos.x, pos.z);
  const minCoreDist = TOWER_RADIUS + 0.58 * rigScale;
  if (coreDist < minCoreDist && pos.y > -1 && pos.y < 42) {
    const nx = coreDist > 0.001 ? pos.x / coreDist : 1;
    const nz = coreDist > 0.001 ? pos.z / coreDist : 0;
    pos.x = nx * minCoreDist;
    pos.z = nz * minCoreDist;
    const vn = vel.x * nx + vel.z * nz;
    if (vn < 0) {
      vel.x -= 1.62 * vn * nx;
      vel.z -= 1.62 * vn * nz;
      vel.y *= 0.88;
      hitStrength = Math.max(hitStrength, THREE.MathUtils.clamp(Math.abs(vn) / 11, 0.2, 1));
      injectRagdollImpulse(rig, nx * 1.4, 0.8, nz * 1.4, 0.9);
      if (Math.abs(vn) > 1.4) {
        const baseAngle = Math.atan2(nz, nx);
        cb.spawnPaintDecalOnPillar(baseAngle, pos.y, 1.15 + Math.random() * 0.45);
        cb.spawnPaintDecalOnPillar(baseAngle + (Math.random() - 0.5) * 0.35, pos.y + (Math.random() - 0.5) * 0.5, 0.9);
      }
    }
  }

  // 2. Visible stair step bounce (pruned to Y-band) -> bright neon paint splash on step
  const rNow = Math.hypot(pos.x, pos.z);
  if (rNow >= STEP_INNER_R - 0.35 && rNow <= STEP_OUTER_R + 0.35) {
    const aNow = Math.atan2(pos.z, pos.x);
    const sMin = Math.floor((pos.y - 0.5) / STEP_RISE);
    const sMax = Math.ceil((pos.y + 1.5 * rigScale) / STEP_RISE);
    const halfArc = STEP_ANGLE * 0.49;

    for (let stepIdx = sMin; stepIdx <= sMax; stepIdx++) {
      if (!cb.stepMeshes.has(stepIdx)) continue;
      const stepTop = stepIdx * STEP_RISE + 0.04;
      const stepBottom = stepTop - STEP_THICKNESS - 0.14;
      if (pos.y < stepTop && pos.y + 1.4 * rigScale > stepBottom) {
        const stepCenterAngle = stepIdx * STEP_ANGLE;
        const da = Math.atan2(Math.sin(aNow - stepCenterAngle), Math.cos(aNow - stepCenterAngle));
        if (Math.abs(da) < halfArc + 0.12) {
          const penTop = stepTop - pos.y;
          if (penTop > 0 && penTop < 0.78 && vel.y <= 0) {
            pos.y = stepTop;
            const impactVy = Math.abs(vel.y);
            vel.y = impactVy > 2.2 ? impactVy * 0.46 : 0;
            vel.x *= 0.76;
            vel.z *= 0.76;
            if (impactVy > 2.0) {
              hitStrength = Math.max(hitStrength, THREE.MathUtils.clamp(impactVy / 14, 0.18, 0.9));
              injectRagdollImpulse(rig, 0, 1.2, 0, 0.65);
              cb.spawnPaintDecalOnStep(stepIdx, pos.x, pos.z, 1.15 + Math.random() * 0.45);
            }
          } else {
            const sign = da >= 0 ? 1 : -1;
            const clampedA = stepCenterAngle + sign * (halfArc + 0.13);
            pos.x = Math.cos(clampedA) * rNow;
            pos.z = Math.sin(clampedA) * rNow;
            const tx = -Math.sin(clampedA) * sign;
            const tz = Math.cos(clampedA) * sign;
            const vt = vel.x * tx + vel.z * tz;
            if (vt < 0) {
              vel.x -= 1.55 * vt * tx;
              vel.z -= 1.55 * vt * tz;
              hitStrength = Math.max(hitStrength, THREE.MathUtils.clamp(Math.abs(vt) / 11, 0.2, 0.92));
              injectRagdollImpulse(rig, tx * 1.6, 0.9, tz * 1.6, 0.85);
              cb.spawnPaintDecalOnStep(stepIdx, pos.x, pos.z, 1.1 + Math.random() * 0.4);
            }
          }
        }
      }
    }
  }

  // 3. Bounce off other alive players & transfer ragdoll momentum
  for (const [otherId, otherRig] of cb.playerRigs.entries()) {
    if (otherId === targetId || !otherRig.root.visible) continue;
    const minPairHoriz = (rigScale + otherRig.root.scale.x) * 0.5;
    const maxPairVert = (rigScale + otherRig.root.scale.y) * 0.78;
    const dx = pos.x - otherRig.root.position.x;
    const dy = pos.y - otherRig.root.position.y;
    const dz = pos.z - otherRig.root.position.z;
    const horiz = Math.hypot(dx, dz);
    if (horiz < minPairHoriz && Math.abs(dy) < maxPairVert) {
      const nx = horiz > 0.001 ? dx / horiz : 1;
      const nz = horiz > 0.001 ? dz / horiz : 0;
      const overlap = minPairHoriz - horiz;
      pos.x += nx * overlap;
      pos.z += nz * overlap;
      const vn = vel.x * nx + vel.z * nz;
      if (vn < 0) {
        vel.x -= 1.4 * vn * nx;
        vel.z -= 1.4 * vn * nz;
        vel.y = Math.max(vel.y, 1.8);
        otherRig.ragdollTimer = Math.max(otherRig.ragdollTimer, 0.6);
        injectRagdollImpulse(otherRig, -nx * Math.max(2.5, Math.abs(vn) * 0.7), 2.4, -nz * Math.max(2.5, Math.abs(vn) * 0.7), 1.15);
        hitStrength = Math.max(hitStrength, THREE.MathUtils.clamp(Math.abs(vn) / 10, 0.28, 1));
      }
    }
  }

  // Clamp outer arena & floor so tossed ragdoll stays in sight (or flies wide during Grab beatdown)
  const finalR = Math.hypot(pos.x, pos.z);
  const maxR = STEP_OUTER_R + outerBoundExtra;
  if (finalR > maxR) {
    const sc = maxR / finalR;
    pos.x *= sc;
    pos.z *= sc;
    vel.x *= -0.45;
    vel.z *= -0.45;
    hitStrength = Math.max(hitStrength, 0.25);
  }
  const minFloorY = cutStep * STEP_RISE - 0.6;
  if (pos.y < minFloorY) {
    pos.y = minFloorY;
    if (vel.y < -2.2) {
      hitStrength = Math.max(hitStrength, THREE.MathUtils.clamp(Math.abs(vel.y) / 14, 0.2, 0.85));
      vel.y = Math.abs(vel.y) * 0.42;
    } else {
      vel.y = 0;
    }
    vel.x *= 0.72;
    vel.z *= 0.72;
  }

  if (hitStrength > 0.22 && dragState.impactCooldown <= 0) {
    dragState.impactCooldown = 0.11;
    cb.onImpact(pos, hitStrength);
  }
}
