import * as THREE from 'three';
import type { createMannequinCosmetics } from './cosmetics/mannequinCosmetics';

export type SceneDragMode = 'none' | 'grab' | 'ink';

// Shared constants for staircase geometry
export const TOWER_RADIUS = 2.45;
export const MATCH_CAMERA_POSITION = [-4.4, 7.8, 12.7] as const;
export const MATCH_CAMERA_TARGET = [-0.8, 3.1, 0.8] as const;
export const STEP_INNER_R = 2.55;
export const STEP_OUTER_R = 6.15;
export const STEP_RISE = 1.1;
export const STEP_ANGLE = Math.PI / 4; // 45 degrees per step -> 8 steps per full spiral
export const STEP_THICKNESS = 0.28;
export const HOME_SUMMIT_STEP = 20;
export const HOME_SUMMIT_Y = HOME_SUMMIT_STEP * STEP_RISE;

export const NEON_COLORS = [0xff2b8a, 0x00f0ff, 0xa8ff00, 0xffe600, 0xb44cff, 0xff5e00];

// Pre-allocated math helpers (zero GC inside animation loop)
export const _v1 = new THREE.Vector3();
export const _v2 = new THREE.Vector3();
export const _v3 = new THREE.Vector3();
export const _v4 = new THREE.Vector3();
export const _yAxis = new THREE.Vector3(0, 1, 0);
export const _proj = new THREE.Vector3();
export const _preShakeCam = new THREE.Vector3();

export interface RagLimbState {
  off: THREE.Vector3;
  vel: THREE.Vector3;
  rot: THREE.Vector3;
  rotVel: THREE.Vector3;
}

export function createRagLimbState(): RagLimbState {
  return {
    off: new THREE.Vector3(),
    vel: new THREE.Vector3(),
    rot: new THREE.Vector3(),
    rotVel: new THREE.Vector3(),
  };
}

export interface GrabBeatdownInfo {
  actorId: string;
  targetId: string;
  remainingMs: number;
  styleId?: string;
}

export interface MannequinGeos {
  head: THREE.BufferGeometry;
  torso: THREE.BufferGeometry;
  palm: THREE.BufferGeometry;
  lobe: THREE.BufferGeometry;
  foot: THREE.BufferGeometry;
  hitbox: THREE.BufferGeometry;
  hitboxMat: THREE.MeshBasicMaterial;
  poleHandle: THREE.BufferGeometry;
  poleReel: THREE.BufferGeometry;
  poleShaft: THREE.BufferGeometry;
  poleTip: THREE.BufferGeometry;
  fishingLine: THREE.BufferGeometry;
  poleWoodMat: THREE.MeshToonMaterial;
  poleGoldMat: THREE.MeshToonMaterial;
  poleRodMat: THREE.MeshToonMaterial;
  poleLineMat: THREE.MeshBasicMaterial;
  balloonBody: THREE.BufferGeometry;
  balloonKnot: THREE.BufferGeometry;
  inkOverlayTex: THREE.CanvasTexture;
  namePlate: THREE.PlaneGeometry;
}

export interface PlayerRig {
  root: THREE.Group;
  ragPivot: THREE.Group;
  bodyGroup: THREE.Group;
  head: THREE.Mesh;
  torso: THREE.Mesh;
  cosmetics: ReturnType<typeof createMannequinCosmetics>;
  handL: THREE.Group;
  handR: THREE.Group;
  footL: THREE.Mesh;
  footR: THREE.Mesh;
  fishingPole: THREE.Group;
  fishingPoleTip: THREE.Object3D;
  fishingLine: THREE.Mesh;
  handBalloon: THREE.Group;
  handBalloonMat: THREE.MeshToonMaterial;
  inkOverlayMat: THREE.MeshToonMaterial;
  inkOverPhysicalMat: THREE.MeshToonMaterial;
  inkOverlayMeshes: THREE.Mesh[];
  hoverOutlines: THREE.Mesh[];
  hitbox: THREE.Mesh;
  whiteMat: THREE.MeshToonMaterial;
  headMat: THREE.MeshToonMaterial;
  torsoMat: THREE.MeshToonMaterial;
  headTex: THREE.CanvasTexture | null;
  torsoTex: THREE.CanvasTexture | null;
  handLTex: THREE.CanvasTexture | null;
  handRTex: THREE.CanvasTexture | null;
  footLTex: THREE.CanvasTexture | null;
  footRTex: THREE.CanvasTexture | null;
  avatarDataUrl: string | null;
  handLMat: THREE.MeshToonMaterial;
  handRMat: THREE.MeshToonMaterial;
  footLMat: THREE.MeshToonMaterial;
  footRMat: THREE.MeshToonMaterial;
  homeFlipAngle: number;
  badgeCanvas: HTMLCanvasElement;
  badgeCtx: CanvasRenderingContext2D;
  badgeTex: THREE.CanvasTexture;
  namePlateMat: THREE.MeshBasicMaterial;
  chatCanvas: HTMLCanvasElement;
  chatCtx: CanvasRenderingContext2D;
  chatTex: THREE.CanvasTexture;
  chatSpriteMat: THREE.SpriteMaterial;
  chatSprite: THREE.Sprite;
  chatTimer: number;
  chatDuration: number;
  persistedAnswer: { text: string; rarity: number } | null;
  persistedAnswerFloor: number;
  // Animated kinematic & ragdoll state
  currentY: number;
  currentAngle: number;
  currentRadius: number;
  hopTimer: number;
  hopDuration: number;
  hopHeight: number;
  burnTimer: number;
  inkImpactDelay: number;
  fallTimer: number;
  ragdollTimer: number;
  tossActive: boolean;
  vel: THREE.Vector3;
  angVel: THREE.Vector3;
  bodyTilt: THREE.Vector3;
  limbs: {
    head: RagLimbState;
    handL: RagLimbState;
    handR: RagLimbState;
    footL: RagLimbState;
    footR: RagLimbState;
  };
  lastHealth: number;
  prevHealth: number;
  hpAnimTimer: number;
  hpAnimDuration: number;
  hpAnimKind: 'gain' | 'loss' | null;
  hpAnimPrevHealth: number;
  lastCutStep: number;
  wasLobby: boolean;
  lastBadgeKey: string;
  lastChatKey: string;
  facingOffset: number;
  jumpAnim: {
    active: boolean;
    t: number;
    duration: number;
    height: number;
    startAngle: number;
    startRadius: number;
    startY: number;
    headingOffset: number;
  };
  throwAnim: {
    active: boolean;
    t: number;
    duration: number;
    yawOffset: number;
  };
  catchAnim: {
    active: boolean;
    t: number;
    duration: number;
    yawOffset: number;
  };
  cheerAnim: {
    active: boolean;
    t: number;
    duration: number;
  };
  grabStrikeAnim: {
    active: boolean;
    kind: 'punchL' | 'punchR' | 'kickL' | 'kickR' | 'uppercut';
    t: number;
    duration: number;
  };
  grabWalkActive: boolean;
  grabWalkPhase: number;
  grabReelActive: boolean;
  potBashAnim: {
    active: boolean;
    t: number;
    duration: number;
    yawOffset: number;
  };
  namePlate: THREE.Mesh;
}

export interface DragState {
  active: boolean;
  mode: 'grab' | 'ink';
  targetId: string;
  plane: THREE.Plane;
  localPos: THREE.Vector3;
  prevLocalPos: THREE.Vector3;
  dragVel: THREE.Vector3;
  movedDist: number;
  lastMoveTime: number;
  impactCooldown: number;
}

export interface DisposableResource {
  dispose: () => void;
}
