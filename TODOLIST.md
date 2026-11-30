# Tower of Lang Son · Future 3D & Progression TODO List

## Completed Foundation (Inventory + Modular 2D/3D Hooks)
- [x] Discord-authenticated Inventory persistence in PostgreSQL (`users` + `user_inventory`) and `InMemoryUserRepository`, exposed via `GET /api/inventory` and `POST /api/inventory/equip` (guests locked to defaults).
- [x] `sakuga-censor` web component (`/sakuga-vfx/censor.js`) integrated into `SakugaCensorField` and `SakugaInput` (`peek="none"` during match ink targeting).
- [x] Target-only Ink visual override (`inkStyleId` carried on victim `PlayerState` and `'ink'` `SceneEffectEvent`).
- [x] Grab visual override (`equippedGrabId` carried on `PlayerState`, `GrabBeatdownInfo.styleId`, and `'grab'` / `'grabKnock'` `SceneEffectEvent.styleId`).
- [x] Modularized 2D VFX registries (`/src/vfx/inkEffects2d.tsx`, `/src/vfx/grabEffects2d.ts`) and 3D animation registries (`/src/scene/animations/inkAnimations3d.ts`, `/src/scene/animations/grabAnimations3d.ts`).

---

## Pending Bespoke 3D Animations per Cosmetic Item

### Ink 3D Overrides (`/src/scene/animations/inkAnimations3d.ts`)
Each item currently shares the modular balloon throw + impact tint pipeline with its `projectileHex` and `overlayTintHex`. Add custom 3D projectile/impact geometry inside `onImpact` / projectile factories:
- [ ] **`ink_steam` (`ink-steam-cloud`)**: Replace balloon mesh with soft cel-shaded steam puff spheres billowing and orbiting around the victim's head/torso while `inkRemaining > 0`.
- [ ] **`ink_bar` (`ink-censor-slam`)**: Spawn a sleek matte-black 3D censor bar slab that flips across the screen and slams horizontally in front of the victim's eyes/visor.
- [ ] **`ink_tone` (`ink-manga-tone`)**: Add halftone manga screentone quad decals and angled electric spark arcs around the victim upon impact.
- [ ] **`ink_mosaic` (`ink-mosaic-cubes`)**: Burst into orbiting pixel/voxel mosaic cubes swirling around the victim's head box until the ink timer expires.

### Grab 3D Overrides (`/src/scene/animations/grabAnimations3d.ts`)
Each item currently routes through `Grab3dAnimationPreset` cadence, Sakuga FX (`sakugaLightHit`/`sakugaHeavyHit`), and `customBeatdownHook`:
- [ ] **`grab_cyclone` (`grab-cyclone-spin`)**: Implement 360° tornado spin torso/leg choreography in `customBeatdownHook` plus ribbon wind-slash trails circling the target.
- [ ] **`grab_slam` (`grab-meteor-slam`)**: Implement high leap arc (`pose.bodyPos.y`) followed by a two-handed overhead meteor slam and expanding 3D stair shockwave ring.
- [ ] **`grab_phantom` (`grab-phantom-dash`)**: Spawn 2–3 translucent ghost afterimage meshes teleporting behind/beside the victim between hits.

---

## Future Shop / Progression Extensions
- [ ] Award cosmetic tokens or milestone unlocks after Ranked/Public matches instead of unlocking the full starter catalog immediately.
- [x] Add equippable cosmetic sync verification badge and Inventory trigger inside `LobbyPanel` climber cards.
