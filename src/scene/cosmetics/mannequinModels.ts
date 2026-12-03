import * as THREE from 'three';
import type { MannequinModel } from '../../config/cosmetics';

export interface MountedModel {
  object: THREE.Object3D;
  /** Optional per-frame animation; forwarded by the model mount in mannequinCosmetics. */
  update?(dt: number, elapsed: number): void;
  dispose(): void;
}

// Models use mannequin units on unscaled anchors, with +Z facing forward.
// Each model is built around its anchor as the origin and extends along +Y. Held items
// use the grip as the origin. position/rotation/scale in the catalog spec only fine-tune it.

// Tracks everything a model allocates so dispose() can never miss a resource.
function createKit() {
  const object = new THREE.Group();
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();

  const own = <T extends THREE.Material>(material: T): T => {
    materials.add(material);
    return material;
  };
  const std = (parameters: THREE.MeshStandardMaterialParameters) => own(new THREE.MeshStandardMaterial(parameters));
  const phys = (parameters: THREE.MeshPhysicalMaterialParameters) => own(new THREE.MeshPhysicalMaterial(parameters));
  const ownTexture = <T extends THREE.Texture>(texture: T): T => {
    textures.add(texture);
    return texture;
  };
  const group = (parent: THREE.Object3D = object, x = 0, y = 0, z = 0) => {
    const node = new THREE.Group();
    node.position.set(x, y, z);
    parent.add(node);
    return node;
  };
  const add = (geometry: THREE.BufferGeometry, material: THREE.Material, parent: THREE.Object3D = object) => {
    geometries.add(geometry);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  };
  const finish = (update?: MountedModel['update']): MountedModel => ({
    object,
    update,
    dispose() {
      geometries.forEach((geometry) => geometry.dispose());
      materials.forEach((material) => material.dispose());
      textures.forEach((texture) => texture.dispose());
    },
  });

  return { object, std, phys, ownTexture, group, add, finish };
}

type Profile = readonly (readonly [radius: number, y: number])[];
const lathe = (profile: Profile, segments = 32) =>
  new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), segments);

// A horizontal ring (lies in the XZ plane).
function flatRing(radius: number, tube: number, radial = 8, tubular = 40) {
  const geometry = new THREE.TorusGeometry(radius, tube, radial, tubular);
  geometry.rotateX(Math.PI / 2);
  return geometry;
}

function roundedRect(width: number, height: number, radius: number) {
  const x = -width / 2;
  const y = -height / 2;
  const shape = new THREE.Shape();
  shape.moveTo(x + radius, y);
  shape.lineTo(x + width - radius, y);
  shape.quadraticCurveTo(x + width, y, x + width, y + radius);
  shape.lineTo(x + width, y + height - radius);
  shape.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
  shape.lineTo(x + radius, y + height);
  shape.quadraticCurveTo(x, y + height, x, y + height - radius);
  shape.lineTo(x, y + radius);
  shape.quadraticCurveTo(x, y, x + radius, y);
  return shape;
}

// A cone/frustum whose base sits at the origin and whose tip points along +Y.
function spike(radiusBottom: number, radiusTop: number, height: number, radial = 12) {
  const geometry = new THREE.CylinderGeometry(radiusTop, radiusBottom, height, radial);
  geometry.translate(0, height / 2, 0);
  return geometry;
}

function buildAmberCap(): MountedModel {
  const kit = createKit();
  const amber = kit.phys({ color: 0xec8d19, roughness: 0.23, ior: 1.55, clearcoat: 1, clearcoatRoughness: 0.14 });
  const trim = kit.std({ color: 0x7d3814, roughness: 0.34, metalness: 0.25 });
  const gold = kit.std({ color: 0xffd46a, roughness: 0.25, metalness: 0.65 });

  const shell = [[0, -0.017], [0.194, -0.017], [0.216, 0], [0.219, 0.035], [0.211, 0.080],
  [0.187, 0.129], [0.142, 0.165], [0.081, 0.186], [0.027, 0.191], [0, 0.191]] as const;
  kit.add(lathe(shell), amber).scale.z = 0.97;
  kit.add(flatRing(0.216, 0.011, 8, 32), trim).position.y = 0.012;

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
  kit.add(billGeo, amber).rotation.x = 0.10;

  const badge = kit.add(new THREE.OctahedronGeometry(0.042), gold);
  badge.position.set(0, 0.075, 0.207);
  badge.scale.set(1, 1, 0.42);
  const button = kit.add(new THREE.SphereGeometry(0.026, 12, 8), trim);
  button.position.y = 0.194;
  button.scale.y = 0.52;

  return kit.finish();
}

// Xà phòng Romano (steam_kettle): a lavender soap bar with bubbles and rising steam. Right shoulder.
function buildSteamSoap(): MountedModel {
  const kit = createKit();
  const soapMat = kit.phys({ color: 0xcfc9ff, roughness: 0.25, clearcoat: 0.7, clearcoatRoughness: 0.25 });
  const stampMat = kit.phys({ color: 0xece9ff, roughness: 0.3, clearcoat: 0.5 });
  const bubbleMat = kit.phys({ color: 0xf2f0ff, roughness: 0.04, iridescence: 1, transparent: true, opacity: 0.5 });
  const puffMat = kit.std({ color: 0xffffff, roughness: 1, transparent: true, opacity: 0.32, depthWrite: false });

  const bar = kit.group(kit.object, 0, 0.05, 0);
  bar.rotation.set(-0.2, -0.5, 0.15);
  const body = new THREE.ExtrudeGeometry(roundedRect(0.15, 0.09, 0.03), {
    depth: 0.05, bevelThickness: 0.012, bevelSize: 0.012, bevelSegments: 3, curveSegments: 10,
  });
  body.center();
  kit.add(body, soapMat, bar);
  // Embossed stamp on the front face (front face sits at depth/2 + bevelThickness = 0.037).
  const stamp = new THREE.ExtrudeGeometry(roundedRect(0.09, 0.045, 0.015), { depth: 0.004, bevelEnabled: false });
  kit.add(stamp, stampMat, bar).position.z = 0.037;

  const bubbleGeometry = new THREE.SphereGeometry(1, 16, 12);
  const bubbles = [[-0.05, 0.135, 0.02, 0.022], [0.035, 0.17, -0.01, 0.015], [0.075, 0.13, 0.03, 0.018]]
    .map(([x, y, z, radius], i) => {
      const mesh = kit.add(bubbleGeometry, bubbleMat);
      mesh.position.set(x, y, z);
      mesh.scale.setScalar(radius);
      mesh.castShadow = false;
      return { mesh, y, phase: i * 2.1 };
    });
  const puffGeometry = new THREE.SphereGeometry(1, 12, 8);
  const puffs = [0, 1, 2].map((i) => {
    const mesh = kit.add(puffGeometry, puffMat);
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    return { mesh, x: (i - 1) * 0.035, offset: i / 3 };
  });

  return kit.finish((_dt, elapsed) => {
    for (const bubble of bubbles) bubble.mesh.position.y = bubble.y + Math.sin(elapsed * 1.6 + bubble.phase) * 0.012;
    // Each puff swells and fades out of existence as it rises, then restarts.
    for (const puff of puffs) {
      const t = (elapsed * 0.45 + puff.offset) % 1;
      puff.mesh.position.set(puff.x + Math.sin(t * 6 + puff.offset * 9) * 0.01, 0.12 + t * 0.12, 0);
      puff.mesh.scale.setScalar(0.004 + Math.sin(t * Math.PI) * 0.022);
    }
  });
}

// Bút Dạ Đen (black_marker): a marker stuck nib-down into the left shoulder, tilted outward.
function buildBlackMarker(): MountedModel {
  const kit = createKit();
  const body = kit.phys({ color: 0x15141f, roughness: 0.3, clearcoat: 0.6, clearcoatRoughness: 0.2 });
  const cap = kit.phys({ color: 0x1d1a4a, roughness: 0.25, clearcoat: 1, clearcoatRoughness: 0.15 });
  const label = kit.std({ color: 0xf4f2ff, roughness: 0.6 });
  const metal = kit.std({ color: 0xc9ccd6, roughness: 0.3, metalness: 0.9 });
  const nib = kit.std({ color: 0x2b2b33, roughness: 0.5 });

  const pen = kit.group(kit.object, 0, 0, 0);
  pen.rotation.z = 0.45;
  kit.add(spike(0.017, 0.006, 0.035, 14), nib, pen);
  kit.add(new THREE.CylinderGeometry(0.0175, 0.0175, 0.085, 16), body, pen).position.y = 0.0775;
  kit.add(new THREE.CylinderGeometry(0.0182, 0.0182, 0.028, 16), label, pen).position.y = 0.085;
  kit.add(new THREE.CylinderGeometry(0.0172, 0.0172, 0.09, 16), body, pen).position.y = 0.165;
  kit.add(new THREE.CylinderGeometry(0.0195, 0.0195, 0.075, 16), cap, pen).position.y = 0.2475;
  kit.add(new THREE.SphereGeometry(0.0195, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), cap, pen).position.y = 0.285;
  kit.add(new THREE.BoxGeometry(0.004, 0.065, 0.007), metal, pen).position.set(-0.0215, 0.25, 0);
  kit.add(new THREE.BoxGeometry(0.006, 0.008, 0.007), metal, pen).position.set(-0.0195, 0.2175, 0);

  return kit.finish();
}

function createHalftoneTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 160;
  const g = canvas.getContext('2d');
  if (!g) return null;
  g.fillStyle = '#fbfaff';
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.fillStyle = '#2b2466';
  const step = 10;
  // Staggered rows give the classic 45° screentone; dots grow toward the bottom.
  for (let y = 0, row = 0; y < canvas.height + step; y += step / 2, row++) {
    for (let x = (row % 2) * (step / 2); x < canvas.width + step; x += step) {
      g.beginPath();
      g.arc(x, y, 0.8 + 3.6 * Math.min(1, y / canvas.height), 0, Math.PI * 2);
      g.fill();
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

// Tấm Lưới Manga (manga_sheet): a gently curled screentone sheet taped over the right shoulder.
function buildMangaSheet(): MountedModel {
  const kit = createKit();
  const texture = createHalftoneTexture();
  if (texture) kit.ownTexture(texture);
  const paper = kit.std({
    color: texture ? 0xffffff : 0xdcd8ff, map: texture, roughness: 0.9, side: THREE.DoubleSide,
  });
  const backing = kit.std({ color: 0xf1ecdc, roughness: 0.9, side: THREE.DoubleSide });
  const tape = kit.std({ color: 0xf2e6a0, roughness: 0.6, transparent: true, opacity: 0.85 });

  const sheet = kit.group(kit.object, 0.02, 0.14, 0);
  sheet.rotation.set(-0.15, -0.35, 0.2);
  const curl = (geometry: THREE.PlaneGeometry) => {
    const position = geometry.attributes.position;
    for (let i = 0; i < position.count; i++) position.setZ(i, 0.022 * (position.getX(i) / 0.1) ** 2 - 0.011);
    geometry.computeVertexNormals();
    return geometry;
  };
  kit.add(curl(new THREE.PlaneGeometry(0.2, 0.26, 10, 4)), paper, sheet);
  const back = kit.add(curl(new THREE.PlaneGeometry(0.2, 0.26, 10, 4)), backing, sheet);
  back.position.set(0.012, -0.008, -0.006);
  back.rotation.z = -0.04;
  kit.add(new THREE.BoxGeometry(0.07, 0.025, 0.004), tape, sheet).position.set(0, 0.125, 0.014);

  return kit.finish();
}

// Viên Gạch Mosaic (mosaic_tile): a framed 3x3 tile badge on the left shoulder whose tiles bounce.
function buildMosaicTile(): MountedModel {
  const kit = createKit();
  const plate = kit.std({ color: 0x1d1a4a, roughness: 0.5, metalness: 0.2 });
  const frame = kit.std({ color: 0xffd46a, roughness: 0.3, metalness: 0.65 });
  const palette = [0xd52e80, 0xff6fa9, 0x7a67e8, 0x39c2d7, 0xffc94a, 0x5a4fd8]
    .map((color) => kit.std({ color, roughness: 0.4 }));

  const badge = kit.group(kit.object, 0, 0.11, 0);
  badge.rotation.y = -0.7;
  kit.add(new THREE.BoxGeometry(0.17, 0.17, 0.012), plate, badge);
  for (const side of [-1, 1]) {
    kit.add(new THREE.BoxGeometry(0.178, 0.008, 0.016), frame, badge).position.y = side * 0.086;
    kit.add(new THREE.BoxGeometry(0.008, 0.17, 0.016), frame, badge).position.x = side * 0.086;
  }

  const tileGeometry = new THREE.BoxGeometry(0.042, 0.042, 1);
  const tiles: { mesh: THREE.Mesh; height: number; phase: number }[] = [];
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 3; col++) {
      const mesh = kit.add(tileGeometry, palette[(row * 3 + col * 2) % palette.length]!, badge);
      const height = 0.012 + ((row * 5 + col * 3) % 4) * 0.008;
      mesh.position.set((col - 1) * 0.05, (row - 1) * 0.05, 0.006 + height / 2);
      mesh.scale.z = height;
      tiles.push({ mesh, height, phase: (row * 3 + col) * 0.9 });
    }
  }

  return kit.finish((_dt, elapsed) => {
    for (const tile of tiles) {
      const h = tile.height * (1 + 0.4 * Math.sin(elapsed * 2.5 + tile.phase));
      tile.mesh.scale.z = h;
      tile.mesh.position.z = 0.006 + h / 2;
    }
  });
}

// Quạt Cuồng Phong (wind_fan): an open folding fan that flutters. The grip is the origin.
function buildWindFan(): MountedModel {
  const kit = createKit();
  const paperA = kit.std({ color: 0xb8e7ff, roughness: 0.8, side: THREE.DoubleSide });
  const paperB = kit.std({ color: 0xe8f7ff, roughness: 0.8, side: THREE.DoubleSide });
  const rib = kit.std({ color: 0x087fb3, roughness: 0.5 });
  const wood = kit.std({ color: 0x5b3a1e, roughness: 0.6 });

  const radius = 0.17;
  const span = 2.2;
  const panels = 6;
  const start = Math.PI / 2 - span / 2;
  const fan = kit.group(kit.object, 0, 0.03, 0);
  for (let i = 0; i < panels; i++) {
    const panel = new THREE.RingGeometry(0.03, radius, 10, 1, start + (span * i) / panels, span / panels);
    kit.add(panel, i % 2 ? paperB : paperA, fan);
  }
  kit.add(new THREE.RingGeometry(radius - 0.012, radius, 36, 1, start, span), rib, fan).position.z = 0.001;
  for (let i = 0; i <= panels; i++) {
    const guard = i === 0 || i === panels;
    const length = radius + (guard ? 0.012 : 0);
    const geometry = new THREE.BoxGeometry(guard ? 0.011 : 0.005, length, guard ? 0.008 : 0.005);
    geometry.translate(0, length / 2, 0);
    kit.add(geometry, guard ? wood : rib, fan).rotation.z = -span / 2 + (span * i) / panels;
  }
  kit.add(new THREE.SphereGeometry(0.014, 12, 8), wood, fan);
  kit.add(new THREE.CylinderGeometry(0.009, 0.011, 0.1, 10), wood).position.y = -0.02;

  return kit.finish((_dt, elapsed) => {
    fan.rotation.z = Math.sin(elapsed * 2.8) * 0.08;
  });
}

// Búa Tạ (shock_hammer): a sledgehammer. The origin is the grip.
function buildSledgehammer(): MountedModel {
  const kit = createKit();
  const wood = kit.std({ color: 0x7a4a24, roughness: 0.65 });
  const wrap = kit.std({ color: 0x2a1a10, roughness: 0.8 });
  const steel = kit.std({ color: 0x9aa0aa, roughness: 0.35, metalness: 0.8 });
  const accent = kit.std({ color: 0xb4610a, roughness: 0.4, metalness: 0.5 });

  kit.add(new THREE.CylinderGeometry(0.011, 0.013, 0.36, 12), wood).position.y = 0.12;
  kit.add(new THREE.CylinderGeometry(0.0145, 0.0145, 0.1, 12), wrap);
  kit.add(new THREE.SphereGeometry(0.016, 12, 8), wrap).position.y = -0.055;

  // Head: a steel block with bevelled ends and orange bands, axis along X.
  const head = kit.group(kit.object, 0, 0.32, 0);
  kit.add(new THREE.CylinderGeometry(0.02, 0.02, 0.02, 12), wrap, head).position.y = -0.025;
  const block = new THREE.CylinderGeometry(0.04, 0.04, 0.15, 20);
  block.rotateZ(Math.PI / 2);
  kit.add(block, steel, head);
  for (const side of [-1, 1]) {
    const band = new THREE.CylinderGeometry(0.0425, 0.0425, 0.014, 20);
    band.rotateZ(Math.PI / 2);
    kit.add(band, accent, head).position.x = side * 0.057;
    // Chamfered end face: full radius toward the body, narrowing outward.
    const cap = new THREE.CylinderGeometry(0.04, 0.032, 0.014, 20);
    cap.rotateZ((Math.PI / 2) * side);
    kit.add(cap, steel, head).position.x = side * 0.082;
  }

  return kit.finish();
}

// Bùa Gương (mirror_charm): a bronze-mirror pendant with a tassel, swinging from a chain at the neck.
function buildMirrorCharm(): MountedModel {
  const kit = createKit();
  const gold = kit.std({ color: 0xffd46a, roughness: 0.25, metalness: 0.7 });
  const frame = kit.std({ color: 0x9333ea, roughness: 0.25, metalness: 0.7 });
  // Modest metalness: a fully metallic mirror renders near-black in a scene without an environment map.
  const glass = kit.std({ color: 0xe9d5ff, roughness: 0.1, metalness: 0.35, emissive: 0x7c3aed, emissiveIntensity: 0.3 });
  const gem = kit.std({ color: 0xc084fc, roughness: 0.15, emissive: 0x9333ea, emissiveIntensity: 0.5 });
  const silk = kit.std({ color: 0x7c3aed, roughness: 0.7 });

  kit.add(flatRing(0.12, 0.004, 6, 40), gold);

  const swing = kit.group(kit.object, 0, 0, 0.12);
  kit.add(new THREE.TorusGeometry(0.012, 0.003, 6, 16), gold, swing).position.y = -0.012;
  const charm = kit.group(swing, 0, -0.075, 0);
  kit.add(new THREE.TorusGeometry(0.046, 0.008, 10, 36), frame, charm);
  const disc = new THREE.CylinderGeometry(0.042, 0.042, 0.008, 36);
  disc.rotateX(Math.PI / 2);
  kit.add(disc, glass, charm);
  kit.add(new THREE.OctahedronGeometry(0.014), gem, charm).position.y = 0.058;
  const stud = new THREE.SphereGeometry(0.005, 8, 6);
  for (let i = 0; i < 8; i++) {
    const angle = (i * Math.PI) / 4;
    kit.add(stud, gold, charm).position.set(Math.sin(angle) * 0.046, Math.cos(angle) * 0.046, 0.007);
  }
  // Tassel
  kit.add(new THREE.SphereGeometry(0.008, 8, 6), gold, charm).position.y = -0.056;
  const strand = new THREE.CylinderGeometry(0.0025, 0.0025, 0.05, 6);
  for (const x of [-0.006, 0, 0.006]) kit.add(strand, silk, charm).position.set(x, -0.088, 0);

  return kit.finish((_dt, elapsed) => {
    swing.rotation.x = Math.sin(elapsed * 2.2) * 0.07;
    swing.rotation.z = Math.cos(elapsed * 1.7) * 0.03;
  });
}

// Nón Lá (bamboo_hat): a woven conical hat with a pink chin strap.
function buildBambooHat(): MountedModel {
  const kit = createKit();
  const straw = kit.std({ color: 0xe8cc88, roughness: 0.85, side: THREE.DoubleSide });
  const weave = kit.std({ color: 0xb48a46, roughness: 0.8 });
  const strap = kit.std({ color: 0xd9456f, roughness: 0.55 });

  // The brim is lowered so it intersects the head instead of floating above it.
  const hat = kit.group(kit.object, 0, -0.07, 0);
  const profile = [[0.36, 0], [0.31, 0.04], [0.235, 0.09], [0.16, 0.145], [0.085, 0.2], [0, 0.255]] as const;
  kit.add(lathe(profile, 40), straw, hat);
  for (const [radius, y] of profile.slice(0, 5)) kit.add(flatRing(radius, 0.003, 4, 40), weave, hat).position.y = y + 0.002;
  kit.add(flatRing(0.36, 0.007, 8, 40), weave, hat);

  const curve = new THREE.CatmullRomCurve3([
    [-0.25, 0, 0.02], [-0.2, -0.14, 0.1], [-0.1, -0.26, 0.17], [0, -0.29, 0.18],
    [0.1, -0.26, 0.17], [0.2, -0.14, 0.1], [0.25, 0, 0.02],
  ].map(([x, y, z]) => new THREE.Vector3(x, y, z)));
  kit.add(new THREE.TubeGeometry(curve, 40, 0.006, 6), strap, hat);
  const knot = kit.add(new THREE.SphereGeometry(0.014, 10, 8), strap, hat);
  knot.position.set(-0.25, 0, 0.02);
  kit.add(new THREE.SphereGeometry(0.014, 10, 8), strap, hat).position.set(0.25, 0, 0.02);

  return kit.finish();
}

// Mặt Nạ Cáo (fox_mask): a white kitsune half-mask with red markings, worn on the face.
function buildFoxMask(): MountedModel {
  type P2 = [number, number];
  const kit = createKit();

  // ---------- Materials ----------
  const shellMat = kit.phys({
    color: 0xffffff, vertexColors: true, roughness: 0.32,
    clearcoat: 0.7, clearcoatRoughness: 0.25, side: THREE.DoubleSide,
  });
  const white = kit.phys({ color: 0xfff4ea, roughness: 0.32, clearcoat: 0.7, clearcoatRoughness: 0.25, side: THREE.DoubleSide });
  const paintParams = { roughness: 0.5, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 };
  const red = kit.std({ color: 0xc9241c, ...paintParams });
  const lining = kit.std({ color: 0xe0473d, ...paintParams });
  const ink = kit.std({ color: 0x1b1420, ...paintParams, roughness: 0.4 });
  const dark = kit.std({ color: 0x120c16, roughness: 0.6 });
  const cordRed = kit.std({ color: 0xb81d1a, roughness: 0.7 });
  const tasselRed = kit.std({ color: 0xc42a22, roughness: 0.85, side: THREE.DoubleSide });
  const gold = kit.std({ color: 0xffd46a, roughness: 0.3, metalness: 0.7 });

  // ---------- Surface height field ----------
  const sink = 0.045;
  const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
  const smooth = (a: number, b: number, v: number) => {
    const t = clamp01((v - a) / (b - a));
    return t * t * (3 - 2 * t);
  };
  const g2 = (dx: number, sx: number, dy: number, sy: number) => Math.exp(-((dx / sx) ** 2) - ((dy / sy) ** 2));

  // Height of the mask surface above the anchor at (x, y).
  const surf = (x: number, y: number) => {
    const ax = Math.abs(x);
    const nx = x / 0.215;
    const ny = (y - 0.02) / 0.3;
    const base = 0.11 * Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny)) - sink;
    // Snout ridge: starts between the eyes, narrows and juts forward toward the chin.
    const t = smooth(0.06, -0.135, y);
    const w = 0.07 - 0.04 * t;
    const snout = 0.07 * Math.pow(t, 1.4) * Math.exp(-((x / w) ** 2));
    const brow = 0.008 * g2(ax - 0.075, 0.045, y - 0.07, 0.022);
    const socket = -0.006 * g2(ax - 0.075, 0.035, y - 0.035, 0.02);
    const cheek = 0.01 * g2(ax - 0.13, 0.045, y + 0.04, 0.05);
    return base + snout + brow + socket + cheek;
  };

  // ---------- Eye holes (slanted ellipses) ----------
  const EYE_X = 0.072, EYE_Y = 0.035, EYE_A = 0.034, EYE_B = 0.012, EYE_ROT = 0.3;
  const eyeE = (x: number, y: number, side: number) => {
    const dx = x - side * EYE_X, dy = y - EYE_Y;
    const c = Math.cos(side * EYE_ROT), s = Math.sin(side * EYE_ROT);
    const lx = dx * c + dy * s, ly = -dx * s + dy * c;
    return (lx / EYE_A) ** 2 + (ly / EYE_B) ** 2;
  };
  const inEye = (x: number, y: number) => eyeE(x, y, -1) < 0.999 || eyeE(x, y, 1) < 0.999;

  // ---------- Mask outline (CCW: top -> left -> chin -> right) ----------
  const half: P2[] = [
    [0.06, 0.195], [0.115, 0.175], [0.16, 0.135], [0.19, 0.08], [0.2, 0.02],
    [0.19, -0.03], [0.16, -0.07], [0.11, -0.095], [0.06, -0.115], [0.025, -0.135],
  ];
  const ctrl: P2[] = [
    [0, 0.2],
    ...half.map(([x, y]) => [-x, y] as P2),
    [0, -0.142],
    ...half.slice().reverse(),
  ];
  const SEG = 160, RING = 48;
  const outline = new THREE.CatmullRomCurve3(
    ctrl.map(([x, y]) => new THREE.Vector3(x, y, 0)), true, 'centripetal',
  ).getSpacedPoints(SEG).slice(0, SEG);

  // ---------- Shell mesh: fan grid with eye holes snapped to the ellipse ----------
  const xy: number[] = [0, 0];
  for (let j = 1; j <= RING; j++) {
    const u = j / RING;
    for (let i = 0; i < SEG; i++) {
      let x = outline[i].x * u, y = outline[i].y * u;
      for (const side of [-1, 1]) {
        const e = eyeE(x, y, side);
        if (e < 1 && e > 0.15) {
          const k = 1 / Math.sqrt(e);
          x = side * EYE_X + (x - side * EYE_X) * k;
          y = EYE_Y + (y - EYE_Y) * k;
        }
      }
      xy.push(x, y);
    }
  }
  const vid = (j: number, i: number) => (j === 0 ? 0 : 1 + (j - 1) * SEG + (i % SEG));
  const index: number[] = [];
  const tri = (a: number, b: number, c: number) => {
    const cx = (xy[a * 2] + xy[b * 2] + xy[c * 2]) / 3;
    const cy = (xy[a * 2 + 1] + xy[b * 2 + 1] + xy[c * 2 + 1]) / 3;
    if (!inEye(cx, cy)) index.push(a, b, c);
  };
  for (let i = 0; i < SEG; i++) tri(0, vid(1, i), vid(1, i + 1));
  for (let j = 1; j < RING; j++) {
    for (let i = 0; i < SEG; i++) {
      const a = vid(j, i), b = vid(j, i + 1), c = vid(j + 1, i + 1), d = vid(j + 1, i);
      tri(a, d, c);
      tri(a, c, b);
    }
  }

  const cream = new THREE.Color(0xfff4ea);
  const blush = new THREE.Color(0xf2a49a);
  const tmp = new THREE.Color();
  const positions: number[] = [];
  const colors: number[] = [];
  for (let v = 0; v < xy.length / 2; v++) {
    const x = xy[v * 2], y = xy[v * 2 + 1], ax = Math.abs(x);
    positions.push(x, y, surf(x, y));
    const b = Math.min(0.75,
      0.6 * g2(ax - 0.08, 0.055, y - 0.035, 0.03) +
      0.3 * g2(ax - 0.13, 0.05, y + 0.04, 0.05));
    tmp.copy(cream).lerp(blush, b);
    colors.push(tmp.r, tmp.g, tmp.b);
  }
  const shellGeo = new THREE.BufferGeometry();
  shellGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  shellGeo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  shellGeo.setIndex(index);
  shellGeo.computeVertexNormals();
  kit.add(shellGeo, shellMat);

  // Rolled rim around the outline, so the mask reads as having thickness.
  const rimPts = outline
    .filter((_, i) => i % 4 === 0)
    .map((p) => new THREE.Vector3(p.x, p.y, surf(p.x, p.y)));
  kit.add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(rimPts, true, 'centripetal'), 200, 0.0045, 8, true), white);

  // ---------- Painted brush strokes that hug the surface ----------
  const brush = (t: number) => Math.min(1, t * 5) * Math.pow(1 - t, 0.7);
  const leaf = (t: number) => Math.pow(Math.sin(Math.PI * t), 0.7);
  const flame = (t: number) => Math.pow(Math.sin(Math.PI * Math.pow(t, 0.6)), 0.8);
  const stroke = (pts: P2[], width: number, profile: (t: number) => number, mat = red, lift = 0.0016) => {
    const curve = new THREE.SplineCurve(pts.map(([x, y]) => new THREE.Vector2(x, y)));
    const K = 32;
    const pos: number[] = [];
    const idx: number[] = [];
    for (let k = 0; k <= K; k++) {
      const t = k / K;
      const p = curve.getPoint(t);
      const tan = curve.getTangent(t);
      const hw = width * 0.5 * profile(t);
      for (const s of [-1, 1]) {
        const x = p.x - tan.y * hw * s;
        const y = p.y + tan.x * hw * s;
        pos.push(x, y, surf(x, y) + lift);
      }
    }
    for (let k = 0; k < K; k++) {
      const a = 2 * k, b = a + 1, c = a + 2, d = a + 3;
      idx.push(a, c, d, a, d, b);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    return kit.add(g, mat);
  };
  const mirror = (pts: P2[], side: number) => pts.map(([x, y]) => [x * side, y] as P2);

  // Forehead flame + jewel.
  stroke([[0, 0.072], [0, 0.12], [0, 0.178]], 0.026, flame);
  const jewel = kit.add(new THREE.SphereGeometry(0.008, 12, 8), gold);
  jewel.scale.z = 0.6;
  jewel.position.set(0, 0.058, surf(0, 0.058) + 0.003);

  for (const side of [-1, 1]) {
    // Side forehead flames.
    stroke(mirror([[0.022, 0.118], [0.03, 0.145], [0.042, 0.17]], side), 0.012, flame);
    // Brow swoosh sweeping up toward the ear.
    stroke(mirror([[0.032, 0.06], [0.07, 0.074], [0.11, 0.098], [0.138, 0.135]], side), 0.017, brush);
    // Eyeliner flick from the outer corner.
    stroke(mirror([[0.098, 0.043], [0.122, 0.056], [0.148, 0.078]], side), 0.009, brush);
    // Lower-lid accent.
    stroke(mirror([[0.045, 0.015], [0.075, 0.015], [0.104, 0.03]], side), 0.006, leaf);
    // Curved cheek whiskers.
    stroke(mirror([[0.065, -0.02], [0.11, -0.012], [0.16, 0.0]], side), 0.008, brush);
    stroke(mirror([[0.07, -0.042], [0.115, -0.042], [0.165, -0.04]], side), 0.008, brush);
    stroke(mirror([[0.07, -0.064], [0.1, -0.07], [0.13, -0.08]], side), 0.007, brush);
    // Mouth line along the snout.
    stroke(mirror([[0.008, -0.122], [0.03, -0.11], [0.05, -0.094]], side), 0.005, brush);

    // Eye rim (ink liner around the hole) and dark backing behind it.
    const c = Math.cos(side * EYE_ROT), s = Math.sin(side * EYE_ROT);
    const cx = side * EYE_X, cy = EYE_Y;
    const rim: THREE.Vector3[] = [];
    for (let k = 0; k < 48; k++) {
      const a = (k / 48) * Math.PI * 2;
      const lx = EYE_A * Math.cos(a), ly = EYE_B * Math.sin(a);
      const x = cx + lx * c - ly * s, y = cy + lx * s + ly * c;
      rim.push(new THREE.Vector3(x, y, surf(x, y) + 0.0015));
    }
    kit.add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(rim, true), 64, 0.0032, 6, true), ink);
    const backing = kit.add(new THREE.CircleGeometry(1, 32), dark);
    backing.scale.set(EYE_A * 1.3, EYE_B * 1.9, 1);
    backing.position.set(cx, cy, surf(cx, cy) - 0.012);
    backing.rotation.set(0, side * 0.3, side * EYE_ROT);
  }

  // ---------- Ears: bevelled, cupped, leaning outward, with red lining ----------
  const earShape = (w: number, h: number, lean: number) => {
    const sh = new THREE.Shape();
    sh.moveTo(-w, 0);
    sh.quadraticCurveTo(-w * 0.9, h * 0.6, lean, h);
    sh.quadraticCurveTo(w * 1.05, h * 0.55, w, 0);
    sh.quadraticCurveTo(0, -w * 0.25, -w, 0);
    return sh;
  };
  const bend = (g: THREE.BufferGeometry) => {
    const p = g.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i);
      p.setZ(i, p.getZ(i) + 2.2 * x * x - 0.3 * y * y);
    }
    g.computeVertexNormals();
    return g;
  };
  const earOuter = new THREE.ExtrudeGeometry(earShape(0.055, 0.15, 0.02), {
    depth: 0.01, bevelEnabled: true, bevelThickness: 0.004, bevelSize: 0.004, bevelSegments: 3, curveSegments: 16,
  });
  earOuter.translate(0, 0, -0.005);
  bend(earOuter);
  const earInner = new THREE.ShapeGeometry(earShape(0.032, 0.105, 0.014), 16);
  earInner.translate(0, 0.014, 0.0095);
  bend(earInner);

  for (const side of [-1, 1]) {
    const ex = side * 0.098, ey = 0.15;
    const ear = kit.group(kit.object, ex, ey, surf(ex, ey) - 0.02);
    ear.scale.x = side; // mirror the outward lean for the left ear
    ear.rotation.set(-0.25, side * 0.35, -side * 0.22);
    kit.add(earOuter, white, ear);
    kit.add(earInner, lining, ear);
  }

  // ---------- Nose tip ----------
  const nose = kit.add(new THREE.SphereGeometry(1, 16, 12), dark);
  nose.scale.set(0.02, 0.013, 0.014);
  nose.position.set(0, -0.128, surf(0, -0.128) + 0.004);

  // ---------- Side cords + tassel on the left ----------
  let leftKnot = new THREE.Vector3();
  for (const side of [-1, 1]) {
    const kx = side * 0.197, ky = 0.03;
    const knot = new THREE.Vector3(kx, ky, surf(kx, ky));
    if (side < 0) leftKnot = knot;
    const ring = kit.add(new THREE.TorusGeometry(0.009, 0.003, 6, 16), cordRed);
    ring.position.copy(knot);
    ring.rotation.y = Math.PI / 2;
    const tie = new THREE.CatmullRomCurve3([
      knot.clone(),
      new THREE.Vector3(side * 0.212, ky, knot.z - 0.03),
      new THREE.Vector3(side * 0.215, ky + 0.005, -0.09),
      new THREE.Vector3(side * 0.2, ky + 0.01, -0.15),
    ]);
    kit.add(new THREE.TubeGeometry(tie, 24, 0.0028, 6, false), cordRed);
  }

  const tassel = kit.group(kit.object, leftKnot.x, leftKnot.y, leftKnot.z);
  const hang = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(-0.006, -0.03, 0.004),
    new THREE.Vector3(0, -0.055, 0),
  ]);
  kit.add(new THREE.TubeGeometry(hang, 16, 0.0025, 6, false), cordRed, tassel);
  kit.add(new THREE.SphereGeometry(0.009, 12, 10), gold, tassel).position.set(0, -0.06, 0);
  kit.add(new THREE.CylinderGeometry(0.0068, 0.0072, 0.008, 12), gold, tassel).position.set(0, -0.073, 0);
  kit.add(new THREE.CylinderGeometry(0.0065, 0.012, 0.045, 14, 1, true), tasselRed, tassel).position.set(0, -0.0995, 0);

  return kit.finish();
}

// Sừng Rồng (dragon_horns): a pair of tapered pearl horns on jade collars.
function buildDragonHorns(): MountedModel {
  const kit = createKit();
  const pearl = kit.phys({ color: 0xf5ead0, roughness: 0.3, clearcoat: 0.8, clearcoatRoughness: 0.2 });
  const jade = kit.phys({ color: 0x15946d, roughness: 0.25, clearcoat: 0.9 });
  const gold = kit.std({ color: 0xffd46a, roughness: 0.3, metalness: 0.65 });

  const tubular = 28;
  const radial = 12;
  for (const side of [-1, 1]) {
    const curve = new THREE.CatmullRomCurve3([
      [0, 0, 0], [0.025, 0.07, -0.01], [0.06, 0.13, -0.045], [0.115, 0.17, -0.1], [0.185, 0.18, -0.16],
    ].map(([x, y, z]) => new THREE.Vector3(x * side, y, z)));
    const horn = new THREE.TubeGeometry(curve, tubular, 0.03, radial, false);
    // Taper each ring toward its curve point so the horn ends in a point.
    const position = horn.attributes.position;
    for (let i = 0; i <= tubular; i++) {
      const center = curve.getPointAt(i / tubular);
      const k = 1 - 0.92 * (i / tubular) ** 1.1;
      for (let j = 0; j <= radial; j++) {
        const index = i * (radial + 1) + j;
        position.setXYZ(
          index,
          center.x + (position.getX(index) - center.x) * k,
          center.y + (position.getY(index) - center.y) * k,
          center.z + (position.getZ(index) - center.z) * k,
        );
      }
    }
    position.needsUpdate = true;
    const hornMesh = kit.add(horn, pearl);
    hornMesh.position.set(side * 0.085, 0.0, 0.02);

    const collar = kit.add(new THREE.CylinderGeometry(0.038, 0.044, 0.035, 16), jade);
    collar.position.set(side * 0.085, 0.004, 0.02);
    kit.add(flatRing(0.04, 0.006, 6, 20), gold).position.set(side * 0.085, 0.022, 0.02);
  }

  return kit.finish();
}

// Bút Lông Mực (ink_brush): a calligraphy brush. The grip is the origin, bristles point along +Y.
function buildInkBrush(): MountedModel {
  const kit = createKit();
  const lacquer = kit.phys({ color: 0x5a1d16, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.12 });
  const gold = kit.std({ color: 0xffd46a, roughness: 0.28, metalness: 0.7 });
  const bristle = kit.std({ color: 0x1a1424, roughness: 0.75 });
  const root = kit.std({ color: 0xe9e1d0, roughness: 0.8 });

  kit.add(new THREE.CylinderGeometry(0.011, 0.014, 0.3, 14), lacquer).position.y = 0.03;
  kit.add(new THREE.SphereGeometry(0.017, 12, 8), gold).position.y = -0.125;
  kit.add(new THREE.CylinderGeometry(0.0145, 0.0145, 0.012, 14), gold).position.y = 0.06;
  kit.add(new THREE.CylinderGeometry(0.0135, 0.0125, 0.03, 14), gold).position.y = 0.2;
  kit.add(spike(0.0115, 0.0115, 0.02, 14), root).position.y = 0.21;
  const tip = lathe([[0, 0], [0.0115, 0.002], [0.0145, 0.025], [0.0135, 0.055], [0.009, 0.085], [0.0035, 0.108], [0, 0.12]], 14);
  kit.add(tip, bristle).position.y = 0.225;

  return kit.finish();
}

// Cài Áo Hoa Sen (lotus_pin): a pink lotus on a leaf pad, pinned to the left shoulder.
function buildLotusPin(): MountedModel {
  const kit = createKit();
  const leaf = kit.std({ color: 0x2e8b57, roughness: 0.6 });
  const gold = kit.std({ color: 0xffd46a, roughness: 0.3, metalness: 0.5 });
  const rings = [
    { count: 8, tilt: 1.05, length: 0.115, width: 0.036, offset: 0, color: 0xffc9de },
    { count: 6, tilt: 0.68, length: 0.1, width: 0.034, offset: 0.4, color: 0xff93bc },
    { count: 5, tilt: 0.32, length: 0.078, width: 0.03, offset: 0.2, color: 0xf0538f },
  ].map((ring) => ({ ...ring, material: kit.std({ color: ring.color, roughness: 0.55 }) }));

  const flower = kit.group(kit.object, 0, 0.03, 0);
  flower.rotation.z = 0.2;
  kit.add(new THREE.CylinderGeometry(0.13, 0.115, 0.008, 24), leaf, flower).position.y = -0.012;

  const petalGeometry = new THREE.SphereGeometry(1, 14, 10);
  for (const { count, tilt, length, width, offset, material } of rings) {
    for (let i = 0; i < count; i++) {
      const pivot = kit.group(flower);
      pivot.rotation.y = ((i + offset) / count) * Math.PI * 2;
      const lean = kit.group(pivot);
      lean.rotation.x = tilt;
      const petal = kit.add(petalGeometry, material, lean);
      petal.scale.set(width, length / 2, 0.011);
      petal.position.y = length / 2;
    }
  }

  kit.add(new THREE.SphereGeometry(0.02, 12, 8), gold, flower).position.y = 0.045;
  const stamen = new THREE.SphereGeometry(0.006, 8, 6);
  for (let i = 0; i < 8; i++) {
    const angle = (i * Math.PI) / 4;
    kit.add(stamen, gold, flower).position.set(Math.cos(angle) * 0.03, 0.05, Math.sin(angle) * 0.03);
  }

  return kit.finish((_dt, elapsed) => {
    flower.rotation.z = 0.2 + Math.sin(elapsed * 1.4) * 0.04;
    flower.rotation.x = Math.cos(elapsed * 1.1) * 0.03;
  });
}

export const MANNEQUIN_MODELS = {
  amberCap: buildAmberCap,
  steamSoap: buildSteamSoap,
  blackMarker: buildBlackMarker,
  mangaSheet: buildMangaSheet,
  mosaicTile: buildMosaicTile,
  windFan: buildWindFan,
  sledgehammer: buildSledgehammer,
  mirrorCharm: buildMirrorCharm,
  bambooHat: buildBambooHat,
  foxMask: buildFoxMask,
  dragonHorns: buildDragonHorns,
  inkBrush: buildInkBrush,
  lotusPin: buildLotusPin,
} satisfies Record<MannequinModel, () => MountedModel>;