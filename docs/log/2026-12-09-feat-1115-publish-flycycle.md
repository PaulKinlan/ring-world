# 2026-12-09 — `assets-models-publish` (PR 2/2: publish `craft/flycycle`, closes `#1115`)

**Tool / Model:** Antigravity (Gemini 4 Neon)  
**Task:** `docs/tasks/assets-models-publish.md` (Wave 16, M2)  
**Issue:** #1115 (`Closes #1115` — PR 2/2 now that upstream `#1126` `assets-model-flycycle` merged on `main`)  
**Branch:** `antigravity/feat-1115-publish-flycycle`

## What changed

Ran `pnpm models import tools/models/generate/flycycle.ts --export buildFlycycleModel --id craft/flycycle --kind craft --licence "Arcward procedural"` and updated `assets/models/manifest.json`:

| Model ID | Kind | Runtime file | Bytes | Vertices | LOD triangles (0 / 1 / 2) | Materials |
| --- | --- | --- | ---: | ---: | --- | --- |
| `craft/flycycle` | `craft` | `craft/flycycle/flycycle.1e1e3804.glb` | 317,116 | 8,483 | 13,892 / 4,000 / 800 | `primary`, `secondary`, `accent`, `metal`, `trim`, `glass` |

- **Total published models:** `10` (`craft/flycycle`, `craft/personal-ship`, plus 4 ruin pieces × 2 seeds: `arch`, `plinth`, `tower`, `wall` for seeds `1` and `9`).
- **Total `.glb` payload:** `2,111,264 B` (`2.013 MiB`); total `assets/models/` directory: `2,126,513 B` (`2.028 MiB`) vs `< 4 MiB` task budget (**1.97× under budget**).
- `assets/models/craft/flycycle/SOURCE.md` records `Id`, `Kind`, `Source`, `Licence`, `Materials`, `File`, and exact `Command` (AGENTS.md Rule 5).

## Verification

- `pnpm models check`: PASS (`10 models`)
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden`)
- `pnpm --filter @arcward/tool-models test`: **6/6 files, 107/107 tests PASS** (`4.08 s`)
- `pnpm --filter @arcward/tool-check test`: **7/7 files, 47/47 tests PASS** (`425 ms`)
- `pnpm --filter @arcward/web exec vitest run --project node src/models/ dev/models.test.ts`: **3/3 files, 15/15 tests PASS** (`1.99 s`)
- Runtime decode check via `@arcward/render` `readModelGlb(...)`: **10/10 `.glb` files decoded cleanly** (`craft/flycycle`: `101,796 B` positions, `33,932 B` oct normals, `33,932 B` UVs, `33,932 B` masks, `112,152 B` uint16 indices, 3 LODs).
- `pnpm --filter @arcward/render exec vitest run --project node src/models/`: re-verified after `#2333` (`ModelStore` LOD cross-fade streaming test fix) merged onto `main`.
