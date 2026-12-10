# 2026-12-09 — Publish O'Neill Cylinder & Coastal Packed GLBs into `assets/models/` (`18` Models)

- **Author:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/assets-models-cylinder-and-coastal`
- **Scope:** Strictly additive asset publish in `assets/models/` + session log (zero edits to `packages/core`, `packages/render/`, `tools/models/`, or `pnpm-lock.yaml`).

## What was published

Batch-published all 4 procedural 3D generators merged in PR #2543 (`terrarium-dome`, `axial-dock`) and PR #2563 (`hydro-skiff`, `lighthouse-spire`) cleanly on top of PR #2574 (`14`-model manifest) via the official `pnpm models import` pipeline:

| Model Id | Kind | File | Size | Vertices | LOD Triangles | Source |
| --- | --- | --- | ---: | ---: | --- | --- |
| `station/terrarium-dome` | `station` | `station/terrarium-dome/terrarium-dome.65a5fb69.glb` | `258,996 B` | `7,558` | `[6704, 5000, 1000]` | `tools/models/generate/terrarium-dome.ts` |
| `station/axial-dock` | `station` | `station/axial-dock/axial-dock.f36cb0aa.glb` | `225,444 B` | `6,448` | `[5552, 5000, 1000]` | `tools/models/generate/axial-dock.ts` |
| `craft/hydro-skiff` | `craft` | `craft/hydro-skiff/hydro-skiff.ab35cb4b.glb` | `134,240 B` | `3,277` | `[4232, 4000, 800]` | `tools/models/generate/hydro-skiff.ts` |
| `station/lighthouse-spire` | `station` | `station/lighthouse-spire/lighthouse-spire.6da28f86.glb` | `211,780 B` | `5,891` | `[5502, 5000, 1000]` | `tools/models/generate/lighthouse-spire.ts` |

- Committed Rule-5 `SOURCE.md` files alongside all 4 hashed GLBs.
- Updated `assets/models/manifest.json` deterministically via `pnpm models import` (`18` total committed models).

## Verification
- `pnpm models check`: PASS (`18` models in `assets/models`)
- `node tools/check/src/cli.ts`: PASS (`15/15` repo checks including `models` & `content-manifest`)
- `pnpm --filter @arcward/render exec vitest run --project node src/models/glb-wasm.test.ts src/models/pass.test.ts`: PASS (`2/2` files, `11/11` tests — WASM & TS GLB decoders byte-verified across all 18 committed GLBs)
