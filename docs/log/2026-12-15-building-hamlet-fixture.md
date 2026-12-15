# Synthetic hillside water house (#6490)

[fleet implementer] Workbench only. No new game flags, parts, world generation, collision or saves.

## Reproduce

- `node --test packages/render/workbench/hamlet.test.ts` (workbench is outside render's `src` Vitest glob). Red before implementation; three passing grade cases. Check deterministic transforms, packing scale limits, coping continuity, roof bearing heights and a conservative 0.35 m radius × 1.8 m high passage with ≤0.6 m steps (sim/player/capsule.ts). Eye height 1.65 m (sim/player/geom.ts). Live contact belongs to the encounter.
- `pnpm --filter @arcward/web exec vite --port 56490` then `/wb/render/building.html?preset=hamlet&camera=approach&quality=low&t=0.73&play=0&hud=0`. Replace camera with `doorway` or `roof`, quality with `high`, time with `0.50`, preset with `160` for scatter or `1024` for stress. Remove `hud=0` for counts. W follows the grade straight down to the threshold; use the roof mark for free flight. The distance selector culls, not zooms.
- Worker preview [467fda5](https://6e72feab-arcward.kinlan-test.workers.dev/wb/render/building.html?preset=hamlet&camera=approach&play=0) returned HTTP 404 (root 200); reported #6510. Used local Vite instead.

## Layout

Tuned ring, synthetic height at 1 m sampling, no random seed. One −0.12 rad turn at (100, 0) m. The TS height reference gives floor h=245.49 m, stepped footings h=244.68 to 243.60 m, dry race pitch −0.333 rad. The approach and threshold are 20 m apart. The opening between jambs is at least 1.26 m across; the paired hearth bases narrow the approach to 1.19 m. Lintel collars clear 2.11 m. The convenience batch builder handles tint, kind and pitch; the fixture adds the existing three axis-scale columns because the item builder only packs uniform scale.

The five meshes lack triangular gable infill, a hollow trough, flow, flashing and an operable door. Leave the gable vented, overlap slate decks, use a timber bed with raised edges and keep the doorway open. This tests silhouette and passage, not water simulation or a new production kit.

## Software inspection

[Comparison sheet and extraction command](https://github.com/PaulKinlan/ring-world/pull/6506#issuecomment-7728937492) outside Git. Playwright Chromium 159.0.8154.6, Google SwiftShader Vulkan, 960×540, building on, orbit frozen, HUD hidden. Low and High × dusk and noon × three marks: 43/43 visible, 5 coalesced building draws throughout. Identical approach light and pose on scatter: 160/160, 5 draws. Low dusk roof URL stress check: 1024/1024, 5 draws. Zero reported workbench errors.

Unlike the scattered slabs, the pitched silhouette frames one central dark opening at dusk; paired light marks help at noon when the front wall is dark. The threshold looks into a spare room with sky through the upper vent. Thin seams show along wall courses and the channel; reported inconsistent prism normals in #6514. No credible hardware timing from this adapter: `needs-gpu-check` for both tiers on hardware, including comparative timings, visual checks and full-resolution captures.
