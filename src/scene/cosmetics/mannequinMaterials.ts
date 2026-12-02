import * as THREE from 'three';
import type { SurfaceFinish } from '../../config/cosmetics';

type PaintedMaterial = THREE.MeshToonMaterial | THREE.MeshPhysicalMaterial;

export function setMannequinPaint(material: PaintedMaterial, paint: THREE.Texture | null): void {
  // Canvas paint supplies albedo only; it never replaces the surface or its reflections.
  if (material.map === paint) return;
  const needsProgram = Boolean(material.map) !== Boolean(paint);
  material.map = paint;
  if (needsProgram) material.needsUpdate = true;
}

export function createMannequinMaterial(finish: SurfaceFinish, base: THREE.MeshToonMaterial): PaintedMaterial {
  if (finish.kind === 'toon') {
    const material = base.clone();
    material.color.setHex(finish.color);
    return material;
  }

  const { kind: _kind, stone, ...parameters } = finish;
  const material = new THREE.MeshPhysicalMaterial(parameters);
  if (stone) {
    // Sample in mesh space, not paint UVs, so the stone wraps the entire sculpt
    // without a seam and does not swim as the character moves.
    material.customProgramCacheKey = () => 'mannequin-stone-v1';
    material.onBeforeCompile = (shader) => {
      shader.uniforms.stoneDeep = { value: new THREE.Color(stone.deep) };
      shader.uniforms.stoneVein = { value: new THREE.Color(stone.vein) };
      shader.uniforms.stoneScale = { value: stone.scale };
      shader.vertexShader = `varying vec3 vStonePosition;\n${shader.vertexShader}`.replace(
        '#include <begin_vertex>', '#include <begin_vertex>\nvStonePosition = position;',
      );
      shader.fragmentShader = `
        varying vec3 vStonePosition;
        uniform vec3 stoneDeep, stoneVein;
        uniform float stoneScale;

        float stoneHash(vec3 p) {
          p = fract(p * 0.3183099 + vec3(0.13, 0.37, 0.71)) * 17.0;
          return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
        }
        float stoneNoise(vec3 p) {
          vec3 cell = floor(p);
          vec3 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(mix(stoneHash(cell), stoneHash(cell + vec3(1.,0.,0.)), f.x),
                mix(stoneHash(cell + vec3(0.,1.,0.)), stoneHash(cell + vec3(1.,1.,0.)), f.x), f.y),
            mix(mix(stoneHash(cell + vec3(0.,0.,1.)), stoneHash(cell + vec3(1.,0.,1.)), f.x),
                mix(stoneHash(cell + vec3(0.,1.,1.)), stoneHash(cell + vec3(1.,1.,1.)), f.x), f.y), f.z);
        }
      ${shader.fragmentShader}`.replace('#include <map_fragment>', `
        vec3 stonePoint = vStonePosition * stoneScale;
        float cloud = stoneNoise(stonePoint * 0.72);
        float grain = stoneNoise(stonePoint * 2.4 + 8.5);
        float ribbons = abs(sin(dot(stonePoint, vec3(1.1, 0.64, -0.55)) + cloud * 4.2 + grain * 0.72));
        float veins = (1.0 - smoothstep(0.01, 0.36, ribbons)) * smoothstep(0.12, 0.78, grain);
        diffuseColor.rgb = mix(stoneDeep, diffuseColor.rgb, smoothstep(0.10, 0.80, cloud + grain * 0.19));
        diffuseColor.rgb = mix(diffuseColor.rgb, stoneVein, veins * 0.65);
        vec3 unpaintedStone = diffuseColor.rgb;
        #include <map_fragment>
        diffuseColor.rgb = mix(unpaintedStone, diffuseColor.rgb, 0.82);
      `);
    };
  }
  return material;
}