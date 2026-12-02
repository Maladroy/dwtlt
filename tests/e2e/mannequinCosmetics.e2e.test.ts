import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { DEFAULT_LOADOUT } from '../../src/config/cosmetics.ts';
import { createMannequinAnchors, createMannequinCosmetics } from '../../src/scene/cosmetics/mannequinCosmetics.ts';
import { stepLimbSpring } from '../../src/scene/ragdollPhysics.ts';
import { createRagLimbState } from '../../src/scene/sceneConstants.ts';

function makeRig() {
  const root = new THREE.Group();
  const head = new THREE.Mesh(new THREE.SphereGeometry(1), new THREE.MeshToonMaterial());
  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.3, 0.3), new THREE.MeshToonMaterial());
  head.scale.set(0.36, 0.38, 0.34);
  head.position.y = 1.44;
  root.add(head, torso);
  const anchors = createMannequinAnchors(head, torso, new THREE.Group(), new THREE.Group());
  const inkBase = new THREE.MeshToonMaterial({ transparent: true, depthWrite: false });
  const inkPhysical = inkBase.clone();
  const torsoInk = new THREE.Mesh(torso.geometry, inkBase);
  const headInk = new THREE.Mesh(head.geometry, inkBase);
  torso.add(torsoInk);
  head.add(headInk);
  const cosmetics = createMannequinCosmetics({ anchors, surfaces: {
    head: { mesh: head, base: head.material, ink: { mesh: headInk, overPhysical: inkPhysical } },
    torso: { mesh: torso, base: torso.material, ink: { mesh: torsoInk, overPhysical: inkPhysical } },
  } });
  return { root, head, torso, anchors, cosmetics, torsoInk, headInk, inkBase, inkPhysical };
}

test('jade replaces the entire torso surface, preserves paint and overlays, and cleans up on switch/censor', () => {
  const { torso, head, cosmetics, torsoInk, headInk, inkBase, inkPhysical } = makeRig();
  const base = torso.material;
  const headBase = head.material;
  const paint = new THREE.Texture();
  base.map = paint;

  const equipped = { ...DEFAULT_LOADOUT, equippedTorsoId: 'jade_coat' } as const;
  cosmetics.sync(equipped);
  const jade: THREE.Material = torso.material;
  assert.ok(jade instanceof THREE.MeshPhysicalMaterial);
  assert.equal(jade.map, paint);
  assert.ok(jade.clearcoat > 0.9 && jade.roughness < 0.3);
  assert.equal(jade.customProgramCacheKey(), 'mannequin-stone-v1');
  assert.equal(head.material, headBase);
  assert.equal(torsoInk.parent, torso);
  assert.equal(torsoInk.material, inkPhysical);
  assert.equal(headInk.material, inkBase);
  const version = jade.version;
  base.map = new THREE.Texture();
  cosmetics.syncPaint();
  assert.equal(jade.map, base.map);
  assert.equal(jade.version, version, 'replacing paint content does not recompile the material');
  cosmetics.sync(equipped);
  assert.equal(torso.material, jade, 'frame updates reuse the mounted material');

  let disposed = 0;
  jade.addEventListener('dispose', () => disposed++);
  cosmetics.sync({ equippedTorsoId: 'steam_kettle' });
  assert.equal(disposed, 1);
  assert.ok(torso.material instanceof THREE.MeshToonMaterial);
  assert.equal(torso.material.color.getHex(), 0xd8d4ff);
  assert.equal(torso.material.map, base.map);
  cosmetics.sync(equipped, true);
  assert.equal(torso.material, base);
  assert.equal(torsoInk.parent, torso);
  assert.equal(torsoInk.material, inkBase);
});

test('the cap inherits animated head transforms without squashing and is the only crown replacement', () => {
  const { root, head, anchors, cosmetics } = makeRig();
  cosmetics.sync({ equippedHeadId: 'wind_fan' });
  assert.equal(cosmetics.replacesVictoryCrown, false, 'a head tint does not hide the crown');
  cosmetics.sync({ equippedHeadId: 'amber_cap' });
  assert.equal(cosmetics.replacesVictoryCrown, true);
  const [cap] = anchors.headTop.children;
  assert.ok(cap.children.length > 1 && cap.children.every((node) => node instanceof THREE.Mesh));

  root.scale.setScalar(0.7);
  root.rotation.z = 0.45;
  const state = createRagLimbState();
  state.vel.set(2, 1, 0);
  stepLimbSpring(head, state, 0, 1.65, 0, 0, 0.4, 0.2, true, 22, 4, 0.05);
  const expected = head.localToWorld(new THREE.Vector3(0, 0.81, 0));
  assert.ok(cap.getWorldPosition(new THREE.Vector3()).distanceTo(expected) < 1e-9);
  assert.ok(cap.getWorldScale(new THREE.Vector3()).distanceTo(new THREE.Vector3(0.7, 0.7, 0.7)) < 1e-9);

  let disposedGeometries = 0;
  for (const node of cap.children) (node as THREE.Mesh).geometry.addEventListener('dispose', () => disposedGeometries++);
  cosmetics.sync(DEFAULT_LOADOUT);
  assert.equal(cap.parent, null);
  assert.equal(disposedGeometries, cap.children.length);
  assert.equal(cosmetics.replacesVictoryCrown, false);
  cosmetics.sync({ equippedHeadId: 'amber_cap' });
  cosmetics.dispose();
  assert.equal(anchors.headTop.children.length, 0);
});