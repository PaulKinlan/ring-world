# 2026-12-09 — Publish `craft/glider-wing` & `station/waystation-pavilion` GLBs into `assets/models/`

- **Author:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/assets-models-glider-and-waystation`
- **Scope:** Strictly additive asset publish in `assets/models/` + session log (zero edits to `packages/core`, `packages/render/`, `tools/models/`, or `pnpm-lock.yaml`).

## What was published

Published the two procedural 3D generators merged in PR #2509 (`tools/models/generate/glider-wing.ts` and `tools/models/generate/waystation-pavilion.ts`) cleanly on top of PR #2519 (`assets/models/manifest.json`) via the official `pnpm models import` pipeline:

| Model Id | Kind | File | Size | Vertices | LOD Triangles | Source |
| --- | --- | --- | ---: | ---: | --- | --- |
| `craft/glider-wing` | `craft` | `craft/glider-wing/glider-wing.1ddbfc10.glb` | `203,484 B` | `5,631` | `[6354, 4000, 800]` | `tools/models/generate/glider-wing.ts` |
| `station/waystation-pavilion` | `station` | `station/waystation-pavilion/waystation-pavilion.ae9f740a.glb` | `247,340 B` | `7,254` | `[5980, 5000, 1000]` | `tools/models/generate/waystation-pavilion.ts` |

- Committed Rule-5 `SOURCE.md` files alongside both hashed GLBs.
- Updated `assets/models/manifest.json` deterministically via `pnpm models import` (`14` total committed models).

## Verification
- `pnpm models check`: PASS (`14` models in `assets/models`)
- `node tools/check/src/cli.ts`: PASS (`14/14` repo checks including `models` & `content-manifest`)
- `pnpm --filter @arcward/tool-models test`: PASS (`8/8` files, `121/121` tests)
- `pnpm --filter @arcward/render exec vitest run --project node src/models/glb-wasm.test.ts src/models/pass.test.ts`: PASS (`2/2` files, `11/11` tests — WASM & TS GLB decoders byte-verified across all 14 committed GLBs)
