# 2026-12-09 — Task `tools-model-import-cli` (#1112): `pnpm models import`, `pnpm models check`, manifest builder, and CI gate

- **Agent:** `antigravity gemini-4-neon` (`testkit-fix`)
- **Task:** `docs/tasks/tools-model-import-cli.md` (Wave 15, M2)
- **Issue:** `#1112`
- **Branch:** `antigravity/feat-1112-tools-model-import-cli`

## Changes (strictly inside task `owns`)

- `tools/models/src/manifest.ts`:
  - Wired directly to `@arcward/core` (`MODEL_LIMITS`, `MODEL_LOD_COUNT`, `MODEL_MANIFEST_VERSION`, `MODEL_MASK_BYTES`, `DecodedModel`, `ModelEntry`, `ModelManifest`, `SourceMesh`) and `tools/models` (`encodeModelGlb`, `decodeModelGlb`, `bakeMasks`, `buildLods`).
  - `importModel(...)` supports TypeScript/ESM procedural generators (default, named `--export`, auto-detected `build*`, and typed `--arg` parameters) as well as pre-encoded runtime `.glb` files; builds 3 LODs via `buildLods`, bakes AO & edge wear on LOD 0's manifold topology (`bakeMasks(lods[0])`), encodes one shared-vertex 3-LOD runtime `.glb` with content-hashed filename `<slug>.<sha256-8>.glb`, enforces `MODEL_LIMITS` (triangles/LOD, materials, file bytes) with actual vs limit values in error messages, writes `SOURCE.md` (AGENTS.md Rule 5), and rebuilds `manifest.json`.
  - `buildManifestFromDir` & `checkModelsDir` deterministically rebuild `manifest.json` from `assets/models/` folders and fail on drift, missing `SOURCE.md`, hash mismatch, or over-budget models.
- `tools/models/src/cli.ts`:
  - CLI entrypoint for `pnpm models import ...` and `pnpm models check [--dir <path>] [--write]` (`if (import.meta.main)`).
- `tools/models/src/index.ts`:
  - Exports `cli.ts` and `manifest.ts` helpers alongside `glb` and `lod`.
- `package.json`:
  - Added `"models": "node tools/models/src/cli.ts"`.
- `assets/models/README.md` & `assets/models/manifest.json`:
  - Added concise authoring/budget rules and initial empty `{ "version": 1, "models": [] }` manifest.
- `tools/check/src/models.ts`, `tools/check/src/models.test.ts`, `tools/check/src/cli.ts`:
  - Wired `checkModels(root)` into `runAll(root)` so `pnpm check` validates `assets/models/` on every PR and `Main` run (passes cleanly with empty `assets/models/`).
- `tools/models/src/manifest.test.ts`:
  - End-to-end tests using real `encodeModelGlb`, `decodeModelGlb`, `bakeMasks`, `buildLods`, and `checkModels`, including importing the real committed `tools/models/generate/personal-ship.ts` and `tools/models/generate/ruins/index.ts` generators, rejecting over-triangle/over-byte models with actual vs limit numbers, and catching `manifest.json` drift / missing `SOURCE.md`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models`)
- `pnpm models check`: PASS (`0 models in .../assets/models`)
- `pnpm --filter @arcward/tool-models typecheck && lint && test`: PASS
- `pnpm --filter @arcward/tool-check typecheck && lint && test`: PASS
