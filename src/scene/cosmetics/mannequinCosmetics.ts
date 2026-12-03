import * as THREE from 'three';
import {
  COSMETIC_SLOTS, getSlotItem, LOADOUT_KEY_BY_SLOT,
  type CosmeticItemId, type CosmeticLoadout, type CosmeticSlot, type MannequinAnchor, type MannequinVisual,
} from '../../config/cosmetics';
import { createMannequinMaterial, setMannequinPaint } from './mannequinMaterials';
import { MANNEQUIN_MODELS } from './mannequinModels';

interface MannequinSurface {
  mesh: THREE.Mesh;
  base: THREE.MeshToonMaterial;
  ink?: { mesh: THREE.Mesh; overPhysical: THREE.Material };
}

export interface MannequinCosmeticRig {
  surfaces: Record<CosmeticSlot, MannequinSurface>;
  anchors: Record<MannequinAnchor, THREE.Object3D>;
}

// These are local to the procedural rig, not world-space approximations. Cancel
// the ellipsoid's nonuniform scale so headwear inherits the pose but not the squash.
export function createMannequinAnchors(head: THREE.Mesh, torso: THREE.Mesh, handL: THREE.Group, handR: THREE.Group) {
  const anchor = (parent: THREE.Mesh, x: number, y: number, z: number) => {
    const node = new THREE.Group();
    node.position.set(x, y, z);
    node.scale.set(1 / parent.scale.x, 1 / parent.scale.y, 1 / parent.scale.z);
    parent.add(node);
    return node;
  };
  return {
    headTop: anchor(head, 0, 0.81, 0),
    face: anchor(head, 0, 0, 0.96),
    neck: anchor(torso, 0, 0.69, 0.10),
    shoulderL: anchor(torso, -0.22, 0.59, 0),
    shoulderR: anchor(torso, 0.22, 0.59, 0),
    handL, handR,
  } satisfies MannequinCosmeticRig['anchors'];
}

interface MountedVisual {
  dispose(): void;
  syncPaint?(): void;
  update?(dt: number, elapsed: number): void;
  replacesVictoryCrown?: boolean;
}

type CustomMount = (rig: MannequinCosmeticRig, slot: CosmeticSlot) => MountedVisual;
// Register bespoke effects/pose layers here. update runs after the base pose;
// dispose must remove owned objects and undo any persistent changes.
const CUSTOM_RENDERERS: ReadonlyMap<string, CustomMount> = new Map();

type VisualMounts = { [K in MannequinVisual['kind']]: (
  spec: Extract<MannequinVisual, { kind: K }>, rig: MannequinCosmeticRig, slot: CosmeticSlot,
  customRenderers: ReadonlyMap<string, CustomMount>,
) => MountedVisual | undefined };

const mounts: VisualMounts = {
  material: ({ finish }, { surfaces }, slot) => {
    const { base, mesh, ink } = surfaces[slot];
    const previous = mesh.material;
    const previousInk = ink?.mesh.material;
    const material = createMannequinMaterial(finish, base);
    setMannequinPaint(material, base.map);
    mesh.material = material;
    if (ink && finish.kind === 'physical') ink.mesh.material = ink.overPhysical;
    return {
      syncPaint: () => setMannequinPaint(material, base.map),
      dispose: () => {
        mesh.material = previous;
        if (ink && previousInk) ink.mesh.material = previousInk;
        material.dispose();
      },
    };
  },
  model: (spec, { anchors }) => {
    const model = MANNEQUIN_MODELS[spec.model]();
    if (spec.position) model.object.position.set(...spec.position);
    if (spec.rotation) model.object.rotation.set(...spec.rotation);
    if (spec.scale !== undefined) model.object.scale.setScalar(spec.scale);
    anchors[spec.anchor].add(model.object);
    return {
      replacesVictoryCrown: spec.anchor === 'headTop' || spec.anchor === 'face',
      update: model.update,
      dispose: () => {
        model.object.removeFromParent();
        model.dispose();
      },
    };
  },
  custom: (spec, rig, slot, customRenderers) => {
    const mounted = customRenderers.get(spec.renderer)?.(rig, slot);
    if (mounted) mounted.replacesVictoryCrown = spec.replacesVictoryCrown ?? mounted.replacesVictoryCrown;
    return mounted;
  },
};

export function createMannequinCosmetics(rig: MannequinCosmeticRig, customRenderers = CUSTOM_RENDERERS) {
  const slots = COSMETIC_SLOTS.map((slot) => ({ slot, id: null as CosmeticItemId | null, visuals: [] as MountedVisual[] }));
  let replacesVictoryCrown = false;
  let animated: MountedVisual[] = [];

  const clear = (state: (typeof slots)[number]) => {
    for (let i = state.visuals.length - 1; i >= 0; i--) state.visuals[i].dispose();
    state.visuals.length = 0;
    state.id = null;
  };

  return {
    sync(loadout: Partial<CosmeticLoadout>, skinCensored = false) {
      let changed = false;
      for (const state of slots) {
        const { slot } = state;
        const id = skinCensored ? null : loadout[LOADOUT_KEY_BY_SLOT[slot]] ?? null;
        if (id === state.id) continue;
        changed = true;
        clear(state);
        state.id = id;
        for (const spec of getSlotItem(id, slot)?.mannequin ?? []) {
          // The kind is the registry key and the discriminant for the same spec.
          const mount = mounts[spec.kind] as (spec: MannequinVisual, rig: MannequinCosmeticRig,
            slot: CosmeticSlot, renderers: ReadonlyMap<string, CustomMount>) => MountedVisual | undefined;
          const visual = mount(spec, rig, slot, customRenderers);
          if (visual) state.visuals.push(visual);
        }
      }
      if (changed) {
        const visuals = slots.flatMap((state) => state.visuals);
        replacesVictoryCrown = visuals.some((visual) => visual.replacesVictoryCrown);
        animated = visuals.filter((visual) => visual.update);
      }
    },
    syncPaint() {
      for (const state of slots) for (const visual of state.visuals) visual.syncPaint?.();
    },
    update(dt: number, elapsed: number) {
      for (const visual of animated) visual.update?.(dt, elapsed);
    },
    get replacesVictoryCrown() { return replacesVictoryCrown; },
    dispose() {
      for (const state of slots) clear(state);
      replacesVictoryCrown = false;
      animated = [];
    },
  };
}