import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { MatchState, PlayerSetup } from '../engine/gameTypes';
import { trackCameraGestures } from './cameraGestures';
import { createPointerController } from './pointerController';
import { PhysicsCallbacks } from './ragdollPhysics';
import {
  buildHotWaterPot,
  buildVictoryCrown,
  createCurvedStepGeometry,
  createMannequinGeos,
  createOutlineMaterial,
  createToonGradientTexture,
  detectSoftwareGl,
  disposePlayerRig,
} from './sceneAssets';
import {
  _preShakeCam,
  _v3,
  DisposableResource,
  DragState,
  GrabBeatdownInfo,
  HOME_SUMMIT_Y,
  MATCH_CAMERA_POSITION,
  MATCH_CAMERA_TARGET,
  PlayerRig,
  SceneDragMode,
  STEP_OUTER_R,
  TOWER_RADIUS,
} from './sceneConstants';
import { createSceneSynchronizer } from './sceneSync';
import { createSceneVfxManager } from './sceneVfx';

export type { SceneDragMode };

interface TowerSceneProps {
  matchState: MatchState;
  maxHealth: number;
  powerBarMax?: number;
  dragMode: SceneDragMode;
  grabActorId?: string | null;
  inkActorId?: string | null;
  grabBeatdown?: GrabBeatdownInfo | null;
  onCompleteGrab?: (playerId: string) => void;
  onCompleteInk?: (playerId: string) => void;
  onInkImpact?: () => void;
  onCollisionImpact?: (strength: number) => void;
  lobbyPreviewPlayers?: {
    id: string;
    name: string;
    color: string;
    avatarDataUrl?: string | null;
    skinCensored?: boolean;
    equippedTorsoId?: PlayerSetup['equippedTorsoId'];
    equippedHeadId?: PlayerSetup['equippedHeadId'];
  }[];
  homePreviewSide?: 'front' | 'back';
  typingByPlayer?: Record<string, string>;
  highlightedTargetId?: string | null;
  spectateTargetId?: string | null;
  onMatchCameraInteraction?: () => void;
}

export const TowerScene: React.FC<TowerSceneProps> = React.memo(({
  matchState,
  maxHealth,
  powerBarMax = 100,
  dragMode,
  grabActorId = null,
  inkActorId = null,
  grabBeatdown = null,
  onCompleteGrab,
  onCompleteInk,
  onInkImpact,
  onCollisionImpact,
  lobbyPreviewPlayers,
  homePreviewSide = 'front',
  typingByPlayer,
  highlightedTargetId = null,
  spectateTargetId = null,
  onMatchCameraInteraction,
}) => {
  const mountRef = useRef<HTMLDivElement>(null);
  const propsRef = useRef({
    matchState,
    maxHealth,
    powerBarMax,
    dragMode,
    grabActorId,
    inkActorId,
    grabBeatdown,
    onCompleteGrab,
    onCompleteInk,
    onInkImpact,
    onCollisionImpact,
    lobbyPreviewPlayers,
    homePreviewSide,
    typingByPlayer,
    highlightedTargetId,
    spectateTargetId,
    onMatchCameraInteraction,
  });
  propsRef.current = {
    matchState,
    maxHealth,
    powerBarMax,
    dragMode,
    grabActorId,
    inkActorId,
    grabBeatdown,
    onCompleteGrab,
    onCompleteInk,
    onInkImpact,
    onCollisionImpact,
    lobbyPreviewPlayers,
    homePreviewSide,
    typingByPlayer,
    highlightedTargetId,
    spectateTargetId,
    onMatchCameraInteraction,
  };

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = detectSoftwareGl();
    const disposables: DisposableResource[] = [];

    const scene = new THREE.Scene();
    scene.fog = new THREE.FogExp2(0xf2f0fa, 0.014);

    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;

    const startsAtHome = propsRef.current.matchState.phase === 'home';
    const startsInLobby = propsRef.current.matchState.phase === 'lobby';
    const camera = new THREE.PerspectiveCamera(42, width / height, 0.1, 140);
    if (startsAtHome) {
      camera.position.set(0.35, HOME_SUMMIT_Y + 3.25, 9.8);
    } else if (startsInLobby) {
      camera.position.set(0, 5.2, 13.5);
    } else {
      camera.position.set(...MATCH_CAMERA_POSITION);
    }

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      alpha: true,
      powerPreference: 'high-performance',
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height);
    renderer.setClearColor(0x000000, 0);
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const canvas = renderer.domElement;
    canvas.style.display = 'block';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    container.appendChild(canvas);

    let cachedRect = canvas.getBoundingClientRect();

    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    const envRT = pmremGenerator.fromScene(roomEnv, 0.04);
    roomEnv.dispose();
    scene.environment = envRT.texture;
    disposables.push(envRT);
    pmremGenerator.dispose();

    // 3-point cel-calibrated lighting
    scene.add(new THREE.HemisphereLight(0xffffff, 0xc6bdf9, 1.35));

    const keyLight = new THREE.DirectionalLight(0xfffaf2, 1.75);
    keyLight.position.set(-7, startsAtHome ? HOME_SUMMIT_Y + 13 : 13, 9);
    keyLight.target.position.set(0, startsAtHome ? HOME_SUMMIT_Y : 0, 0);
    keyLight.castShadow = !isSoftwareGl;
    keyLight.shadow.mapSize.width = 1024;
    keyLight.shadow.mapSize.height = 1024;
    keyLight.shadow.camera.near = 1;
    keyLight.shadow.camera.far = 35;
    const sd = 8;
    keyLight.shadow.camera.left = -sd;
    keyLight.shadow.camera.right = sd;
    keyLight.shadow.camera.top = sd;
    keyLight.shadow.camera.bottom = -sd;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.02;
    scene.add(keyLight);
    scene.add(keyLight.target);

    const rimLight = new THREE.DirectionalLight(0xc6bdf9, 0.85);
    rimLight.position.set(8, 6, -8);
    scene.add(rimLight);

    const controls = new OrbitControls(camera, canvas);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.07;
    controls.enablePan = false;
    controls.minDistance = 5.5;
    controls.maxDistance = 24;
    controls.minPolarAngle = Math.PI * 0.18;
    controls.maxPolarAngle = Math.PI * 0.48;
    if (startsAtHome) {
      controls.target.set(2.15, HOME_SUMMIT_Y + 0.85, 0);
    } else if (startsInLobby) {
      controls.target.set(0, 2.2, 0);
    } else {
      controls.target.set(...MATCH_CAMERA_TARGET);
    }
    controls.update();

    // Shared cel-shading assets
    const toonGrad = createToonGradientTexture();
    const outlineMat = createOutlineMaterial(0.032, 0x1f1448);
    const hoverOutlineMat = createOutlineMaterial(0.072, 0xff1e4d);
    const towerOutlineMat = createOutlineMaterial(0.055, 0x1f1448);
    const stepGeo = createCurvedStepGeometry();
    const mannequinGeos = createMannequinGeos(toonGrad);
    disposables.push(
      toonGrad,
      outlineMat,
      hoverOutlineMat,
      towerOutlineMat,
      stepGeo,
      ...Object.values(mannequinGeos),
    );

    const towerWorld = new THREE.Group();
    scene.add(towerWorld);
    const towerGroup = new THREE.Group();
    towerWorld.add(towerGroup);

    const towerMat = new THREE.MeshToonMaterial({ color: 0xffffff, gradientMap: toonGrad });
    const groundAccentMat = new THREE.MeshToonMaterial({ color: 0xe6e1fc, gradientMap: toonGrad });
    const coreGeo = new THREE.CylinderGeometry(TOWER_RADIUS, TOWER_RADIUS, 56, 32);
    const coreMesh = new THREE.Mesh(coreGeo, towerMat);
    coreMesh.position.y = 14;
    coreMesh.receiveShadow = true;
    coreMesh.add(new THREE.Mesh(coreGeo, towerOutlineMat));
    towerGroup.add(coreMesh);

    const groundGroup = new THREE.Group();
    const groundRadius = STEP_OUTER_R + 2.6;
    const groundGeo = new THREE.CylinderGeometry(groundRadius, groundRadius + 0.18, 0.36, 48);
    const groundMesh = new THREE.Mesh(groundGeo, towerMat);
    groundMesh.position.y = -0.18;
    groundMesh.receiveShadow = true;
    groundMesh.add(new THREE.Mesh(groundGeo, towerOutlineMat));
    groundGroup.add(groundMesh);

    const groundInnerGeo = new THREE.RingGeometry(TOWER_RADIUS + 0.25, STEP_OUTER_R + 0.9, 48);
    groundInnerGeo.rotateX(-Math.PI / 2);
    const groundInner = new THREE.Mesh(groundInnerGeo, groundAccentMat);
    groundInner.position.y = 0.01;
    groundInner.receiveShadow = true;
    groundGroup.add(groundInner);
    towerGroup.add(groundGroup);

    // Circular summit deck on top of the tower pillar for the Home screen backdrop
    const summitGroup = new THREE.Group();
    summitGroup.position.y = HOME_SUMMIT_Y;
    const summitRadius = TOWER_RADIUS + 1.85;
    const summitGeo = new THREE.CylinderGeometry(summitRadius, summitRadius - 0.14, 0.36, 44);
    const summitMesh = new THREE.Mesh(summitGeo, towerMat);
    summitMesh.position.y = -0.18;
    summitMesh.receiveShadow = true;
    summitMesh.add(new THREE.Mesh(summitGeo, towerOutlineMat));
    summitGroup.add(summitMesh);

    const summitRingGeo = new THREE.RingGeometry(1.15, summitRadius - 0.38, 44);
    summitRingGeo.rotateX(-Math.PI / 2);
    const summitRing = new THREE.Mesh(summitRingGeo, groundAccentMat);
    summitRing.position.y = 0.01;
    summitRing.receiveShadow = true;
    summitGroup.add(summitRing);
    summitGroup.visible = startsAtHome;
    towerGroup.add(summitGroup);

    const stepMatDefault = new THREE.MeshToonMaterial({ color: 0xffffff, gradientMap: toonGrad });
    const stepMatDanger = new THREE.MeshToonMaterial({
      color: 0xff4769,
      emissive: 0xff1a3c,
      emissiveIntensity: 0.6,
      gradientMap: toonGrad,
    });
    disposables.push(
      towerMat,
      groundAccentMat,
      coreGeo,
      groundGeo,
      groundInnerGeo,
      summitGeo,
      summitRingGeo,
      stepMatDefault,
      stepMatDanger,
    );

    const stepMeshes = new Map<number, { mesh: THREE.Mesh }>();
    const playerRigs = new Map<string, PlayerRig>();

    const pot = buildHotWaterPot(toonGrad, outlineMat, disposables);
    towerGroup.add(pot.group);

    const victoryCrown = buildVictoryCrown(toonGrad, outlineMat, disposables);
    victoryCrown.visible = false;
    towerGroup.add(victoryCrown);

    const victoryHaloGeo = new THREE.RingGeometry(0.65, 1.05, 36);
    victoryHaloGeo.rotateX(-Math.PI / 2);
    const victoryHaloMat = new THREE.MeshBasicMaterial({
      color: 0xffd53d,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
    });
    const victoryHalo = new THREE.Mesh(victoryHaloGeo, victoryHaloMat);
    victoryHalo.visible = false;
    towerGroup.add(victoryHalo);
    disposables.push(victoryHaloGeo, victoryHaloMat);

    const vfx = createSceneVfxManager({
      scene,
      towerGroup,
      camera,
      getViewportRect: () => cachedRect,
      stepMeshes,
      toonGrad,
      outlineMat,
      stepMatDanger,
      maxAnisotropy: renderer.capabilities.getMaxAnisotropy(),
      disposables,
    });

    let cameraShakeStrength = 0;
    let hitstopRemaining = 0;
    let matchCameraHintDismissed = false;
    const cameraGestures = trackCameraGestures(controls, () => {
      const { matchState: { phase }, onMatchCameraInteraction } = propsRef.current;
      if (!matchCameraHintDismissed && phase !== 'home' && phase !== 'lobby' && phase !== 'victory') {
        matchCameraHintDismissed = true;
        onMatchCameraInteraction?.();
      }
    });

    const dragState: DragState = {
      active: false,
      mode: 'grab',
      targetId: '',
      plane: new THREE.Plane(),
      localPos: new THREE.Vector3(),
      prevLocalPos: new THREE.Vector3(),
      dragVel: new THREE.Vector3(),
      movedDist: 0,
      lastMoveTime: performance.now(),
      impactCooldown: 0,
    };

    const physicsCallbacks: PhysicsCallbacks = {
      stepMeshes,
      playerRigs,
      spawnPaintDecalOnPillar: vfx.spawnPaintDecalOnPillar,
      spawnPaintDecalOnStep: vfx.spawnPaintDecalOnStep,
      onImpact: (localPos, strength) => {
        cameraShakeStrength = Math.max(cameraShakeStrength, strength);
        _v3.copy(localPos);
        _v3.y += 0.85;
        towerGroup.localToWorld(_v3);
        vfx.spawnPaintExplosion(_v3, 10, 0.9);
        vfx.triggerSakugaAtWorld(_v3, 'impact');
        propsRef.current.onCollisionImpact?.(strength);
      },
      onHitShake: (strength, hitstopSec) => {
        cameraShakeStrength = Math.max(cameraShakeStrength, strength);
        hitstopRemaining = Math.max(hitstopRemaining, hitstopSec);
        propsRef.current.onCollisionImpact?.(strength);
      },
    };

    const pointerCtrl = createPointerController({
      canvas,
      camera,
      playerRigs,
      getCachedRect: () => cachedRect,
      getProps: () => propsRef.current,
    });

    const syncSceneWithMatch = createSceneSynchronizer({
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
      fillEligibleDragIds: pointerCtrl.fillEligibleDragIds,
      getHoveredPlayerId: pointerCtrl.getHoveredPlayerId,
      clearHover: pointerCtrl.clearHover,
      hasManualCamera: cameraGestures.hasManualCamera,
      resetManualCamera: cameraGestures.resetManualCamera,
      onInkImpact: () => propsRef.current.onInkImpact?.(),
      getProps: () => propsRef.current,
    });

    const onContextLost = (e: Event) => e.preventDefault();
    canvas.addEventListener('webglcontextlost', onContextLost);

    const handleResize = () => {
      if (!container) return;
      const w = container.clientWidth || window.innerWidth;
      const h = container.clientHeight || window.innerHeight;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      cachedRect = canvas.getBoundingClientRect();
    };
    window.addEventListener('resize', handleResize);
    const resizeObs = new ResizeObserver(handleResize);
    resizeObs.observe(container);

    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }

    const clock = new THREE.Clock();
    let simElapsed = 0;
    let frameId = 0;
    let disposed = false;

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync ? gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) : null;
      gl.flush();
      if (!sync) {
        frameId = window.setTimeout(cb, 80);
        return;
      }
      const poll = () => {
        if (disposed) return;
        const st = gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (st === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    }

    function tick() {
      if (disposed) return;
      const rawDt = Math.min(clock.getDelta(), 0.05);
      const inHitstop = hitstopRemaining > 0;
      if (inHitstop) {
        hitstopRemaining = Math.max(0, hitstopRemaining - rawDt);
      }
      const simDt = inHitstop ? 0 : rawDt;
      simElapsed += simDt;

      syncSceneWithMatch(simDt, simElapsed);
      cameraGestures.updateFrame();

      _preShakeCam.copy(camera.position);
      if (cameraShakeStrength > 0.001) {
        const amp = cameraShakeStrength * 0.55;
        camera.position.x += (Math.random() - 0.5) * amp;
        camera.position.y += (Math.random() - 0.5) * amp;
        camera.position.z += (Math.random() - 0.5) * amp;
        cameraShakeStrength = Math.max(0, cameraShakeStrength - rawDt * (inHitstop ? 1.2 : 3.4));
      }

      renderer.render(scene, camera);
      camera.position.copy(_preShakeCam);

      if (isSoftwareGl) afterDraw(tick);
      else frameId = requestAnimationFrame(tick);
    }

    frameId = requestAnimationFrame(tick);

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      resizeObs.disconnect();
      window.removeEventListener('resize', handleResize);
      pointerCtrl.dispose();
      canvas.removeEventListener('webglcontextlost', onContextLost);
      cameraGestures.dispose();
      controls.dispose();

      for (const rig of playerRigs.values()) {
        disposePlayerRig(rig);
      }
      playerRigs.clear();

      for (let i = 0; i < disposables.length; i++) {
        disposables[i].dispose();
      }
      renderer.dispose();
      if (canvas.parentNode === container) {
        container.removeChild(canvas);
      }
    };
  }, []);

  return (
    <div
      ref={mountRef}
      className="fixed inset-0 w-full h-full z-0"
      aria-label="Đấu trường Leo Tháp 3D"
    />
  );
});
