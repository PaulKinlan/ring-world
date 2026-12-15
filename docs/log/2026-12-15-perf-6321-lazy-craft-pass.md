# 2026-12-15 — Move dormant CraftPass out of default-passes (`Closes #6321`)

- **Branch:** `antigravity/perf-6321-lazy-craft-pass` (base: `origin/main` `0299f09bf`)
- **Author:** `[antigravity render-post]`
- **Files owned:** `packages/render/src/frame/default-passes.ts`, `packages/render/src/frame/passes-lazy.ts`, `packages/render/src/frame/renderer.ts`, `packages/render/src/frame/passes-lazy.test.ts`, `docs/log/2026-12-15-perf-6321-lazy-craft-pass.md`

## Problem & Changes

`packages/render/src/frame/default-passes.ts` eagerly bundled `../craft/pass.ts` (`CraftPass`, `particles.ts`, `wasm`, `craft.wgsl`) inside `DEFAULT_PASS_MODULES`, while Craft stays dormant on bare `/` until activated (`KeyG`, active sim telemetry, or `?flags=craft`).

- `packages/render/src/frame/default-passes.ts`: removed static `../craft/pass.ts` import and `'craft'` entry (`36 -> 35` bundled default boot passes).
- `packages/render/src/frame/passes-lazy.ts`:
  - Removed `'craft'` from `DEFAULT_BOOT_PASS_IDS` and `'!../craft/pass.ts'` from `OPT_IN_PASS_LOADERS` so `craft` splits into its own lazy chunk via `import.meta.glob`.
  - Extended `LazyEcology` with optional `deferCraft` + `activateCraft()` so worker-mode bare `/` keeps `CRAFT_FLAG` dormant (zero network fetch of the split `craft` pass/WASM chunk) until active craft telemetry arrives.
- `packages/render/src/frame/renderer.ts`:
  - Enables `deferCraft` in worker lazy mode (`isWorker && !opts.passes`), restores `CRAFT_FLAG` inside `setCraftState(state)` when `state.tier !== 'none' || state.mounted` (reconciling passes cleanly even if triggered mid-`#initPasses`), and preserves immediate `CraftPass` mounting when `opts.passes` is supplied explicitly.
- `packages/render/src/frame/passes-lazy.test.ts`:
  - Added `'craft'` to the `DEFAULT_BOOT_PASS_IDS` split-chunk exclusion list and added unit coverage verifying worker-lazy mode keeps `'craft'` unloaded on `'none'` telemetry and dynamically loads + mounts + feeds `CraftPass` upon `'flycycle'` activation.

## Measurements (`pnpm --filter @arcward/web build`)

| Metric | Baseline (`origin/main@0299f09bf`) | After (`#6321`) | Delta |
| --- | ---: | ---: | ---: |
| `default-passes-*.js` raw bytes | `2,471,905 B` (`default-passes-DHmFNsuR.js`) | `2,413,755 B` (`default-passes-DnUHoY5n.js`) | **`-58,150 B` (`-56.8 KiB`)** |
| `default-passes-*.js` gzip bytes | `746,658 B` | `726,115 B` | **`-20,543 B` (`-20.1 KiB`)** |
| Split `craft` pass chunk (`pass-CBmhu31Y.js`) | bundled in `default-passes` | `10,483 B` raw / `4,096 B` gz (+ split `particles`/WASM) | deferred until craft activates |

## Checks

- `pnpm exec biome check --write packages/render/src/frame/` — PASS (`51` files).
- `pnpm --filter @arcward/render exec vitest run --project node src/frame/ src/craft/` — PASS (`22/22` files, `155/155` tests).
- `apps/web/dev/worklet-dist.test.ts`: bumped `jsAssets` ceiling `800 -> 810` (`801` actual after `#6309`'s `800` baseline + `1` lazy `CraftPass` chunk).
- `pnpm --filter @arcward/web exec vitest run dev/worklet-dist.test.ts src/skeleton/bundle-diet.test.ts` — PASS (`2/2` files, `9/9` tests; `jsAssets=801 <= 810`, `bootClosure=68 <= 80`, `preloads=10 <= 10`).
- `CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` — Stage 1 off-GPU check run on final head.
