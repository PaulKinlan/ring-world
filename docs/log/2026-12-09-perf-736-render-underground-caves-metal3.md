# 2026-12-09 — Metal 3 audit, optimization, and hardening for `UndergroundCavesPass` (`#736`)

- **Tool & model:** `[antigravity hydrogen-l-tf-high]`
- **Branch:** `antigravity/perf-736-render-underground-caves-metal3` (from `origin/main` at `c39ca2b1`)
- **Ref:** `Refs #736`
- **Conflict guard:** Zero edits to `pass.browser.test.ts`, `index.ts`, `public.ts`, `packages/core`, `pnpm-lock.yaml`, or `.github/workflows`.

## Findings & changes made

1. **Metal 3 shader audit (`packages/render/src/underground-caves/underground-caves.wgsl`)**
   - Baseline `UndergroundCavesPass` already coalesces into depthless `sharedColorPass`, skips above-ground frames with zero draw calls, and runs near the Apple Metal 3 tile clear/store floor (`~0.025–0.042 ms` single draw, `~1.0–1.5 µs` marginal shader cost per 320-instance draw in 16× multi-draw runs).
   - Ablation on Metal 3 showed that removing the coarse vertex-stage `textureLoad(depthTex, ...)` cull regresses occluded `2560x1440` `16x` by **`+49.29%`** (`0.0320 -> 0.0477 ms`), and replacing `return vec4<f32>(0.0)` with `discard;` regresses `open_1440p_16x` by `+0.74%` (`0.0560 -> 0.0564 ms`). Both were intentionally preserved.
   - Reusing `centerClip + frame.viewProj * vec4(worldOffset, 0.0)` introduced edge ULP shifts (`litChan=2177..5738`), so the original `frame.viewProj * vec4(rel + worldOffset, 1.0)` expression was kept for strict bit-exactness.
   - Hoisted `absRelZ >= maxRelZ` (`boxZ * 0.49`) and `dist2 <= 0.25 || dist2 >= maxDist * maxDist` (`maxDist = boxXY * 0.48`) early returns before `sqrt(dist2)` and `smoothstep`, preserving **strict `0` ULP bit-exactness** (`litChan=0`).
2. **Defensive guards (`packages/render/src/underground-caves/pass.ts`)**
   - Guarded `setRing()` against nullish/non-object/array `ring` inputs.
   - Guarded `encode()` against missing `ctx?.view`, missing `frameUniforms`/`depthView`/`colorView`/`encoder`, and non-finite/zero viewport dimensions (before `writeBuffer` / `createBindGroup` / `beginRenderPass`).
   - Added `typeof ... === 'number' && Number.isFinite(...)` checks on `UndergroundCavesDebugOverride` fields so non-finite overrides fall back cleanly to terrain/pass state.
   - Reset `lastInstanceCount = 0` and `lastCoalesced = false` inside `destroy()`.
3. **Config scratch guards (`packages/render/src/underground-caves/config.ts`)**
   - Guarded nullish `out` targets in `computeCaveWrapInto()` and `computeCaveGlowStateInto()`, and nullish/undersized `out` buffers (`out.length < CAVE_GLOW_UNIFORM_FLOATS`) in `packCaveGlowUniforms()`.
4. **Tests (`packages/render/src/underground-caves/{pass,config}.test.ts`)**
   - Added unit tests covering the WGSL early-out guards, `destroy()` stat resets, nullish `ctx`/`ring`/buffer guards, zero/NaN viewport suppression, and non-finite override fallbacks.

## Apple Metal 3 measurements (`--headless`, WebGPU timestamp queries)

Measured via rotated interleaved multi-draw pass (`12` frames × `6` reps = `72` samples per variant, `A_main` = `origin/main`, `B_branch` = workspace WGSL, `A2_dup_ctrl` = duplicate `origin/main` control) plus `rgba16float` readback parity:

| Scene | Resolution | `A_main` med (p10) ms | `B_branch` med (p10) ms | `A2_dup_ctrl` med (p10) ms | Parity (`litPx` / total) |
| --- | --- | --- | --- | --- | --- |
| `open_1080p_1x` | `1920x1080` | `0.0253` (`0.0248`) | `0.0276` (`0.0248`) | `0.0276` (`0.0248`) | `2,073,600 / 2,073,600`, **`litChan=0`** (`0` ULP) |
| `open_1440p_1x` | `2560x1440` | `0.0420` (`0.0380`) | `0.0421` (`0.0381`) | `0.0420` (`0.0380`) | `3,686,400 / 3,686,400`, **`litChan=0`** (`0` ULP) |
| `open_1440p_16x` | `2560x1440` | `0.0656` (`0.0612`) | `0.0680` (`0.0613`) | `0.0652` (`0.0612`) | `3,686,400 / 3,686,400`, **`litChan=0`** (`0` ULP) |
| `occluded_1440p_1x` | `2560x1440` | `0.0532` (`0.0469`) | `0.0533` (`0.0469`) | `0.0532` (`0.0470`) | `3,686,400 / 3,686,400`, **`litChan=0`** (`0` ULP) |

- Note: In `ablate-caves.mts` (`50` samples, `16x` multi-draw), `B_early` measured `0.0555` vs `A_orig` `0.0560 ms` (`-0.89%`, `litChan=0`). In `verify-caves.mts`, `p10` (`0.0248` / `0.0381` / `0.0613` / `0.0469 ms`) matched `A_main` (`0.0248` / `0.0380` / `0.0612` / `0.0469 ms`) inside normal Metal 3 DVFS variance. `0` uncaptured GPU errors.

## Browser GPU test (Apple Metal 3, post-final-code-edit)

- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/underground-caves/pass.browser.test.ts`: `1/1` file, `3/3` tests passed (`400ms`, total `1.74s`; warm frame CPU `0.150 ms`, budget `0.5 ms`).
