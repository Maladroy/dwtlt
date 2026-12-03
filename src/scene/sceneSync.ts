import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { MatchState, PlayerState } from '../engine/gameTypes';
import {
  injectRagdollImpulse,
  PhysicsCallbacks,
  resolveTossBounces,
  stepLimbSpring,
} from './ragdollPhysics';
import {
  buildMannequinRig,
  disposePlayerRig,
  drawChatBubbleCanvas,
  drawNameBadgeCanvas,
  updateRigAvatarTexture,
} from './sceneAssets';
import {
  _proj,
  _v1,
  _v2,
  _v3,
  _v4,
  DisposableResource,
  DragState,
  GrabBeatdownInfo,
  HOME_SUMMIT_STEP,
  HOME_SUMMIT_Y,
  MATCH_CAMERA_POSITION,
  MATCH_CAMERA_TARGET,
  MannequinGeos,
  PlayerRig,
  SceneDragMode,
  STEP_ANGLE,
  STEP_INNER_R,
  STEP_OUTER_R,
  STEP_RISE,
} from './sceneConstants';
import { SceneVfxManager } from './sceneVfx';
import {
  applyGrabActorBodyPose3d,
  applyGrabActorLimbPose3d,
  createGrabAnimationController3d,
  createInkThrowController3d,
  updateTargetInkOverlay3d,
} from './animations';

const _offsetScratch = { angle: 0, radius: 0, y: 0 };

function computeStepOffset(stepIndex: number, laneIdx: number, totalOnStep: number) {
  const baseAngle = stepIndex * STEP_ANGLE;
  const maxSpan = totalOnStep >= 5 ? 0.78 : 0.68;
  const spreadStep = totalOnStep <= 1 ? 0 : Math.min(0.24, maxSpan / Math.max(1, totalOnStep - 1));
  const spreadAngle = totalOnStep <= 1 ? 0 : (laneIdx - (totalOnStep - 1) / 2) * spreadStep;
  const radialFrac =
    totalOnStep <= 1
      ? 0.5
      : totalOnStep === 2
      ? laneIdx === 0
        ? 0.34
        : 0.72
      : totalOnStep >= 5
      ? laneIdx % 3 === 0
        ? 0.2
        : laneIdx % 3 === 1
        ? 0.52
        : 0.84
      : laneIdx % 2 === 0
      ? 0.28
      : 0.78;
  _offsetScratch.angle = baseAngle + spreadAngle;
  _offsetScratch.radius = STEP_INNER_R + (STEP_OUTER_R - STEP_INNER_R) * radialFrac;
  _offsetScratch.y = stepIndex * STEP_RISE + 0.04;
  return _offsetScratch;
}

function computeGroundOffset(idx: number, total: number, towerRotY: number) {
  const spread = Math.min(Math.PI * 1.15, Math.max(0.85, (total - 1) * 0.46));
  const frac = total <= 1 ? 0 : idx / (total - 1) - 0.5;
  const worldFrontAngle = Math.PI / 2 - towerRotY;
  _offsetScratch.angle = worldFrontAngle + (total <= 1 ? 0.36 : frac * spread);
  _offsetScratch.radius = total <= 1 ? STEP_OUTER_R + 1.35 : STEP_OUTER_R + 1.55 - (idx % 2) * 0.95;
  _offsetScratch.y = 0.04;
  return _offsetScratch;
}

function computeHomeSummitOffset(towerRotY: number) {
  const worldFrontAngle = Math.PI / 2 - towerRotY;
  _offsetScratch.angle = worldFrontAngle + 0.34;
  _offsetScratch.radius = 2.15;
  _offsetScratch.y = HOME_SUMMIT_Y + 0.04;
  return _offsetScratch;
}

function wrapAngle(a: number): number {
  return Math.atan2(Math.sin(a), Math.cos(a));
}

export interface SceneSyncDeps {
  canvas: HTMLCanvasElement;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  keyLight: THREE.DirectionalLight;
  towerGroup: THREE.Group;
  coreMesh: THREE.Mesh;
  groundGroup: THREE.Group;
  summitGroup: THREE.Group;
  stepGeo: THREE.BufferGeometry;
  stepMatDefault: THREE.MeshToonMaterial;
  stepMatDanger: THREE.MeshToonMaterial;
  toonGrad: THREE.DataTexture;
  outlineMat: THREE.ShaderMaterial;
  hoverOutlineMat: THREE.ShaderMaterial;
  mannequinGeos: MannequinGeos;
  stepMeshes: Map<number, { mesh: THREE.Mesh }>;
  playerRigs: Map<string, PlayerRig>;
  pot: {
    group: THREE.Group;
    steamPuffs: THREE.Mesh[];
    potMat: THREE.MeshToonMaterial;
    accentMat: THREE.MeshToonMaterial;
  };
  victoryCrown: THREE.Group;
  victoryHalo: THREE.Mesh;
  dragState: DragState;
  vfx: SceneVfxManager;
  physicsCallbacks: PhysicsCallbacks;
  disposables: DisposableResource[];
  fillEligibleDragIds: () => string[];
  getHoveredPlayerId: () => string | null;
  clearHover: () => void;
  hasManualCamera: () => boolean;
  resetManualCamera: () => void;
  onInkImpact?: () => void;
  getProps: () => {
    matchState: MatchState;
    maxHealth: number;
    powerBarMax: number;
    dragMode: SceneDragMode;
    grabActorId?: string | null;
    inkActorId?: string | null;
    grabBeatdown?: GrabBeatdownInfo | null;
    lobbyPreviewPlayers?: {
      id: string;
      name: string;
      color: string;
      avatarDataUrl?: string | null;
      skinCensored?: boolean;
      equippedTorsoId?: PlayerState['equippedTorsoId'];
      equippedHeadId?: PlayerState['equippedHeadId'];
    }[];
    homePreviewSide?: 'front' | 'back';
    typingByPlayer?: Record<string, string>;
    highlightedTargetId?: string | null;
    spectateTargetId?: string | null;
  };
}

export function createSceneSynchronizer(deps: SceneSyncDeps) {
  const {
    canvas,
    camera,
    controls,
    keyLight,
    towerGroup,
    coreMesh,
    groundGroup,
    summitGroup,
    stepGeo,
    stepMatDefault,
    stepMatDanger,
    toonGrad,
    outlineMat,
    hoverOutlineMat,
    mannequinGeos,
    stepMeshes,
    playerRigs,
    pot,
    victoryCrown,
    victoryHalo,
    dragState,
    vfx,
    physicsCallbacks,
    disposables,
    fillEligibleDragIds,
    getHoveredPlayerId,
    clearHover,
    hasManualCamera,
    resetManualCamera,
    onInkImpact,
    getProps,
  } = deps;

  const activeIdsSet = new Set<string>();
  const playersOnStep = new Map<number, string[]>();
  const stepBucketPool: string[][] = [];
  const lobbyDisplayScratch: Pick<
    PlayerState,
    | 'id'
    | 'name'
    | 'color'
    | 'avatarDataUrl'
    | 'skinCensored'
    | 'equippedTorsoId'
    | 'equippedHeadId'
    | 'health'
    | 'power'
    | 'alive'
    | 'inkRemaining'
  >[] = [];
  const emptyIds: string[] = [];

  const potPos = new THREE.Vector3(0, 2.5, 4);
  const potPassAnim = {
    active: false,
    fromRigId: null as string | null,
    hitTargetRigId: null as string | null,
    hitTriggered: false,
    bashReturnToSender: false,
    fromAngle: 0,
    fromRadius: 4,
    fromY: 2.5,
    hitImpactPos: new THREE.Vector3(),
    t: 0,
    duration: 1.15,
  };
  const potBurnTossAnim = {
    active: false,
    start: new THREE.Vector3(),
    t: 0,
    duration: 1.75,
    peakHeight: 2.55,
  };
  const potVictoryPop = { active: false, t: 0, start: new THREE.Vector3() };

  function startPotPass(
    duration = 1.15,
    fromRigId: string | null = null,
    hitTargetRigId: string | null = null,
    bashReturnToSender = false,
  ) {
    potBurnTossAnim.active = false;
    potPassAnim.active = true;
    potPassAnim.fromRigId = fromRigId;
    potPassAnim.hitTargetRigId = hitTargetRigId;
    potPassAnim.hitTriggered = false;
    potPassAnim.bashReturnToSender = bashReturnToSender;
    potPassAnim.t = 0;
    potPassAnim.duration = duration;
    potPassAnim.fromAngle = Math.atan2(potPos.z, potPos.x);
    potPassAnim.fromRadius = Math.max(STEP_INNER_R + 0.5, Math.hypot(potPos.x, potPos.z));
    potPassAnim.fromY = potPos.y;
    potPassAnim.hitImpactPos.copy(potPos);
  }

  const grabAnimCtrl = createGrabAnimationController3d({
    camera,
    towerGroup,
    playerRigs,
    stepMeshes,
    vfx,
    physicsCallbacks,
  });
  const grabBeatState = grabAnimCtrl.state;

  const inkAnimCtrl = createInkThrowController3d({
    towerGroup,
    toonGrad,
    outlineMat,
    mannequinGeos,
    playerRigs,
    stepMeshes,
    vfx,
    disposables,
    onInkImpact,
  });

  let lastProcessedEffectId = 0;
  let lastProcessedSpeechId = 0;
  let chatOrderSeq = 30;
  let lastCutStepObserved = 0;
  let smoothTowerRot = 0;
  let smoothTowerScrollY = 0;
  let matchActiveTimer = 0;
  let victoryTimer = 0;
  let victoryBurstStage = 0;
  let wasVictoryPhase = false;
  let prevSyncMode: 'home' | 'lobby' | 'match' | 'victory' | null = null;
  let lastSpectateTargetId: string | null = null;

  return function syncSceneWithMatch(dt: number, elapsed: number) {
    const {
      matchState: ms,
      maxHealth: maxHp,
      powerBarMax: pwMax,
      dragMode: activeDragMode,
      grabActorId = null,
      inkActorId = null,
      grabBeatdown = null,
      lobbyPreviewPlayers,
      homePreviewSide = 'front',
      typingByPlayer,
      highlightedTargetId = null,
      spectateTargetId = null,
    } = getProps();

    if (dragState.impactCooldown > 0) {
      dragState.impactCooldown = Math.max(0, dragState.impactCooldown - dt);
    }

    const isHome = ms.phase === 'home';
    const isLobby = isHome || ms.phase === 'lobby';
    const syncMode: 'home' | 'lobby' | 'match' | 'victory' = isHome
      ? 'home'
      : ms.phase === 'lobby'
      ? 'lobby'
      : ms.phase === 'victory'
      ? 'victory'
      : 'match';
    const switchedBetweenHomeAndLobby =
      (prevSyncMode === 'home' && syncMode === 'lobby') ||
      (prevSyncMode === 'lobby' && syncMode === 'home');
    if (prevSyncMode !== null && prevSyncMode !== syncMode) {
      resetManualCamera();
    }
    const normalizedSpectateTargetId = spectateTargetId ?? null;
    if (normalizedSpectateTargetId !== lastSpectateTargetId) {
      lastSpectateTargetId = normalizedSpectateTargetId;
      if (!isLobby) {
        resetManualCamera();
      }
    }
    prevSyncMode = syncMode;
    let displayPlayers: readonly Pick<
      PlayerState,
      | 'id'
      | 'name'
      | 'color'
      | 'avatarDataUrl'
      | 'skinCensored'
      | 'equippedTorsoId'
      | 'equippedHeadId'
      | 'health'
      | 'power'
      | 'alive'
      | 'inkRemaining'
    >[];
    if (isLobby) {
      const preview = lobbyPreviewPlayers || [];
      lobbyDisplayScratch.length = preview.length;
      for (let i = 0; i < preview.length; i++) {
        const p = preview[i];
        const censored = Boolean(p.skinCensored);
        const effAvatar = censored ? null : p.avatarDataUrl ?? null;
        let slot = lobbyDisplayScratch[i];
        if (!slot) {
          slot = {
            id: p.id,
            name: p.name,
            color: p.color,
            avatarDataUrl: effAvatar,
            skinCensored: censored,
            equippedTorsoId: p.equippedTorsoId,
            equippedHeadId: p.equippedHeadId,
            health: 2,
            power: 0,
            alive: true,
            inkRemaining: 0,
          };
          lobbyDisplayScratch[i] = slot;
        } else {
          slot.id = p.id;
          slot.name = p.name;
          slot.color = p.color;
          slot.avatarDataUrl = effAvatar;
          slot.skinCensored = censored;
          slot.equippedTorsoId = p.equippedTorsoId;
          slot.equippedHeadId = p.equippedHeadId;
        }
      }
      displayPlayers = lobbyDisplayScratch;
    } else {
      displayPlayers = ms.players;
    }

    const cutStep = isLobby ? 0 : ms.cutStep;
    const eligibleDragIds = activeDragMode === 'none' ? emptyIds : fillEligibleDragIds();
    if (activeDragMode === 'none') {
      if (dragState.active) {
        dragState.active = false;
        controls.enabled = true;
        canvas.style.cursor = 'default';
        const droppedRig = playerRigs.get(dragState.targetId);
        if (droppedRig) droppedRig.ragdollTimer = Math.max(droppedRig.ragdollTimer, 0.35);
      }
      clearHover();
      if (canvas.style.cursor !== 'default') canvas.style.cursor = 'default';
    }

    stepMatDanger.emissiveIntensity = 0.5 + Math.sin(elapsed * 5.2) * 0.25;
    hoverOutlineMat.uniforms.uOutline.value = 0.072 + Math.sin(elapsed * 12) * 0.014;

    if (cutStep > lastCutStepObserved) {
      for (let s = lastCutStepObserved + 1; s <= cutStep; s++) {
        const entry = stepMeshes.get(s);
        if (entry) {
          towerGroup.remove(entry.mesh);
          stepMeshes.delete(s);
        }
        vfx.spawnStepCrumble(s);
      }
    } else if (cutStep < lastCutStepObserved) {
      for (const [idx, entry] of stepMeshes.entries()) {
        towerGroup.remove(entry.mesh);
        stepMeshes.delete(idx);
      }
    }
    lastCutStepObserved = cutStep;

    const minVisibleStep = isHome ? 1 : cutStep + 1;
    const maxVisibleStep = isHome ? HOME_SUMMIT_STEP - 1 : cutStep + maxHp + 18;
    for (const [idx, entry] of stepMeshes.entries()) {
      if (idx < minVisibleStep || idx > maxVisibleStep) {
        towerGroup.remove(entry.mesh);
        stepMeshes.delete(idx);
      }
    }

    for (let s = minVisibleStep; s <= maxVisibleStep; s++) {
      let entry = stepMeshes.get(s);
      if (!entry) {
        const mesh = new THREE.Mesh(stepGeo, stepMatDefault);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.add(new THREE.Mesh(stepGeo, outlineMat));
        mesh.position.y = s * STEP_RISE;
        mesh.rotation.y = -s * STEP_ANGLE;
        towerGroup.add(mesh);
        entry = { mesh };
        stepMeshes.set(s, entry);
      }
      const isLastStep = !isLobby && ms.phase !== 'victory' && s === cutStep + 1;
      entry.mesh.material = isLastStep ? stepMatDanger : stepMatDefault;
    }

    const targetTowerRot = (cutStep + 2) * STEP_ANGLE - Math.PI / 2;
    const targetTowerScrollY = cutStep * STEP_RISE;
    smoothTowerRot = THREE.MathUtils.damp(smoothTowerRot, targetTowerRot, 4.5, dt);
    smoothTowerScrollY = THREE.MathUtils.damp(smoothTowerScrollY, targetTowerScrollY, 4.5, dt);
    towerGroup.rotation.y = smoothTowerRot;
    towerGroup.position.y = -smoothTowerScrollY;

    if (isHome) {
      summitGroup.visible = true;
      groundGroup.visible = false;
      coreMesh.position.y = HOME_SUMMIT_Y - 28;
      keyLight.position.set(-7, HOME_SUMMIT_Y + 13, 9);
      keyLight.target.position.set(0, HOME_SUMMIT_Y, 0);
      keyLight.target.updateMatrixWorld();
      matchActiveTimer = 0;
    } else if (isLobby) {
      summitGroup.visible = false;
      groundGroup.visible = true;
      coreMesh.position.y = smoothTowerScrollY + 14;
      keyLight.position.set(-7, 13, 9);
      keyLight.target.position.set(0, 0, 0);
      keyLight.target.updateMatrixWorld();
      matchActiveTimer = 0;
    } else {
      summitGroup.visible = false;
      coreMesh.position.y = smoothTowerScrollY + 14;
      keyLight.position.set(-7, 13, 9);
      keyLight.target.position.set(0, 0, 0);
      keyLight.target.updateMatrixWorld();
      matchActiveTimer += dt;
      if (matchActiveTimer > 0.78) groundGroup.visible = false;
    }

    let turnUrgency = 0;
    if (!isLobby && ms.phase === 'burn') {
      turnUrgency = 1;
    } else if (!isLobby && ms.phase === 'turn' && ms.turnDuration > 0) {
      turnUrgency = 1 - THREE.MathUtils.clamp(ms.turnTimeRemaining / ms.turnDuration, 0, 1);
    }
    const fastPulse =
      ms.phase === 'turn' && ms.turnTimeRemaining <= 4.0 ? 0.78 + 0.22 * Math.sin(elapsed * 18) : 1.0;
    const urgentGlow = Math.pow(turnUrgency, 1.5) * fastPulse;

    activeIdsSet.clear();
    for (let i = 0; i < displayPlayers.length; i++) {
      activeIdsSet.add(displayPlayers[i].id);
    }
    for (const [pid, rig] of playerRigs.entries()) {
      if (!activeIdsSet.has(pid)) {
        towerGroup.remove(rig.root);
        disposePlayerRig(rig);
        playerRigs.delete(pid);
      }
    }

    let bucketIdx = 0;
    playersOnStep.clear();
    if (!isLobby) {
      for (let i = 0; i < displayPlayers.length; i++) {
        const p = displayPlayers[i];
        if (!p.alive) continue;
        const stepIdx = cutStep + p.health;
        let arr = playersOnStep.get(stepIdx);
        if (!arr) {
          arr = stepBucketPool[bucketIdx];
          if (!arr) {
            arr = [];
            stepBucketPool[bucketIdx] = arr;
          }
          arr.length = 0;
          bucketIdx++;
          playersOnStep.set(stepIdx, arr);
        }
        arr.push(p.id);
      }
    }

    const activeHolderId = isLobby ? null : ms.players[ms.activePlayerIndex]?.id ?? null;
    const hoveredPlayerId = getHoveredPlayerId();
    const playerCount = displayPlayers.length;
    const playerScale = isHome ? 1.0 : THREE.MathUtils.clamp(1.0 - Math.max(0, playerCount - 3) * 0.08, 0.58, 1.0);
    const cosTower = Math.cos(smoothTowerRot);
    const sinTower = Math.sin(smoothTowerRot);
    const camLocalX = camera.position.x * cosTower - camera.position.z * sinTower;
    const camLocalZ = camera.position.x * sinTower + camera.position.z * cosTower;

    for (let idx = 0; idx < displayPlayers.length; idx++) {
      const p = displayPlayers[idx];
      let rig = playerRigs.get(p.id);
      if (!rig) {
        rig = buildMannequinRig(p.id, p.name, p.color, toonGrad, outlineMat, hoverOutlineMat, mannequinGeos);
        const initOff = isHome
          ? computeHomeSummitOffset(towerGroup.rotation.y)
          : isLobby
          ? computeGroundOffset(idx, displayPlayers.length, towerGroup.rotation.y)
          : computeStepOffset(cutStep + p.health, idx, displayPlayers.length);
        rig.currentAngle = initOff.angle;
        rig.currentRadius = initOff.radius;
        rig.currentY = initOff.y;
        rig.lastHealth = p.health;
        rig.prevHealth = p.health;
        rig.hpAnimPrevHealth = p.health;
        rig.lastCutStep = cutStep;
        rig.wasLobby = isLobby;
        rig.root.scale.setScalar(playerScale);
        towerGroup.add(rig.root);
        towerGroup.add(rig.fishingLine);
        playerRigs.set(p.id, rig);
      }

      const nextScale = THREE.MathUtils.damp(rig.root.scale.x, playerScale, 7, dt);
      rig.root.scale.setScalar(nextScale);
      const spriteComp = 1 / Math.pow(Math.max(0.5, nextScale), 0.52);

      updateRigAvatarTexture(rig, p.skinCensored ? null : p.avatarDataUrl ?? null);
      rig.cosmetics.sync(p, p.skinCensored);

      // Update active Grab Beatdown state once per frame on first loop pass
      if (idx === 0) {
        grabAnimCtrl.updateBeatdown(dt, grabBeatdown, isLobby, ms.phase, cutStep);
      }

      // Detect health loss / gain transitions during live matches
      if (!isLobby && !rig.wasLobby && p.health !== rig.prevHealth) {
        rig.hpAnimPrevHealth = rig.prevHealth;
        rig.hpAnimKind = p.health > rig.prevHealth ? 'gain' : 'loss';
        rig.hpAnimDuration = p.health > rig.prevHealth ? 0.88 : 0.78;
        rig.hpAnimTimer = rig.hpAnimDuration;
        if (p.health > rig.prevHealth) {
          rig.cheerAnim.active = true;
          rig.cheerAnim.t = 0;
          rig.cheerAnim.duration = 0.75;
        }
        rig.prevHealth = p.health;
      } else if (isLobby) {
        rig.prevHealth = p.health;
        rig.hpAnimPrevHealth = p.health;
        rig.hpAnimTimer = 0;
        rig.hpAnimKind = null;
      }

      if (rig.hpAnimTimer > 0) {
        rig.hpAnimTimer = Math.max(0, rig.hpAnimTimer - dt);
        if (rig.hpAnimTimer === 0) {
          rig.hpAnimKind = null;
        }
      }

      const isActiveTurnBadge =
        p.id === activeHolderId && (ms.phase === 'turn' || ms.phase === 'passing' || ms.phase === 'burn');

      const activeTargetingActor = activeDragMode === 'grab' ? grabActorId : inkActorId;
      const isEligibleTarget =
        activeDragMode !== 'none' &&
        p.id !== activeTargetingActor &&
        eligibleDragIds.includes(p.id);
      const isTargetHighlighted =
        isEligibleTarget &&
        (hoveredPlayerId === p.id ||
          highlightedTargetId === p.id ||
          (dragState.active && dragState.targetId === p.id));
      const highlightState: 'none' | 'eligible' | 'hovered' = isTargetHighlighted
        ? 'hovered'
        : isEligibleTarget
        ? 'eligible'
        : 'none';

      const powerRatio = pwMax > 0 ? Math.max(0, Math.min(1, p.power / pwMax)) : 0;
      const badgeBucket = Math.round(powerRatio * 20);
      const showHearts = !isLobby;
      const hpAnimProgress =
        rig.hpAnimTimer > 0 && rig.hpAnimDuration > 0
          ? 1 - rig.hpAnimTimer / rig.hpAnimDuration
          : 1;
      const hpAnimFrame = rig.hpAnimTimer > 0 ? Math.min(14, Math.floor(hpAnimProgress * 14)) : -1;
      const badgeKey = `${p.name}|${p.color}|${isActiveTurnBadge}|${badgeBucket}|${showHearts ? p.health : -1}|${maxHp}|${rig.hpAnimKind ?? ''}|${hpAnimFrame}|${highlightState}`;
      if (rig.lastBadgeKey !== badgeKey) {
        rig.lastBadgeKey = badgeKey;
        drawNameBadgeCanvas(
          rig.badgeCanvas,
          rig.badgeCtx,
          p.name,
          p.color,
          isActiveTurnBadge,
          badgeBucket / 20,
          p.health,
          maxHp,
          showHearts,
          rig.hpAnimKind,
          hpAnimProgress,
          rig.hpAnimPrevHealth,
          highlightState,
        );
        rig.badgeTex.needsUpdate = true;
      }

      const isVictor = ms.phase === 'victory' && p.id === ms.winnerId;
      rig.namePlate.visible = p.alive;
      let platePulse = 1;
      if (isTargetHighlighted) {
        platePulse = 1.12 + Math.sin(elapsed * 14) * 0.06;
      } else if (isEligibleTarget) {
        platePulse = 1.06 + Math.sin(elapsed * 10) * 0.04;
      } else if (isActiveTurnBadge) {
        platePulse = 1.08 + Math.sin(elapsed * 7.5) * 0.04;
      }
      const plateScale = spriteComp * platePulse;
      rig.namePlate.scale.set(1.62 * plateScale, 1, 1.62 * plateScale);

      // Update temporary ink splatter overlay on target mannequin only
      const showInkOverlay = updateTargetInkOverlay3d(rig, p, isLobby, dt);

      // Reset persisted answer bubble when floor changes, match is idle/victory, or player is eliminated
      if (isLobby || ms.phase === 'victory' || !p.alive) {
        rig.persistedAnswer = null;
        rig.persistedAnswerFloor = ms.floor;
        rig.chatTimer = 0;
      } else if (rig.persistedAnswerFloor !== ms.floor) {
        rig.persistedAnswer = null;
        rig.persistedAnswerFloor = ms.floor;
        rig.chatTimer = 0;
      }

      // 3D Sakuga chat bubble: real-time typing preview OR persistent right answer + rarity tag above head
      const liveTypingText =
        !isLobby && ms.phase !== 'victory' && p.alive
          ? typingByPlayer?.[p.id]?.trimStart() ?? ''
          : '';
      const isTypingNow = liveTypingText.length > 0;
      const bubbleBaseY = isVictor ? 2.68 : 1.94;

      if (!isLobby && ms.phase !== 'victory' && p.alive && isTypingNow) {
        rig.chatTimer = 0;
        const caretVisible = Math.floor(elapsed * 2.8) % 2 === 0;
        const chatKey = `type|${showInkOverlay ? 'INK' : liveTypingText}|${caretVisible ? 1 : 0}`;
        const wasClosed = rig.lastChatKey === '';
        if (rig.lastChatKey !== chatKey) {
          rig.lastChatKey = chatKey;
          drawChatBubbleCanvas(
            rig.chatCanvas,
            rig.chatCtx,
            liveTypingText,
            1,
            true,
            caretVisible,
            showInkOverlay,
          );
          rig.chatTex.needsUpdate = true;
          if (wasClosed) {
            rig.chatSprite.renderOrder = ++chatOrderSeq;
            rig.root.getWorldPosition(_v1);
            _v1.y += (bubbleBaseY + 0.45) * rig.root.scale.y;
            vfx.triggerSakugaAtWorld(_v1, 'chat');
          }
        }
        const bobScale = 1 + Math.sin(elapsed * 9) * 0.018;
        rig.chatSprite.visible = true;
        rig.chatSprite.position.set(0, bubbleBaseY, 0);
        rig.chatSprite.scale.set(2.38 * spriteComp * bobScale, 1.09 * spriteComp * bobScale, 1);
        rig.chatSpriteMat.opacity = 1;
      } else if (!isLobby && ms.phase !== 'victory' && p.alive && rig.persistedAnswer !== null) {
        const ansKey = `ans|${rig.persistedAnswerFloor}|${rig.persistedAnswer.text}|${rig.persistedAnswer.rarity}`;
        if (rig.lastChatKey !== ansKey) {
          rig.lastChatKey = ansKey;
          drawChatBubbleCanvas(
            rig.chatCanvas,
            rig.chatCtx,
            rig.persistedAnswer.text,
            rig.persistedAnswer.rarity,
            false,
            false,
          );
          rig.chatTex.needsUpdate = true;
        }
        if (rig.chatTimer > 0) {
          rig.chatTimer = Math.max(0, rig.chatTimer - dt);
        }
        const popAge = rig.chatDuration - rig.chatTimer;
        const popT = rig.chatTimer > 0 ? Math.min(1, popAge / 0.24) : 1;
        const popScale =
          popT < 1
            ? Math.sin(popT * Math.PI * 0.78) * 1.15 + (1 - Math.sin(popT * Math.PI * 0.78)) * 0.25
            : 1 + Math.sin(elapsed * 3.2) * 0.014;
        rig.chatSprite.visible = true;
        rig.chatSprite.position.set(0, bubbleBaseY, 0);
        rig.chatSprite.scale.set(2.38 * spriteComp * popScale, 1.09 * spriteComp * popScale, 1);
        rig.chatSpriteMat.opacity = 1;
      } else {
        rig.lastChatKey = '';
        rig.chatTimer = 0;
        rig.chatSprite.visible = false;
      }

      for (let hi = 0; hi < rig.hoverOutlines.length; hi++) {
        rig.hoverOutlines[hi].visible = isEligibleTarget;
      }

      if (!p.alive) {
        rig.fishingPole.visible = false;
        rig.fishingLine.visible = false;
        rig.fallTimer += dt;
        rig.root.position.y -= dt * (4.5 + rig.fallTimer * 8);
        rig.ragPivot.rotation.x += dt * 5.2;
        rig.ragPivot.rotation.z += dt * 3.4;
        stepLimbSpring(rig.head, rig.limbs.head, 0, 1.44, 0, 0, 0, 0, true, 16, 2.2, dt);
        stepLimbSpring(rig.handL, rig.limbs.handL, -0.56, 0.92, 0.06, 0, 0, 0, true, 14, 2.0, dt);
        stepLimbSpring(rig.handR, rig.limbs.handR, 0.56, 0.92, 0.06, 0, 0, 0, true, 14, 2.0, dt);
        stepLimbSpring(rig.footL, rig.limbs.footL, -0.27, 0.11, 0.02, 0, 0, 0, true, 14, 2.0, dt);
        stepLimbSpring(rig.footR, rig.limbs.footR, 0.27, 0.11, 0.02, 0, 0, 0, true, 14, 2.0, dt);
        rig.root.visible = rig.root.position.y > cutStep * STEP_RISE - 10;
        if (rig.root.visible) rig.cosmetics.update(dt, elapsed);
        continue;
      }

      rig.root.visible = true;
      rig.fallTimer = 0;

      let targetAngle = 0;
      let targetRadius = 0;
      let targetY = 0;
      if (isHome) {
        const off = computeHomeSummitOffset(towerGroup.rotation.y);
        targetAngle = off.angle;
        targetRadius = off.radius;
        targetY = off.y;
        if (switchedBetweenHomeAndLobby) {
          rig.currentAngle = off.angle;
          rig.currentRadius = off.radius;
          rig.currentY = off.y;
        }
        rig.jumpAnim.active = false;
        rig.wasLobby = true;
      } else if (isLobby) {
        const off = computeGroundOffset(idx, displayPlayers.length, towerGroup.rotation.y);
        targetAngle = off.angle;
        targetRadius = off.radius;
        targetY = off.y;
        if (switchedBetweenHomeAndLobby) {
          rig.currentAngle = off.angle;
          rig.currentRadius = off.radius;
          rig.currentY = off.y;
        }
        rig.jumpAnim.active = false;
        rig.wasLobby = true;
      } else {
        const stepIdx = cutStep + p.health;
        const groupIds = playersOnStep.get(stepIdx);
        const laneIdx = groupIds ? Math.max(0, groupIds.indexOf(p.id)) : 0;
        const off = computeStepOffset(stepIdx, laneIdx, groupIds ? groupIds.length : 1);
        targetAngle = off.angle;
        targetRadius = off.radius;
        targetY = off.y;

        if (rig.wasLobby) {
          rig.wasLobby = false;
          rig.prevHealth = p.health;
          rig.hpAnimPrevHealth = p.health;
          rig.lastHealth = p.health;
          rig.lastCutStep = cutStep;

          const dx = Math.cos(targetAngle) * targetRadius - Math.cos(rig.currentAngle) * rig.currentRadius;
          const dz = Math.sin(targetAngle) * targetRadius - Math.sin(rig.currentAngle) * rig.currentRadius;
          const heading =
            Math.hypot(dx, dz) > 0.15
              ? THREE.MathUtils.clamp(wrapAngle(Math.atan2(dx, dz) - (Math.PI / 2 - targetAngle)), -1.8, 1.8)
              : 0;

          rig.jumpAnim.active = true;
          rig.jumpAnim.t = 0;
          rig.jumpAnim.duration = 0.78;
          rig.jumpAnim.height = 1.55;
          rig.jumpAnim.startAngle = rig.currentAngle;
          rig.jumpAnim.startRadius = rig.currentRadius;
          rig.jumpAnim.startY = rig.currentY;
          rig.jumpAnim.headingOffset = heading;

          rig.root.getWorldPosition(_v1);
          vfx.triggerSakugaAtWorld(_v1, 'skip');
        } else if (p.health !== rig.lastHealth || cutStep !== rig.lastCutStep) {
          rig.lastHealth = p.health;
          rig.lastCutStep = cutStep;

          const inBeatdown =
            grabBeatState.active && (p.id === grabBeatState.actorId || p.id === grabBeatState.targetId);
          if (!inBeatdown) {
            const dx = Math.cos(targetAngle) * targetRadius - Math.cos(rig.currentAngle) * rig.currentRadius;
            const dz = Math.sin(targetAngle) * targetRadius - Math.sin(rig.currentAngle) * rig.currentRadius;
            const heading =
              Math.hypot(dx, dz) > 0.15
                ? THREE.MathUtils.clamp(wrapAngle(Math.atan2(dx, dz) - (Math.PI / 2 - targetAngle)), -1.8, 1.8)
                : 0;

            rig.jumpAnim.active = true;
            rig.jumpAnim.t = 0;
            rig.jumpAnim.duration = 0.56;
            rig.jumpAnim.height = 0.92;
            rig.jumpAnim.startAngle = rig.currentAngle;
            rig.jumpAnim.startRadius = rig.currentRadius;
            rig.jumpAnim.startY = rig.currentY;
            rig.jumpAnim.headingOffset = heading;
          }
        }
      }

      const isDragged = dragState.active && dragState.targetId === p.id;
      const isGrabActor = grabBeatState.active && p.id === grabBeatState.actorId;
      const isGrabTarget = grabBeatState.active && p.id === grabBeatState.targetId;
      if (rig.ragdollTimer > 0 && !isDragged && !(isGrabTarget && grabBeatState.phase === 'reel')) {
        rig.ragdollTimer = Math.max(0, rig.ragdollTimer - dt);
      }

      // Advance procedural character action timers
      if (rig.throwAnim.active) {
        rig.throwAnim.t += dt;
        if (rig.throwAnim.t >= rig.throwAnim.duration) rig.throwAnim.active = false;
      }
      if (rig.catchAnim.active) {
        rig.catchAnim.t += dt;
        if (rig.catchAnim.t >= rig.catchAnim.duration) rig.catchAnim.active = false;
      }
      if (rig.cheerAnim.active) {
        rig.cheerAnim.t += dt;
        if (rig.cheerAnim.t >= rig.cheerAnim.duration) rig.cheerAnim.active = false;
      }
      if (rig.potBashAnim.active) {
        rig.potBashAnim.t += dt;
        if (rig.potBashAnim.t >= rig.potBashAnim.duration) rig.potBashAnim.active = false;
      }

      let hopArc = 0;
      let jumpCrouch = 0;
      let jumpAir = 0;
      let jumpLand = 0;
      let jumpAirU = 0;
      let desiredFacingOffset = 0;
      let desiredBodyPitch = 0;

      if (isDragged) {
        rig.jumpAnim.active = false;
        rig.throwAnim.active = false;
        rig.catchAnim.active = false;
        rig.root.position.copy(dragState.localPos);
        rig.root.rotation.y = Math.PI / 2 - rig.currentAngle;
        rig.ragPivot.rotation.x = THREE.MathUtils.damp(rig.ragPivot.rotation.x, rig.bodyTilt.x, 12, dt);
        rig.ragPivot.rotation.z = THREE.MathUtils.damp(rig.ragPivot.rotation.z, rig.bodyTilt.z, 12, dt);
        rig.ragPivot.rotation.y = THREE.MathUtils.damp(rig.ragPivot.rotation.y, rig.bodyTilt.y, 10, dt);
      } else if (isGrabActor) {
        applyGrabActorBodyPose3d(rig, elapsed, dt);
      } else if (rig.tossActive) {
        rig.jumpAnim.active = false;
        if (!(isGrabTarget && grabBeatState.phase === 'reel')) {
          rig.vel.y -= 21 * dt;
          rig.root.position.addScaledVector(rig.vel, dt);
          resolveTossBounces(
            dragState,
            p.id,
            rig,
            cutStep,
            physicsCallbacks,
            isGrabTarget ? 15.0 : 3.2,
          );
        }

        rig.currentAngle = Math.atan2(rig.root.position.z, rig.root.position.x);
        rig.currentRadius = Math.hypot(rig.root.position.x, rig.root.position.z);
        rig.currentY = rig.root.position.y;

        rig.ragPivot.rotation.x += rig.angVel.x * dt;
        rig.ragPivot.rotation.y += rig.angVel.y * dt;
        rig.ragPivot.rotation.z += rig.angVel.z * dt;
        rig.angVel.multiplyScalar(Math.exp(-2.2 * dt));

        if (!isGrabTarget && (rig.ragdollTimer <= 0.12 || (rig.vel.lengthSq() < 0.7 && rig.ragdollTimer < 0.55))) {
          rig.tossActive = false;
          rig.hopDuration = 0.38;
          rig.hopHeight = 0.35;
          rig.hopTimer = 0.38;
        }
      } else {

        if (rig.jumpAnim.active) {
          rig.jumpAnim.t += dt;
          const u = Math.min(1, rig.jumpAnim.t / rig.jumpAnim.duration);
          if (u < 0.18) {
            jumpCrouch = Math.sin((u / 0.18) * Math.PI * 0.5);
            rig.currentAngle = rig.jumpAnim.startAngle;
            rig.currentRadius = rig.jumpAnim.startRadius;
            rig.currentY = rig.jumpAnim.startY;
            desiredFacingOffset = rig.jumpAnim.headingOffset * jumpCrouch * 0.75;
            desiredBodyPitch = jumpCrouch * 0.24;
          } else if (u < 0.84) {
            jumpAirU = (u - 0.18) / 0.66;
            const smoothU = jumpAirU * jumpAirU * (3 - 2 * jumpAirU);
            const dAng = wrapAngle(targetAngle - rig.jumpAnim.startAngle);
            rig.currentAngle = rig.jumpAnim.startAngle + dAng * smoothU;
            rig.currentRadius = THREE.MathUtils.lerp(rig.jumpAnim.startRadius, targetRadius, smoothU);
            rig.currentY = THREE.MathUtils.lerp(rig.jumpAnim.startY, targetY, smoothU);
            jumpAir = Math.sin(jumpAirU * Math.PI);
            hopArc = jumpAir * rig.jumpAnim.height;
            desiredFacingOffset = rig.jumpAnim.headingOffset * (1 - jumpAirU * 0.65);
            desiredBodyPitch = Math.cos(jumpAirU * Math.PI) * 0.2;
          } else {
            const landU = (u - 0.84) / 0.16;
            jumpLand = Math.sin(landU * Math.PI);
            rig.currentAngle = THREE.MathUtils.damp(rig.currentAngle, targetAngle, 16, dt);
            rig.currentRadius = THREE.MathUtils.damp(rig.currentRadius, targetRadius, 16, dt);
            rig.currentY = THREE.MathUtils.damp(rig.currentY, targetY, 16, dt);
            desiredFacingOffset = rig.jumpAnim.headingOffset * 0.35 * (1 - landU);
            desiredBodyPitch = jumpLand * 0.15;
          }
          if (u >= 1) rig.jumpAnim.active = false;
        } else {
          const dampRate = rig.ragdollTimer > 0 ? 5.2 : 8.5;
          rig.currentAngle = THREE.MathUtils.damp(rig.currentAngle, targetAngle, dampRate, dt);
          rig.currentRadius = THREE.MathUtils.damp(rig.currentRadius, targetRadius, dampRate, dt);
          rig.currentY = THREE.MathUtils.damp(rig.currentY, targetY, dampRate, dt);

          if (rig.hopTimer > 0) rig.hopTimer = Math.max(0, rig.hopTimer - dt);
          hopArc = rig.hopDuration > 0 ? Math.sin((rig.hopTimer / rig.hopDuration) * Math.PI) * rig.hopHeight : 0;
        }

        if (rig.potBashAnim.active) {
          const bu = rig.potBashAnim.t / rig.potBashAnim.duration;
          const weight = bu < 0.78 ? 1 : 1 - (bu - 0.78) / 0.22;
          desiredFacingOffset = rig.potBashAnim.yawOffset * weight;
          if (bu < 0.36) {
            desiredBodyPitch -= Math.sin((bu / 0.36) * Math.PI * 0.5) * 0.34;
          } else if (bu < 0.68) {
            desiredBodyPitch += Math.sin(((bu - 0.36) / 0.32) * Math.PI) * 0.44;
          }
        } else if (rig.throwAnim.active) {
          const tu = rig.throwAnim.t / rig.throwAnim.duration;
          const weight = tu < 0.72 ? 1 : 1 - (tu - 0.72) / 0.28;
          desiredFacingOffset = rig.throwAnim.yawOffset * weight;
          if (tu < 0.3) {
            desiredBodyPitch -= Math.sin((tu / 0.3) * Math.PI * 0.5) * 0.24;
          } else if (tu < 0.68) {
            desiredBodyPitch += Math.sin(((tu - 0.3) / 0.38) * Math.PI) * 0.32;
          }
        } else if (rig.catchAnim.active) {
          const cu = rig.catchAnim.t / rig.catchAnim.duration;
          const weight = cu < 0.78 ? 1 : 1 - (cu - 0.78) / 0.22;
          desiredFacingOffset = rig.catchAnim.yawOffset * weight;
          if (cu > 0.72) {
            desiredBodyPitch += Math.sin(((cu - 0.72) / 0.28) * Math.PI) * 0.16;
          }
        }

        rig.facingOffset = THREE.MathUtils.damp(rig.facingOffset, desiredFacingOffset, 15, dt);

        const targetFlip = isHome && homePreviewSide === 'back' ? Math.PI : 0;
        rig.homeFlipAngle = THREE.MathUtils.damp(rig.homeFlipAngle, targetFlip, 10, dt);

        rig.root.position.set(
          Math.cos(rig.currentAngle) * rig.currentRadius,
          rig.currentY + hopArc,
          Math.sin(rig.currentAngle) * rig.currentRadius,
        );
        rig.root.rotation.y = Math.PI / 2 - rig.currentAngle + rig.homeFlipAngle + rig.facingOffset;

        if (rig.ragdollTimer > 0) {
          rig.ragPivot.rotation.x += rig.angVel.x * dt;
          rig.ragPivot.rotation.y += rig.angVel.y * dt;
          rig.ragPivot.rotation.z += rig.angVel.z * dt;
          rig.angVel.multiplyScalar(Math.exp(-5.5 * dt));
          rig.ragPivot.rotation.x = THREE.MathUtils.damp(rig.ragPivot.rotation.x, 0, 7.5, dt);
          rig.ragPivot.rotation.y = THREE.MathUtils.damp(rig.ragPivot.rotation.y, 0, 7.5, dt);
          rig.ragPivot.rotation.z = THREE.MathUtils.damp(rig.ragPivot.rotation.z, 0, 7.5, dt);
        } else {
          rig.ragPivot.rotation.x = THREE.MathUtils.damp(rig.ragPivot.rotation.x, desiredBodyPitch, 14, dt);
          rig.ragPivot.rotation.y = THREE.MathUtils.damp(rig.ragPivot.rotation.y, 0, 14, dt);
          rig.ragPivot.rotation.z = THREE.MathUtils.damp(rig.ragPivot.rotation.z, 0, 14, dt);
          rig.bodyTilt.set(0, 0, 0);
        }
      }

      // Keep conical floor ring centered around the player's feet, facing the camera horizontally
      const camDx = camLocalX - rig.root.position.x;
      const camDz = camLocalZ - rig.root.position.z;
      const camYawTower = Math.atan2(camDx, camDz);
      const plateYaw = camYawTower - rig.root.rotation.y;
      rig.namePlate.rotation.set(0, plateYaw, 0);
      rig.namePlate.position.set(0, rig.tossActive ? 0.01 : 0.01 - hopArc, 0);

      const ph = elapsed * 2.6 + idx * 1.1;
      const bob = Math.sin(ph);
      const isRagActive = isDragged || rig.tossActive || rig.ragdollTimer > 0.02;
      const stiffness = isDragged ? 22 : rig.tossActive ? 14 : 30;
      const damping = isDragged ? 3.2 : rig.tossActive ? 2.1 : 4.4;

      let torsoY = 0.34 + bob * 0.032;
      let headY = 1.44 + Math.sin(ph - 0.35) * 0.025;
      let headRy = Math.sin(elapsed * 1.1 + idx) * 0.12;
      let headRz = 0;
      let hLx = -0.56, hLy = 0.78 + Math.sin(ph + 0.7) * 0.045, hLz = 0.06 + Math.cos(elapsed * 1.7 + idx) * 0.025;
      let hRx = 0.56, hRy = 0.78 + Math.sin(ph + 1.3) * 0.045, hRz = 0.06 + Math.cos(elapsed * 1.7 + idx + 1) * 0.025;
      let fLy = 0.11, fLz = 0.02, fLxRot = 0;
      let fRy = 0.11, fRz = 0.02, fRxRot = 0;

      if (rig.burnTimer > 0) {
        rig.burnTimer = Math.max(0, rig.burnTimer - dt);
        const shake = Math.sin(elapsed * 42) * 0.16;
        torsoY = 0.34 + Math.abs(bob) * 0.08;
        headY = 1.44 + Math.abs(bob) * 0.1;
        headRz = shake;
        hLx = -0.56 + shake;
        hLy = 0.92 + Math.abs(Math.sin(elapsed * 30)) * 0.14;
        hLz = 0.24;
        hRx = 0.56 - shake;
        hRy = 0.92 + Math.abs(Math.cos(elapsed * 30)) * 0.14;
        hRz = 0.24;
        rig.handLMat.color.setHex(0xff3848);
        rig.handRMat.color.setHex(0xff3848);
        rig.handLMat.emissive.setHex(0xff1a30);
        rig.handRMat.emissive.setHex(0xff1a30);
        rig.handLMat.emissiveIntensity = 1.1;
        rig.handRMat.emissiveIntensity = 1.1;
      } else if (ms.phase === 'victory' && p.id === ms.winnerId) {
        const w = elapsed * 7.2;
        const jumpHop = Math.abs(Math.sin(elapsed * 4.2)) * 0.24;
        torsoY = 0.34 + jumpHop;
        headY = 1.44 + jumpHop * 1.08;
        headRz = Math.sin(elapsed * 4.2) * 0.1;
        hRx = 0.56 + Math.cos(w) * 0.14;
        hRy = 1.28 + Math.sin(w) * 0.14 + jumpHop;
        hRz = 0.14;
        hLx = -0.56 - Math.cos(w) * 0.14;
        hLy = 1.28 + Math.sin(w + 0.8) * 0.14 + jumpHop;
        hLz = 0.14;
        rig.handLMat.color.setHex(0xffffff);
        rig.handRMat.color.setHex(0xffffff);
        rig.handLMat.emissive.setHex(0x000000);
        rig.handRMat.emissive.setHex(0x000000);
        rig.handLMat.emissiveIntensity = 0;
        rig.handRMat.emissiveIntensity = 0;
      } else if (rig.throwAnim.active) {
        const tu = rig.throwAnim.t / rig.throwAnim.duration;
        if (tu < 0.32) {
          const wind = Math.sin((tu / 0.32) * Math.PI * 0.5);
          torsoY = 0.34 - wind * 0.05;
          headY = 1.44 - wind * 0.05;
          hLx = -0.34;
          hRx = 0.34;
          hLy = 0.72 - wind * 0.12;
          hRy = 0.72 - wind * 0.12;
          hLz = 0.36 - wind * 0.18;
          hRz = 0.36 - wind * 0.18;
        } else if (tu < 0.72) {
          const thrust = Math.sin(((tu - 0.32) / 0.4) * Math.PI);
          torsoY = 0.34 + thrust * 0.07;
          headY = 1.44 + thrust * 0.09;
          hLx = -0.38;
          hRx = 0.38;
          hLy = 0.82 + thrust * 0.52;
          hRy = 0.82 + thrust * 0.52;
          hLz = 0.34 + thrust * 0.24;
          hRz = 0.34 + thrust * 0.24;
        }
        rig.handLMat.color.setHex(0xffffff);
        rig.handRMat.color.setHex(0xffffff);
        rig.handLMat.emissive.setHex(0x000000);
        rig.handRMat.emissive.setHex(0x000000);
        rig.handLMat.emissiveIntensity = 0;
        rig.handRMat.emissiveIntensity = 0;
      } else if (rig.catchAnim.active) {
        const cu = rig.catchAnim.t / rig.catchAnim.duration;
        if (cu < 0.76) {
          const reach = Math.sin(Math.min(1, cu / 0.28) * Math.PI * 0.5);
          hLx = -0.46;
          hRx = 0.46;
          hLy = 0.78 + reach * 0.28;
          hRy = 0.78 + reach * 0.28;
          hLz = 0.16 + reach * 0.28;
          hRz = 0.16 + reach * 0.28;
        } else {
          const cushion = Math.sin(((cu - 0.76) / 0.24) * Math.PI);
          torsoY = 0.34 - cushion * 0.09;
          headY = 1.44 - cushion * 0.11;
          hLx = -0.34;
          hRx = 0.34;
          hLy = 0.82 - cushion * 0.12;
          hRy = 0.82 - cushion * 0.12;
          hLz = 0.42;
          hRz = 0.42;
        }
        rig.handLMat.color.setHex(0xffffff);
        rig.handRMat.color.setHex(0xffffff);
        rig.handLMat.emissive.setHex(0x000000);
        rig.handRMat.emissive.setHex(0x000000);
        rig.handLMat.emissiveIntensity = 0;
        rig.handRMat.emissiveIntensity = 0;
      } else if (p.id === activeHolderId && (ms.phase === 'turn' || ms.phase === 'burn') && !isDragged && !rig.tossActive) {
        const jitter = turnUrgency > 0.65 ? Math.sin(elapsed * 36) * 0.028 * turnUrgency : 0;
        const typeTap = isTypingNow ? Math.abs(Math.sin(elapsed * 16)) * 0.05 : 0;
        hLx = -0.34 + jitter;
        hLy = 0.8 + bob * 0.03 + typeTap;
        hLz = 0.42;
        hRx = 0.34 - jitter;
        hRy = 0.8 + bob * 0.03 + (isTypingNow ? Math.abs(Math.cos(elapsed * 16)) * 0.05 : 0);
        hRz = 0.42;

        if (turnUrgency > 0.65) {
          fLy = 0.11 + Math.max(0, Math.sin(elapsed * 22)) * 0.05 * turnUrgency;
          fRy = 0.11 + Math.max(0, -Math.sin(elapsed * 22)) * 0.05 * turnUrgency;
        }

        rig.handLMat.color.setRGB(1, 1 - urgentGlow * 0.76, 1 - urgentGlow * 0.72);
        rig.handRMat.color.setRGB(1, 1 - urgentGlow * 0.76, 1 - urgentGlow * 0.72);
        rig.handLMat.emissive.setHex(0xff1a30);
        rig.handRMat.emissive.setHex(0xff1a30);
        rig.handLMat.emissiveIntensity = urgentGlow * 1.15;
        rig.handRMat.emissiveIntensity = urgentGlow * 1.15;
      } else {
        if (isTypingNow) {
          hLy += Math.abs(Math.sin(elapsed * 16)) * 0.07;
          hRy += Math.abs(Math.cos(elapsed * 16)) * 0.07;
          hLz += 0.12;
          hRz += 0.12;
          headRy = Math.sin(elapsed * 4) * 0.06;
        }
        rig.handLMat.color.setHex(0xffffff);
        rig.handRMat.color.setHex(0xffffff);
        rig.handLMat.emissive.setHex(0x000000);
        rig.handRMat.emissive.setHex(0x000000);
        rig.handLMat.emissiveIntensity = 0;
        rig.handRMat.emissiveIntensity = 0;
      }

      // Overlay stair-jump crouch / airborne tuck / landing squash cleanly onto torso, head, arms, & feet
      if (rig.jumpAnim.active && !isDragged && !rig.tossActive) {
        if (jumpCrouch > 0) {
          torsoY -= jumpCrouch * 0.12;
          headY -= jumpCrouch * 0.14;
          hLy -= jumpCrouch * 0.14;
          hRy -= jumpCrouch * 0.14;
          hLz -= jumpCrouch * 0.22;
          hRz -= jumpCrouch * 0.22;
        } else if (jumpAir > 0) {
          torsoY += jumpAir * 0.06;
          headY += jumpAir * 0.08;
          if (!rig.throwAnim.active && !rig.catchAnim.active) {
            hLy += jumpAir * 0.34;
            hRy += jumpAir * 0.34;
            hLz += jumpAir * 0.18;
            hRz += jumpAir * 0.18;
          }
          const strideL = Math.sin(Math.min(1, jumpAirU * 1.25) * Math.PI);
          const strideR = Math.sin(Math.max(0, jumpAirU * 1.25 - 0.25) * Math.PI);
          fLy += strideL * 0.28;
          fLz += jumpAir * 0.13;
          fLxRot = -strideL * 0.45;
          fRy += strideR * 0.26;
          fRz -= jumpAir * 0.09;
          fRxRot = strideR * 0.35;
        } else if (jumpLand > 0) {
          torsoY -= jumpLand * 0.1;
          headY -= jumpLand * 0.12;
          hLx -= jumpLand * 0.12;
          hRx += jumpLand * 0.12;
          hLy -= jumpLand * 0.09;
          hRy -= jumpLand * 0.09;
        }
      }

      if (rig.potBashAnim.active && !isDragged && !rig.tossActive) {
        const bu = rig.potBashAnim.t / rig.potBashAnim.duration;
        if (bu < 0.36) {
          const wind = Math.sin((bu / 0.36) * Math.PI * 0.5);
          torsoY = 0.34 - wind * 0.06;
          headY = 1.44 - wind * 0.06;
          hLx = -0.24;
          hRx = 0.24;
          hLy = 0.92 + wind * 0.48;
          hRy = 0.92 + wind * 0.48;
          hLz = 0.16 - wind * 0.28;
          hRz = 0.16 - wind * 0.28;
        } else if (bu < 0.64) {
          const smash = Math.sin(((bu - 0.36) / 0.28) * Math.PI);
          torsoY = 0.34 + smash * 0.08;
          headY = 1.44 + smash * 0.09;
          hLx = -0.22;
          hRx = 0.22;
          hLy = 1.12 - smash * 0.18;
          hRy = 1.12 - smash * 0.18;
          hLz = 0.22 + smash * 0.64;
          hRz = 0.22 + smash * 0.64;
          fRz = 0.22;
          fLz = -0.18;
        } else {
          const toss = Math.sin(((bu - 0.64) / 0.36) * Math.PI);
          torsoY = 0.34 + toss * 0.05;
          headY = 1.44 + toss * 0.06;
          hLx = -0.34;
          hRx = 0.34;
          hLy = 0.9 + toss * 0.44;
          hRy = 0.9 + toss * 0.44;
          hLz = 0.34 + toss * 0.22;
          hRz = 0.34 + toss * 0.22;
        }
      } else if (isGrabActor && !isDragged && !rig.tossActive) {
        const limbPose = {
          torsoY,
          headY,
          hLx,
          hLy,
          hLz,
          hRx,
          hRy,
          hRz,
          fLy,
          fLz,
          fLxRot,
          fRy,
          fRz,
          fRxRot,
        };
        applyGrabActorLimbPose3d(rig, elapsed, limbPose);
        torsoY = limbPose.torsoY;
        headY = limbPose.headY;
        hLx = limbPose.hLx;
        hLy = limbPose.hLy;
        hLz = limbPose.hLz;
        hRx = limbPose.hRx;
        hRy = limbPose.hRy;
        hRz = limbPose.hRz;
        fLy = limbPose.fLy;
        fLz = limbPose.fLz;
        fLxRot = limbPose.fLxRot;
        fRy = limbPose.fRy;
        fRz = limbPose.fRz;
        fRxRot = limbPose.fRxRot;
      }

      if (rig.handBalloon.visible && !isDragged && !rig.tossActive) {
        hRx = 0.42;
        hRy = 1.28;
        hRz = -0.18;
        hLx = -0.42;
        hLy = 0.92;
        hLz = 0.24;
      }

      if (rig.cheerAnim.active && !isDragged && !rig.tossActive) {
        const chu = rig.cheerAnim.t / rig.cheerAnim.duration;
        const bounce = Math.abs(Math.sin(chu * Math.PI * 2)) * 0.16;
        const pump = Math.sin(chu * Math.PI);
        torsoY += bounce;
        headY += bounce * 1.1;
        hLy = Math.max(hLy, 0.85 + pump * 0.48);
        hRy = Math.max(hRy, 0.85 + pump * 0.48);
        hLx -= pump * 0.08;
        hRx += pump * 0.08;
      }

      if (isDragged || rig.tossActive) {
        hLy += 0.22;
        hRy += 0.22;
        hLx -= 0.08;
        hRx += 0.08;
      }

      const limbStiff = isGrabActor ? 46 : stiffness;
      const limbDamp = isGrabActor ? 6.4 : damping;

      rig.torso.position.y = torsoY;
      stepLimbSpring(rig.head, rig.limbs.head, 0, headY, 0, 0, headRy, headRz, isRagActive, limbStiff, limbDamp, dt);
      stepLimbSpring(rig.handL, rig.limbs.handL, hLx, hLy, hLz, 0, 0, 0, isRagActive, limbStiff, limbDamp, dt);
      stepLimbSpring(rig.handR, rig.limbs.handR, hRx, hRy, hRz, 0, 0, 0, isRagActive, limbStiff, limbDamp, dt);
      stepLimbSpring(rig.footL, rig.limbs.footL, -0.27, fLy, fLz, fLxRot, 0, 0, isRagActive, limbStiff, limbDamp, dt);
      stepLimbSpring(rig.footR, rig.limbs.footR, 0.27, fRy, fRz, fRxRot, 0, 0, isRagActive, limbStiff, limbDamp, dt);
      rig.cosmetics.update(dt, elapsed);
    }

    // Process new SceneEffectEvents
    if (ms.lastEffect && ms.lastEffect.id !== lastProcessedEffectId) {
      lastProcessedEffectId = ms.lastEffect.id;
      const eff = ms.lastEffect;

      if ((eff.type === 'passPot' || eff.type === 'skipTurn') && eff.actorId && eff.targetId) {
        const fromRig = playerRigs.get(eff.actorId);
        const toRig = playerRigs.get(eff.targetId);
        const hitRig = eff.potHitTargetId ? playerRigs.get(eff.potHitTargetId) : null;
        if (fromRig && toRig) {
          if (hitRig) {
            startPotPass(1.55, eff.actorId, eff.potHitTargetId!, false);
            const hdx = hitRig.root.position.x - fromRig.root.position.x;
            const hdz = hitRig.root.position.z - fromRig.root.position.z;
            const fromIdleRot = Math.PI / 2 - fromRig.currentAngle;
            fromRig.potBashAnim.active = true;
            fromRig.potBashAnim.t = 0;
            fromRig.potBashAnim.duration = 0.72;
            fromRig.potBashAnim.yawOffset = wrapAngle(Math.atan2(hdx, hdz) - fromIdleRot);

            if (toRig !== fromRig) {
              const tdx = hitRig.root.position.x - toRig.root.position.x;
              const tdz = hitRig.root.position.z - toRig.root.position.z;
              const toIdleRot = Math.PI / 2 - toRig.currentAngle;
              toRig.catchAnim.active = true;
              toRig.catchAnim.t = 0;
              toRig.catchAnim.duration = 1.55;
              toRig.catchAnim.yawOffset = wrapAngle(Math.atan2(tdx, tdz) - toIdleRot);
            }
          } else {
            startPotPass(1.15, eff.actorId);
            if (fromRig !== toRig) {
              const dx = toRig.root.position.x - fromRig.root.position.x;
              const dz = toRig.root.position.z - fromRig.root.position.z;
              const fromIdleRot = Math.PI / 2 - fromRig.currentAngle;
              const toIdleRot = Math.PI / 2 - toRig.currentAngle;

              fromRig.throwAnim.active = true;
              fromRig.throwAnim.t = 0;
              fromRig.throwAnim.duration = 0.68;
              fromRig.throwAnim.yawOffset = wrapAngle(Math.atan2(dx, dz) - fromIdleRot);

              toRig.catchAnim.active = true;
              toRig.catchAnim.t = 0;
              toRig.catchAnim.duration = 1.15;
              toRig.catchAnim.yawOffset = wrapAngle(Math.atan2(-dx, -dz) - toIdleRot);
            }
          }
          if (eff.type === 'skipTurn') {
            fromRig.root.getWorldPosition(_v4);
            _v4.y += 1.0;
            vfx.triggerSakugaAtWorld(_v4, 'skip');
          }
        }
      } else if (eff.type === 'passPot' && eff.potHitTargetId && eff.actorId) {
        // Floor-ending answer while holding pot during Grab: still bash target with pot
        const fromRig = playerRigs.get(eff.actorId);
        const hitRig = playerRigs.get(eff.potHitTargetId);
        if (fromRig && hitRig) {
          startPotPass(1.05, eff.actorId, eff.potHitTargetId, true);
          const hdx = hitRig.root.position.x - fromRig.root.position.x;
          const hdz = hitRig.root.position.z - fromRig.root.position.z;
          const fromIdleRot = Math.PI / 2 - fromRig.currentAngle;
          fromRig.potBashAnim.active = true;
          fromRig.potBashAnim.t = 0;
          fromRig.potBashAnim.duration = 0.68;
          fromRig.potBashAnim.yawOffset = wrapAngle(Math.atan2(hdx, hdz) - fromIdleRot);
        }
      } else if (eff.type === 'floorAdvance' && eff.targetId) {
        const fromRig = eff.actorId ? playerRigs.get(eff.actorId) : null;
        const toRig = playerRigs.get(eff.targetId);
        if (toRig) {
          startPotPass(1.0, eff.actorId ?? null);
          if (fromRig && fromRig !== toRig) {
            const dx = toRig.root.position.x - fromRig.root.position.x;
            const dz = toRig.root.position.z - fromRig.root.position.z;
            const fromIdleRot = Math.PI / 2 - fromRig.currentAngle;
            const toIdleRot = Math.PI / 2 - toRig.currentAngle;

            fromRig.throwAnim.active = true;
            fromRig.throwAnim.t = 0;
            fromRig.throwAnim.duration = 0.62;
            fromRig.throwAnim.yawOffset = wrapAngle(Math.atan2(dx, dz) - fromIdleRot);

            toRig.catchAnim.active = true;
            toRig.catchAnim.t = 0;
            toRig.catchAnim.duration = 1.0;
            toRig.catchAnim.yawOffset = wrapAngle(Math.atan2(-dx, -dz) - toIdleRot);
          }
        } else {
          potBurnTossAnim.active = false;
        }
      } else if (eff.type === 'burn' && eff.targetId) {
        const rig = playerRigs.get(eff.targetId);
        if (rig) {
          potPassAnim.active = false;
          potBurnTossAnim.active = true;
          potBurnTossAnim.t = 0;
          potBurnTossAnim.duration = 1.75;
          potBurnTossAnim.start.copy(potPos);

          rig.burnTimer = 1.4;
          rig.ragdollTimer = Math.max(rig.ragdollTimer, 0.75);
          injectRagdollImpulse(rig, 0, 3.8, 0, 1.1);
          rig.root.getWorldPosition(_v1);
          _v1.y += 0.95;
          vfx.spawn3DBurst(_v1, 'burn');
          vfx.triggerSakugaAtWorld(_v1, 'burn');
        }
      } else if (eff.type === 'ink' && eff.targetId) {
        inkAnimCtrl.triggerThrow(eff.actorId, eff.targetId, eff.styleId);
      } else if ((eff.type === 'grab' || eff.type === 'grabKnock') && eff.targetId) {
        grabAnimCtrl.triggerEventEffect(eff.type, eff.targetId, eff.styleId);
      } else if (eff.type === 'heal' && eff.actorId) {
        const rig = playerRigs.get(eff.actorId);
        if (rig) {
          rig.cheerAnim.active = true;
          rig.cheerAnim.t = 0;
          rig.cheerAnim.duration = 0.75;
          rig.root.getWorldPosition(_v1);
          _v1.y += 1.0;
          vfx.spawn3DBurst(_v1, 'heal');
          vfx.triggerSakugaAtWorld(_v1, 'heal');
        }
        if (eff.potHitTargetId) {
          const hitRig = playerRigs.get(eff.potHitTargetId);
          if (rig && hitRig) {
            startPotPass(1.05, eff.actorId, eff.potHitTargetId, true);
            const hdx = hitRig.root.position.x - rig.root.position.x;
            const hdz = hitRig.root.position.z - rig.root.position.z;
            const fromIdleRot = Math.PI / 2 - rig.currentAngle;
            rig.potBashAnim.active = true;
            rig.potBashAnim.t = 0;
            rig.potBashAnim.duration = 0.68;
            rig.potBashAnim.yawOffset = wrapAngle(Math.atan2(hdx, hdz) - fromIdleRot);
          }
        }
      } else if (eff.type === 'eliminate' && eff.targetId) {
        if (eff.targetId === activeHolderId || ms.phase === 'victory') {
          potPassAnim.active = false;
          potBurnTossAnim.active = true;
          potBurnTossAnim.t = 0;
          potBurnTossAnim.duration = 1.75;
          potBurnTossAnim.start.copy(potPos);
        }
      }
    }

    // Process new Answer Speech Bubble events (persist per floor & update with plaque)
    if (ms.lastAnswerSpeech && ms.lastAnswerSpeech.id !== lastProcessedSpeechId) {
      lastProcessedSpeechId = ms.lastAnswerSpeech.id;
      const speech = ms.lastAnswerSpeech;
      const speakerRig = playerRigs.get(speech.playerId);
      if (speakerRig) {
        speakerRig.persistedAnswer = { text: speech.text, rarity: speech.rarity };
        speakerRig.persistedAnswerFloor = ms.floor;
        speakerRig.lastChatKey = `ans|${ms.floor}|${speech.text}|${speech.rarity}`;
        drawChatBubbleCanvas(
          speakerRig.chatCanvas,
          speakerRig.chatCtx,
          speech.text,
          speech.rarity,
          false,
          false,
        );
        speakerRig.chatTex.needsUpdate = true;
        speakerRig.chatDuration = 0.28;
        speakerRig.chatTimer = 0.28;
        speakerRig.chatSprite.renderOrder = ++chatOrderSeq;
        speakerRig.chatSprite.visible = true;
        speakerRig.chatSpriteMat.opacity = 1;
        speakerRig.root.getWorldPosition(_v1);
        _v1.y += (1.94 + 0.45) * speakerRig.root.scale.y;
        vfx.triggerSakugaAtWorld(_v1, 'chat');
      }
    }

    // Victory 3D Celebration & Stage Camera Framing
    const winnerRig = ms.phase === 'victory' && ms.winnerId ? playerRigs.get(ms.winnerId) : null;
    if (ms.phase === 'victory' && winnerRig) {
      if (!wasVictoryPhase) {
        wasVictoryPhase = true;
        victoryTimer = 0;
        victoryBurstStage = 0;
        potVictoryPop.active = true;
        potVictoryPop.t = 0;
        potVictoryPop.start.copy(potPos);
      }
      victoryTimer += dt;

      victoryCrown.visible = !winnerRig.cosmetics.replacesVictoryCrown;
      if (victoryCrown.visible) {
        victoryCrown.scale.setScalar(winnerRig.root.scale.x);
        const dropFrac = Math.min(1, victoryTimer / 0.85);
        const dropBounce = (1 - dropFrac) * (1 - dropFrac) * 2.4;
        const jumpHop = Math.abs(Math.sin(elapsed * 4.2)) * 0.24;
        const hoverOffset = dropFrac < 1 ? dropBounce : jumpHop * 0.55 + Math.sin(elapsed * 3.2) * 0.09;
        victoryCrown.position.set(
          winnerRig.root.position.x,
          winnerRig.root.position.y + 2.28 * winnerRig.root.scale.y + hoverOffset,
          winnerRig.root.position.z,
        );
        victoryCrown.rotation.y = elapsed * 1.6;
      }

      victoryHalo.visible = true;
      victoryHalo.position.set(winnerRig.root.position.x, winnerRig.root.position.y + 0.04, winnerRig.root.position.z);
      victoryHalo.scale.setScalar((1.0 + Math.sin(elapsed * 5.5) * 0.14) * winnerRig.root.scale.x);

      winnerRig.root.getWorldPosition(_v1);
      _v1.y += 1.15;
      if (victoryBurstStage === 0 && victoryTimer >= 0.05) {
        victoryBurstStage = 1;
        vfx.spawnPaintExplosion(_v1, 28, 1.2);
      } else if (victoryBurstStage === 1 && victoryTimer >= 0.55) {
        victoryBurstStage = 2;
        vfx.spawnPaintExplosion(_v1, 24, 1.15);
      } else if (victoryBurstStage === 2 && victoryTimer >= 1.1) {
        victoryBurstStage = 3;
        vfx.spawnPaintExplosion(_v1, 26, 1.25);
      } else if (victoryBurstStage >= 3 && Math.floor(victoryTimer / 1.4) + 2 > victoryBurstStage) {
        victoryBurstStage++;
        vfx.spawnPaintExplosion(_v1, 14, 0.95);
      }

      if (!hasManualCamera()) {
        winnerRig.root.getWorldPosition(_v2);
        controls.target.x = THREE.MathUtils.damp(controls.target.x, _v2.x + 1.3, 3.2, dt);
        controls.target.y = THREE.MathUtils.damp(controls.target.y, _v2.y + 0.95, 3.2, dt);
        controls.target.z = THREE.MathUtils.damp(controls.target.z, _v2.z, 3.2, dt);
        camera.position.x = THREE.MathUtils.damp(camera.position.x, _v2.x + 3.2, 2.4, dt);
        camera.position.y = THREE.MathUtils.damp(camera.position.y, _v2.y + 3.6, 2.4, dt);
        camera.position.z = THREE.MathUtils.damp(camera.position.z, _v2.z + 9.2, 2.4, dt);
      }
    } else {
      wasVictoryPhase = false;
      victoryTimer = 0;
      victoryBurstStage = 0;
      victoryCrown.visible = false;
      victoryHalo.visible = false;
      potVictoryPop.active = false;
      if (!hasManualCamera()) {
        const resolvedFocusPlayerId =
          !isLobby && normalizedSpectateTargetId && normalizedSpectateTargetId !== 'overview'
            ? normalizedSpectateTargetId === 'auto'
              ? activeHolderId ?? ms.players.find((pl) => pl.alive)?.id ?? null
              : normalizedSpectateTargetId
            : null;
        const focusRig = resolvedFocusPlayerId ? playerRigs.get(resolvedFocusPlayerId) : null;

        if (!isLobby && focusRig && focusRig.root.visible) {
          focusRig.root.getWorldPosition(_v2);
          const wDist = Math.hypot(_v2.x, _v2.z);
          const rx = wDist > 0.05 ? _v2.x / wDist : 0;
          const rz = wDist > 0.05 ? _v2.z / wDist : 1;
          const desiredCamX = _v2.x + rx * 6.8 + rz * 1.1;
          const desiredCamY = Math.max(2.6, _v2.y + 2.85);
          const desiredCamZ = _v2.z + rz * 6.8 - rx * 1.1;

          controls.target.x = THREE.MathUtils.damp(controls.target.x, _v2.x, 4.2, dt);
          controls.target.y = THREE.MathUtils.damp(controls.target.y, Math.max(0.9, _v2.y + 0.95), 4.2, dt);
          controls.target.z = THREE.MathUtils.damp(controls.target.z, _v2.z, 4.2, dt);
          camera.position.x = THREE.MathUtils.damp(camera.position.x, desiredCamX, 3.6, dt);
          camera.position.y = THREE.MathUtils.damp(camera.position.y, desiredCamY, 3.6, dt);
          camera.position.z = THREE.MathUtils.damp(camera.position.z, desiredCamZ, 3.6, dt);
        } else {
          const extraNorm = Math.max(0, Math.min(1, (playerCount - 3) / 5));
          const targetX = isHome ? 2.15 : isLobby ? 1.35 : MATCH_CAMERA_TARGET[0];
          const targetY = isHome ? HOME_SUMMIT_Y + 0.85 : isLobby ? 2.2 - extraNorm * 0.35 : MATCH_CAMERA_TARGET[1];
          const targetZ = isLobby ? 0 : MATCH_CAMERA_TARGET[2];
          controls.target.x = THREE.MathUtils.damp(controls.target.x, targetX, 3.5, dt);
          controls.target.y = THREE.MathUtils.damp(controls.target.y, targetY, 3.5, dt);
          controls.target.z = THREE.MathUtils.damp(controls.target.z, targetZ, 3.5, dt);

          if (isHome) {
            camera.position.x = THREE.MathUtils.damp(camera.position.x, 0.35, 3.4, dt);
            camera.position.y = THREE.MathUtils.damp(camera.position.y, HOME_SUMMIT_Y + 3.25, 3.4, dt);
            camera.position.z = THREE.MathUtils.damp(camera.position.z, 9.8, 3.4, dt);
          } else if (isLobby) {
            const desiredCamY = 5.2 - extraNorm * 0.85;
            const desiredCamZ = 13.5 - extraNorm * 2.3;
            camera.position.x = THREE.MathUtils.damp(camera.position.x, 0, 3.6, dt);
            camera.position.y = THREE.MathUtils.damp(camera.position.y, desiredCamY, 3.6, dt);
            camera.position.z = THREE.MathUtils.damp(camera.position.z, desiredCamZ, 3.6, dt);
          } else {
            const zoomOut = THREE.MathUtils.clamp(1 / camera.aspect, 1, 1.65);
            camera.position.x = THREE.MathUtils.damp(camera.position.x, targetX + (MATCH_CAMERA_POSITION[0] - targetX) * zoomOut, 3.6, dt);
            camera.position.y = THREE.MathUtils.damp(camera.position.y, targetY + (MATCH_CAMERA_POSITION[1] - targetY) * zoomOut, 3.6, dt);
            camera.position.z = THREE.MathUtils.damp(camera.position.z, targetZ + (MATCH_CAMERA_POSITION[2] - targetZ) * zoomOut, 3.6, dt);
          }
        }
      }
    }

    // Hot-Water Pot animation (in towerGroup local space)
    if (isLobby) {
      pot.group.visible = false;
    } else if (ms.phase === 'victory') {
      if (potVictoryPop.active) {
        potVictoryPop.t += dt;
        const u = Math.min(1, potVictoryPop.t / 0.65);
        pot.group.visible = u < 1;
        potPos.copy(potVictoryPop.start);
        potPos.y += u * 3.8;
        pot.group.position.copy(potPos);
        pot.group.rotation.y += dt * 12;
        pot.group.scale.setScalar(Math.max(0.01, 1 - u));
        if (u >= 1) potVictoryPop.active = false;
      } else {
        pot.group.visible = false;
      }
    } else {
      const potScale = 0.74 + 0.26 * playerScale;
      pot.group.visible = true;
      pot.group.scale.setScalar(potScale);
      pot.potMat.color.setRGB(1, 1 - urgentGlow * 0.74, 1 - urgentGlow * 0.72);
      pot.potMat.emissive.setHex(0xff1e35);
      pot.potMat.emissiveIntensity = urgentGlow * 1.3;
      pot.accentMat.emissive.setHex(0xff1e35);
      pot.accentMat.emissiveIntensity = urgentGlow * 0.95;

      const holderRig = activeHolderId ? playerRigs.get(activeHolderId) : null;
      if (potBurnTossAnim.active) {
        potBurnTossAnim.t += dt;
        const u = Math.min(1, potBurnTossAnim.t / potBurnTossAnim.duration);
        const arc = u < 0.5 ? Math.sin(u * Math.PI) : 0.72 + 0.28 * Math.sin(u * Math.PI);
        potPos.copy(potBurnTossAnim.start);
        potPos.y = potBurnTossAnim.start.y + arc * potBurnTossAnim.peakHeight + 0.55;
        pot.group.rotation.y += dt * 10;
        pot.group.rotation.x = Math.sin(u * Math.PI * 2) * 0.75;
        pot.group.rotation.z = Math.cos(u * Math.PI * 2) * 0.45;
        if (u >= 1 && ms.phase !== 'burn') potBurnTossAnim.active = false;
      } else if (potPassAnim.active && holderRig) {
        potPassAnim.t += dt;
        const u = Math.min(1, potPassAnim.t / potPassAnim.duration);
        const fromRig = potPassAnim.fromRigId ? playerRigs.get(potPassAnim.fromRigId) : null;
        const hitRig = potPassAnim.hitTargetRigId ? playerRigs.get(potPassAnim.hitTargetRigId) : null;
        const destRig = potPassAnim.bashReturnToSender && fromRig ? fromRig : holderRig;

        if (hitRig && fromRig) {
          const bashFrac = potPassAnim.bashReturnToSender ? 0.52 : 0.38;
          const fs = fromRig.root.scale.x;
          const ts = hitRig.root.scale.x;

          const triggerBashImpact = () => {
            if (potPassAnim.hitTriggered) return;
            potPassAnim.hitTriggered = true;
            potPassAnim.hitImpactPos.copy(potPos);

            const bdx = hitRig.root.position.x - fromRig.root.position.x;
            const bdz = hitRig.root.position.z - fromRig.root.position.z;
            const bDist = Math.hypot(bdx, bdz);
            let hDirX = bDist > 0.001 ? bdx / bDist : Math.cos(hitRig.currentAngle);
            let hDirZ = bDist > 0.001 ? bdz / bDist : Math.sin(hitRig.currentAngle);
            const tRad = Math.hypot(hitRig.root.position.x, hitRig.root.position.z);
            if (tRad > 0.001) {
              const outX = hitRig.root.position.x / tRad;
              const outZ = hitRig.root.position.z / tRad;
              if (hDirX * outX + hDirZ * outZ < 0.15) {
                hDirX = outX * 0.72 - outZ * 0.69;
                hDirZ = outZ * 0.72 + outX * 0.69;
                const hl = Math.hypot(hDirX, hDirZ) || 1;
                hDirX /= hl;
                hDirZ /= hl;
              }
            }
            const perpX = -hDirZ;
            const perpZ = hDirX;

            hitRig.tossActive = true;
            hitRig.ragdollTimer = Math.max(hitRig.ragdollTimer, 1.45);
            hitRig.vel.set(hDirX * 15.5 + perpX * 3.2, 8.2, hDirZ * 15.5 + perpZ * 3.2);
            hitRig.angVel.set(0, 0, 0);
            injectRagdollImpulse(hitRig, hDirX * 6.2, 4.5, hDirZ * 6.2, 2.2);

            if (potPassAnim.hitTargetRigId) {
              grabAnimCtrl.onPotBashImpact(potPassAnim.hitTargetRigId);
            }

            _v1.copy(hitRig.root.position);
            _v1.y += 0.95 * ts;
            towerGroup.localToWorld(_v1);
            vfx.triggerSakugaAtWorld(_v1, 'heavyHit');
            vfx.spawn3DBurst(_v1, 'burn');
            vfx.spawnPaintExplosion(_v1, 12, 1.0);
            const hitStep = cutStep + Math.max(1, Math.round(hitRig.root.position.y / STEP_RISE));
            if (stepMeshes.has(hitStep)) {
              vfx.spawnPaintDecalOnStep(hitStep, hitRig.root.position.x, hitRig.root.position.z, 1.15);
            }
            if (physicsCallbacks.onHitShake) {
              physicsCallbacks.onHitShake(1.05, 0.11);
            } else {
              physicsCallbacks.onImpact(hitRig.root.position, 1.05);
            }
          };

          if (u < bashFrac) {
            const bu = u / bashFrac;
            if (bu < 0.52) {
              const w = bu / 0.52;
              _v2.set(0.16 * fs, (1.12 + w * 0.42) * fs, (0.18 - w * 0.24) * fs)
                .applyEuler(fromRig.root.rotation)
                .add(fromRig.root.position);
              potPos.lerp(_v2, Math.min(1, dt * 26));
              pot.group.rotation.y = fromRig.root.rotation.y;
              pot.group.rotation.x = -0.35 * w;
              pot.group.rotation.z = 0.22 * w;
            } else {
              const su = (bu - 0.52) / 0.48;
              const ease = su * su;
              _v1.set(0.14 * fs, 1.42 * fs, 0.28 * fs)
                .applyEuler(fromRig.root.rotation)
                .add(fromRig.root.position);
              _v2.set(hitRig.root.position.x, hitRig.root.position.y + 0.96 * ts, hitRig.root.position.z);
              potPos.lerpVectors(_v1, _v2, ease);
              pot.group.scale.setScalar(potScale * (1 + Math.sin(su * Math.PI) * 0.28));
              pot.group.rotation.y = fromRig.root.rotation.y + su * Math.PI * 1.4;
              pot.group.rotation.x = 0.65 * Math.sin(su * Math.PI);
              pot.group.rotation.z = 0.22 * (1 - su);
              if (bu >= 0.9) {
                triggerBashImpact();
              }
            }
          } else {
            if (!potPassAnim.hitTriggered) {
              potPos.set(hitRig.root.position.x, hitRig.root.position.y + 0.96 * ts, hitRig.root.position.z);
              triggerBashImpact();
            }
            const flightU = (u - bashFrac) / (1 - bashFrac);
            const s = flightU * flightU * (3 - 2 * flightU);
            const ds = destRig.root.scale.x;
            _v2.set(0, 0.78 * ds, 0.56 * ds).applyEuler(destRig.root.rotation).add(destRig.root.position);
            const startAng = Math.atan2(potPassAnim.hitImpactPos.z, potPassAnim.hitImpactPos.x);
            const startRad = Math.max(STEP_INNER_R + 0.4, Math.hypot(potPassAnim.hitImpactPos.x, potPassAnim.hitImpactPos.z));
            const toAng = Math.atan2(_v2.z, _v2.x);
            const toRad = Math.hypot(_v2.x, _v2.z);
            const dAng = Math.atan2(Math.sin(toAng - startAng), Math.cos(toAng - startAng));
            const curAng = startAng + dAng * s;
            const curRad = THREE.MathUtils.lerp(startRad, toRad, s) + Math.sin(flightU * Math.PI) * 1.35;
            const curY = THREE.MathUtils.lerp(potPassAnim.hitImpactPos.y, _v2.y, s) + Math.sin(flightU * Math.PI) * 2.15;

            potPos.set(Math.cos(curAng) * curRad, curY, Math.sin(curAng) * curRad);
            pot.group.rotation.x = Math.sin(flightU * Math.PI * 2) * 0.45 * (1 - flightU);
            pot.group.rotation.z = THREE.MathUtils.damp(pot.group.rotation.z, 0, 12, dt);
            if (flightU > 0.65) {
              const rotDiff = Math.atan2(
                Math.sin(destRig.root.rotation.y - pot.group.rotation.y),
                Math.cos(destRig.root.rotation.y - pot.group.rotation.y),
              );
              pot.group.rotation.y += rotDiff * Math.min(1, dt * 12);
            } else {
              pot.group.rotation.y += dt * 12;
            }
          }
        } else {
          const releaseU = 0.16;

          if (u < releaseU && fromRig && fromRig !== holderRig) {
            const w = u / releaseU;
            const fs = fromRig.root.scale.x;
            _v2.set(0, (0.78 + w * 0.44) * fs, (0.42 + w * 0.14) * fs).applyEuler(fromRig.root.rotation).add(fromRig.root.position);
            potPos.lerp(_v2, Math.min(1, dt * 22));
            pot.group.rotation.y = fromRig.root.rotation.y;
            pot.group.rotation.x = THREE.MathUtils.lerp(0, -0.25, w);
          } else {
            const flightU = (u - (fromRig && fromRig !== holderRig ? releaseU : 0)) / (1 - (fromRig && fromRig !== holderRig ? releaseU : 0));
            const s = flightU * flightU * (3 - 2 * flightU);
            const hs = holderRig.root.scale.x;
            _v2.set(0, 0.78 * hs, 0.56 * hs).applyEuler(holderRig.root.rotation).add(holderRig.root.position);
            const toAngle = Math.atan2(_v2.z, _v2.x);
            const toRadius = Math.hypot(_v2.x, _v2.z);
            const toY = _v2.y;
            const dAngle = Math.atan2(
              Math.sin(toAngle - potPassAnim.fromAngle),
              Math.cos(toAngle - potPassAnim.fromAngle),
            );
            const curAngle = potPassAnim.fromAngle + dAngle * s;
            const curRadius =
              THREE.MathUtils.lerp(potPassAnim.fromRadius, toRadius, s) + Math.sin(flightU * Math.PI) * 1.15;
            const curY = THREE.MathUtils.lerp(potPassAnim.fromY, toY, s) + Math.sin(flightU * Math.PI) * 1.75;

            potPos.set(Math.cos(curAngle) * curRadius, curY, Math.sin(curAngle) * curRadius);
            pot.group.rotation.x = THREE.MathUtils.damp(pot.group.rotation.x, 0, 12, dt);
            pot.group.rotation.z = THREE.MathUtils.damp(pot.group.rotation.z, 0, 12, dt);
            if (flightU > 0.65) {
              const rotDiff = Math.atan2(
                Math.sin(holderRig.root.rotation.y - pot.group.rotation.y),
                Math.cos(holderRig.root.rotation.y - pot.group.rotation.y),
              );
              pot.group.rotation.y += rotDiff * Math.min(1, dt * 12);
            } else {
              pot.group.rotation.y += dt * 8;
            }
          }
        }
        if (u >= 1) potPassAnim.active = false;
      } else if (holderRig && ms.phase !== 'burn') {
        const hs = holderRig.root.scale.x;
        const holdingDuringGrab =
          grabBeatState.active && activeHolderId === grabBeatState.actorId && !holderRig.potBashAnim.active;
        if (holdingDuringGrab) {
          _v2.set(-0.48 * hs, 1.24 * hs, 0.14 * hs).applyEuler(holderRig.root.rotation).add(holderRig.root.position);
        } else {
          _v2.set(0, 0.78 * hs, 0.56 * hs).applyEuler(holderRig.root.rotation).add(holderRig.root.position);
        }
        potPos.lerp(_v2, Math.min(1, dt * 14));
        pot.group.rotation.x = THREE.MathUtils.damp(pot.group.rotation.x, 0, 12, dt);
        pot.group.rotation.y = holderRig.root.rotation.y + Math.sin(elapsed * 3) * 0.08;
        pot.group.rotation.z =
          turnUrgency > 0.65 ? Math.sin(elapsed * 24) * 0.12 * turnUrgency : 0;
      }

      pot.group.position.copy(potPos);

      const steamRate = 0.9 + turnUrgency * 1.4;
      for (let i = 0; i < pot.steamPuffs.length; i++) {
        const sp = pot.steamPuffs[i];
        const cycle = (elapsed * steamRate + (sp.userData.phase as number)) % 1;
        sp.position.set(
          Math.sin(elapsed * 3 + i) * 0.06,
          0.52 + cycle * (0.55 + turnUrgency * 0.3),
          Math.cos(elapsed * 2.5 + i) * 0.05,
        );
        const sc = Math.sin(cycle * Math.PI) * (0.95 + turnUrgency * 0.4);
        sp.scale.setScalar(Math.max(0.01, sc));
      }
    }

    // Update flying 3D Ink Projectiles
    inkAnimCtrl.update(dt, ms, cutStep);

    vfx.update(dt, cutStep);
  };
}
