# 2026-12-10 — Lagoon & Reef Underwater Render Passes Hardening (`lagoon-shafts`, `reef-jellyfish`)

**Tool / Model:** Antigravity (`gemini-4-neon`, swarm worker `bank-lip`)  
**Branch:** `antigravity/feat-render-lagoon-reef-underwater-polish`

## What changed

Hardened two shallow-lagoon & coral-reef underwater render passes inside `packages/render/src/`:

1. **`packages/render/src/lagoon-shafts/` (`lagoon-shafts.wgsl`, `placement.ts`, `pass.ts`, `pass.test.ts`):**
   - Replaced per-channel `min(...)` with Metal-3 fast-math-safe ordered finite hue-preserving `clampLagoonShaftsHdr` (`cap / max(peak, 1e-6)`), added `lsSafeF16` / `lsSafeF16Vec3` pre-`f16` sanitization, and switched offscreen VS culls to `vec4<f32>(2.0, 2.0, 0.0, 1.0)` with ordered clip-position finiteness check.
   - Added overflow-safe `wrapLagoonShaftsAbsS` (`TILE_BASE_M`, exact at `ts0 = 5 * 2 ** 1018`, `-0 -> 0`), `lagoonShaftsOneillBandPairCount` (`isCappedCylinder`-guarded, defaulted `'oneill-banded-v1' -> 3`, explicit `bands: 0 -> 0`, open `ends: 'rim' -> 0`), trimmed lowercase `'wrecked'` & generator normalization, and non-finite `camS`/`camU`/`circ` guards.
   - Exported `LAGOON_SHAFTS_SHADER_F16_WGSL`, added `usingF16` alias getter, `#initToken`-guarded `shader-f16 -> f32` compile fallback, relaxed standalone `colorView`/`depthView`/`encoder` checks when `canCoalesce` is true, negative-safe `floorMod(ctx.timeS, 3600)` animation wrap (preserving unwrapped `safeViewTime` for `lightAtInto`), and zero-alloc bit-exact `Uint32Array` upload dedup with `stats.lastUploadedBytes`.
2. **`packages/render/src/reef-jellyfish/` (`reef-jellyfish.wgsl`, `placement.ts`, `pass.ts`, `pass.test.ts`):**
   - Removed bare `normalize(...)` calls in `vsMain` via Metal-3 ordered finite `rjSafeNorm3` (`inverseSqrt`), added `rjSafeF16` / `rjSafeF16Vec3` and `f32` hue-preserving `clampReefJellyfishHdr`, and switched offscreen VS culls to `vec4<f32>(2.0, 2.0, 0.0, 1.0)` with ordered clip-position finiteness check.
   - Added overflow-safe `wrapReefJellyfishAbsS` (`TILE_BASE_M`, exact at `ts0 = 5 * 2 ** 1018`, `-0 -> 0`), `reefJellyfishOneillBandPairCount`, zero-array template `ringCacheKey`, trimmed lowercase `'wrecked'` & generator normalization, and non-finite guards.
   - Exported `REEF_JELLYFISH_SHADER_F16_WGSL`, added `usingF16` getter, `#initToken`-guarded `shader-f16 -> f32` compile fallback + post-`createBuffer` abort/rollback guards, unwrapped `safeTimeS` to `lightAtInto` with `floorMod(safeTimeS, 3600)` animation time, and zero-alloc bit-exact `Uint32Array` upload dedup with `stats.lastUploadedBytes`.

## Verification & Measurements

- `./node_modules/.bin/biome check packages/render/src/{lagoon-shafts,reef-jellyfish}/`: **12 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/lagoon-shafts/ src/reef-jellyfish/ src/frame/passes.test.ts`): **4/4 files, 19/19 PASS**
  - `lagoon-shafts` warm CPU pack: **`0.0042 ms`** (budget `< 0.20 ms`); WASM kernel warm **`0.38 us`** vs TS **`1.29 us`** (`3.40x`)
  - `reef-jellyfish` warm CPU pack: **`0.0352 ms`** (budget `< 0.15 ms`)
- **Real Apple Metal 3 WebGPU** (`vitest run --project chromium-isolated src/lagoon-shafts/pass.browser.test.ts src/reef-jellyfish/pass.browser.test.ts`): **2/2 files, 5/5 PASS**, `0` GPU validation errors
  - `lagoon-shafts` `1080p high` (`f16=true`, `sw=false`, `drawn=64`, `calls=1`): `p50=0.1899 ms`, `p95=0.1934 ms`
  - `reef-jellyfish` `1080p high` (`f16=true`, `sw=false`, `drawn=96`, `calls=1`): `p50=0.1113 ms`, `p95=0.6384 ms`
- `pnpm --filter @arcward/web build`: **PASS (`2,186` modules)**
