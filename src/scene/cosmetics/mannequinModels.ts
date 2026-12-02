import * as THREE from 'three';
import type { MannequinModel } from '../../config/cosmetics';

export interface MountedModel {
  object: THREE.Object3D;
  dispose(): void;
}

// Models use mannequin units on unscaled anchors, with +Z facing forward.
function buildAmberCap(): MountedModel {
  const object = new THREE.Group();
  const amber = new THREE.MeshPhysicalMaterial({
    color: 0xec8d19, roughness: 0.23, ior: 1.55, clearcoat: 1, clearcoatRoughness: 0.14,
  });
  const trim = new THREE.MeshStandardMaterial({ color: 0x7d3814, roughness: 0.34, metalness: 0.25 });
  const gold = new THREE.MeshStandardMaterial({ color: 0xffd46a, roughness: 0.25, metalness: 0.65 });
  const geometries: THREE.BufferGeometry[] = [];
  const add = (geometry: THREE.BufferGeometry, material: THREE.Material) => {
    geometries.push(geometry);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    object.add(mesh);
    return mesh;
  };

  const shell = [[0, -0.017], [0.194, -0.017], [0.216, 0], [0.219, 0.035], [0.211, 0.080],
    [0.187, 0.129], [0.142, 0.165], [0.081, 0.186], [0.027, 0.191], [0, 0.191]];
  add(new THREE.LatheGeometry(shell.map(([r, y]) => new THREE.Vector2(r, y)), 32), amber).scale.z = 0.97;

  const band = new THREE.TorusGeometry(0.216, 0.011, 8, 32);
  band.rotateX(-Math.PI / 2);
  add(band, trim).position.y = 0.012;

  const bill = new THREE.Shape();
  bill.moveTo(-0.175, 0.095);
  bill.quadraticCurveTo(-0.28, 0.29, -0.163, 0.335);
  bill.quadraticCurveTo(0, 0.407, 0.163, 0.335);
  bill.quadraticCurveTo(0.28, 0.29, 0.175, 0.095);
  bill.quadraticCurveTo(0, 0.165, -0.175, 0.095);
  const billGeo = new THREE.ExtrudeGeometry(bill, {
    depth: 0.021, bevelThickness: 0.009, bevelSize: 0.01, bevelSegments: 2, curveSegments: 12,
  });
  billGeo.rotateX(Math.PI / 2);
  add(billGeo, amber).rotation.x = 0.10;

  const badge = add(new THREE.OctahedronGeometry(0.042), gold);
  badge.position.set(0, 0.075, 0.207);
  badge.scale.set(1, 1, 0.42);
  const button = add(new THREE.SphereGeometry(0.026, 12, 8), trim);
  button.position.y = 0.194;
  button.scale.y = 0.52;

  return { object, dispose: () => {
    for (const geometry of geometries) geometry.dispose();
    amber.dispose();
    trim.dispose();
    gold.dispose();
  } };
}

export const MANNEQUIN_MODELS = { amberCap: buildAmberCap } satisfies Record<MannequinModel, () => MountedModel>;