# 2026-12-09 — `assets-models-publish` (PR 2/2: publish `craft/flycycle`)

- **Agent:** `[antigravity hydrogen-l-tf-high]`
- **Task:** `docs/tasks/assets-models-publish.md` (Wave 16, M2)
- **Issue:** `Closes #1115` (PR 2/2, completing `assets-models-publish` now that `#1126` `assets-model-flycycle` merged)
- **Branch:** `antigravity/feat-1115-assets-models-publish-flycycle`

## What changed

Ran `pnpm models import tools/models/generate/flycycle.ts --id craft/flycycle --kind craft --licence "Arcward procedural" --export buildFlycycleModel` and `pnpm models check`:

- `assets/models/craft/flycycle/flycycle.1e1e3804.glb` (`317,116 B`, `8,483` vertices, bounds `[-0.7968, 0, -1.5] .. [0.7968, 1.1008, 1.5]`, `radius = 1.7530 m`)
  - LOD 0: `41,676` indices (`13,892` tris, `maxDistanceM = 60`)
  - LOD 1: `12,000` indices (`4,000` tris, `maxDistanceM = 220`)
  - LOD 2: `2,400` indices (`800` tris, `maxDistanceM = 700`)
  - Materials: `primary, secondary, accent, metal, trim, glass`
- `assets/models/craft/flycycle/SOURCE.md` recording `Id`, `Kind`, `Source`, `Licence`, `Materials`, `File`, and `Command` (AGENTS.md Rule 5).
- `assets/models/manifest.json` updated deterministically with `10` published models (`craft/flycycle`, `craft/personal-ship`, `ruin/{arch,plinth,tower,wall}-{1,9}`), total `.glb` payload `2,111,264 B` (`2.01 MiB`), total `assets/models/` directory `2,140 KiB` (`2.09 MiB`) vs `< 4 MiB` task budget.

## Verification

- `pnpm models check` — passed (`10 models in .../assets/models`).
- `node tools/check/src/cli.ts` — passed (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden`).
- `pnpm --filter @arcward/tool-check test` — passed (`7/7` files, `47/47` tests).
- `pnpm --filter @arcward/tool-models test` — passed (`6/6` files, `107/107` tests).
- `pnpm --filter @arcward/render exec tsc --noEmit` — passed (`0` errors).
- `pnpm exec biome check .` — passed (`2506` files, `0` errors).
- `pnpm --filter @arcward/web build` — passed (`831 ms`).
- `pnpm --filter @arcward/render exec vitest run --project node src/models/` — `7/8` files passed (`53/54` tests); `src/models/pass.test.ts:436` failed (`expected 2 to be 1`) because adding `craft/flycycle` places it at `manifest.models[0]` with `radius = 1.7530 m`, whose projected diameter at `x = 20 m` (`144.4 px`) sits inside the `[139.3, 183.8] px` LOD `0↔1` cross-fade band and emits `drawsLit = 2`. Prepared separate blocker fix branch `antigravity/fix-render-models-pass-test-crossfade` passing `{ lodBandOctaves: 0 }` in that `ModelStore` streaming test.
