import * as THREE from 'three';
import { isValidGrabTarget } from '../engine/gameLogic';
import { MatchState } from '../engine/gameTypes';
import { PlayerRig, SceneDragMode } from './sceneConstants';

export interface PointerControllerDeps {
  canvas: HTMLCanvasElement;
  camera: THREE.PerspectiveCamera;
  playerRigs: Map<string, PlayerRig>;
  getCachedRect: () => DOMRect;
  getProps: () => {
    matchState: MatchState;
    dragMode: SceneDragMode;
    grabActorId?: string | null;
    inkActorId?: string | null;
    onCompleteGrab?: (playerId: string) => void;
    onCompleteInk?: (playerId: string) => void;
  };
}

export function createPointerController(deps: PointerControllerDeps) {
  const { canvas, camera, playerRigs, getCachedRect, getProps } = deps;

  const raycaster = new THREE.Raycaster();
  raycaster.layers.set(1);
  const pointer = new THREE.Vector2();
  const eligibleIdsBuf: string[] = [];
  const hitboxBuf: THREE.Mesh[] = [];
  let hoveredPlayerId: string | null = null;
  let lastHoverRaycastAt = 0;

  function fillEligibleDragIds(): string[] {
    eligibleIdsBuf.length = 0;
    const { matchState: ms, dragMode: mode, grabActorId, inkActorId } = getProps();
    if (mode === 'none') return eligibleIdsBuf;
    if (ms.phase === 'home' || ms.phase === 'lobby' || ms.phase === 'victory') {
      return eligibleIdsBuf;
    }

    const actorId = mode === 'grab' ? grabActorId : inkActorId;
    if (!actorId) return eligibleIdsBuf;

    for (let i = 0; i < ms.players.length; i++) {
      const p = ms.players[i];
      if (mode === 'grab' ? !isValidGrabTarget(actorId, p) : !p.alive || p.id === actorId) continue;
      eligibleIdsBuf.push(p.id);
    }
    return eligibleIdsBuf;
  }

  function updatePointerRay(clientX: number, clientY: number) {
    const rect = getCachedRect();
    pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
  }

  const onCanvasPointerMove = (e: PointerEvent) => {
    const eligibleIds = fillEligibleDragIds();
    if (eligibleIds.length === 0) {
      hoveredPlayerId = null;
      if (canvas.style.cursor !== 'default') canvas.style.cursor = 'default';
      return;
    }
    const now = performance.now();
    if (now - lastHoverRaycastAt < 30) return;
    lastHoverRaycastAt = now;

    updatePointerRay(e.clientX, e.clientY);
    hitboxBuf.length = 0;
    for (let i = 0; i < eligibleIds.length; i++) {
      const hb = playerRigs.get(eligibleIds[i])?.hitbox;
      if (hb) hitboxBuf.push(hb);
    }
    const hits = raycaster.intersectObjects(hitboxBuf, false);
    if (hits.length > 0) {
      hoveredPlayerId = hits[0].object.userData.playerId as string;
      if (canvas.style.cursor !== 'pointer') canvas.style.cursor = 'pointer';
    } else {
      hoveredPlayerId = null;
      if (canvas.style.cursor !== 'default') canvas.style.cursor = 'default';
    }
  };

  const onCanvasPointerDown = (e: PointerEvent) => {
    const { dragMode: mode, onCompleteGrab, onCompleteInk } = getProps();
    const eligibleIds = fillEligibleDragIds();
    if (mode === 'none' || eligibleIds.length === 0) return;

    updatePointerRay(e.clientX, e.clientY);
    hitboxBuf.length = 0;
    for (let i = 0; i < eligibleIds.length; i++) {
      const hb = playerRigs.get(eligibleIds[i])?.hitbox;
      if (hb) hitboxBuf.push(hb);
    }
    const hits = raycaster.intersectObjects(hitboxBuf, false);
    if (hits.length === 0) return;

    const pid = hits[0].object.userData.playerId as string;
    const rig = playerRigs.get(pid);
    if (!rig) return;

    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();

    hoveredPlayerId = null;
    canvas.style.cursor = 'default';

    if (mode === 'grab') {
      onCompleteGrab?.(pid);
    } else if (mode === 'ink') {
      onCompleteInk?.(pid);
    }
  };

  canvas.addEventListener('pointermove', onCanvasPointerMove);
  canvas.addEventListener('pointerdown', onCanvasPointerDown, { capture: true });

  return {
    fillEligibleDragIds,
    getHoveredPlayerId: () => hoveredPlayerId,
    clearHover: () => {
      hoveredPlayerId = null;
    },
    dispose: () => {
      canvas.removeEventListener('pointermove', onCanvasPointerMove);
      canvas.removeEventListener('pointerdown', onCanvasPointerDown, { capture: true });
    },
  };
}
