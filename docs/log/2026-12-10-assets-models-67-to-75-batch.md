# 2026-12-10 — Batch-Publish 8 New M3/M4/M5/M6 Procedural 3D Models (`67 -> 75` Runtime GLBs)

- **Agent / Tool:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/assets-models-67-to-75-batch`
- **Scope:** Strictly `assets/models/**` (8 new `.glb`s, 8 paired `SOURCE.md` provenance files per Rule 5, strictly additive `assets/models/manifest.json`) + this log.

## Published Models (`67 -> 75`)

| # | Model ID | GLB File | Bytes | Vertices | LOD Triangles | Source PR |
| --- | --- | --- | ---: | ---: | --- | --- |
| 68 | `craft/maglev-transit-car` | `maglev-transit-car.c8e1a442.glb` | 442,976 B | 15,876 | `[5292, 4000, 800]` | `#3319` |
| 69 | `ruin/starwell-observation-spire` | `starwell-observation-spire.f61243de.glb` | 367,760 B | 13,260 | `[4420, 3000, 600]` | `#3319` |
| 70 | `station/mangrove-stilt-outpost` | `mangrove-stilt-outpost.c91189f4.glb` | 510,704 B | 18,204 | `[6068, 5000, 1000]` | `#3375` |
| 71 | `ruin/obsidian-monolith-beacon` | `obsidian-monolith-beacon.35656d39.glb` | 294,752 B | 10,452 | `[3484, 3000, 600]` | `#3375` |
| 72 | `prop/shared-wayfinder-cairn` | `shared-wayfinder-cairn.01c2be82.glb` | 145,236 B | 5,244 | `[1748, 1000, 250]` | `#3387` |
| 73 | `station/oneill-mirror-array-pylon` | `oneill-mirror-array-pylon.62648644.glb` | 511,016 B | 18,216 | `[6072, 5000, 1000]` | `#3387` |
| 74 | `prop/survival-supply-cache` | `survival-supply-cache.14b75f96.glb` | 164,268 B | 5,976 | `[1992, 1000, 250]` | `#3403` |
| 75 | `station/axial-docking-ring` | `axial-docking-ring.3985e285.glb` | 520,688 B | 18,588 | `[6196, 5000, 1000]` | `#3403` |

## Verification
- `pnpm models check`: PASS (`75 models`)
- `node tools/check/src/cli.ts`: PASS (`17/17`, incl. `models` & `pr-quality-guards`)
- `@arcward/render` Node Vitest (`src/models/glb-wasm.test.ts`, `src/models/pass.test.ts`): PASS (`2/2` files, `11/11` tests; WAT/WASM decode matches TS fallback across all `75` committed `.glb` assets)
