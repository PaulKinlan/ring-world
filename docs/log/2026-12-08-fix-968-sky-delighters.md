# 2026-12-08 — Fix `sky-delighters` WGSL `pow(<0, 2.0)` NaN hazard, viewport/override guards, and scissor cleanup (#968)

- **Agent:** `[antigravity hydrogen-l-tf-xhigh]`
- **Issue:** `#968` (`found, bug, size-S`), discovered while auditing `packages/render/src/sky-delighters/**` for `#794` (`gpu.sky-delighters` dusk `1.253–1.524 ms` was already coalesced to `0.000 ms` standalone in `#796`).
- **Branch:** `antigravity/fix-968-sky-delighters` (from `origin/main` after `PR #948` `51155c5`)

## Root Cause & Fix

1. **`packages/render/src/sky-delighters/delighters.wgsl`:**
   - `evalCoronaQuad` previously evaluated `exp(-pow((rNorm - 1.08) / max(0.32, pixAng / alpha), 2.0))`, passing a negative base to WGSL `pow()` inside the partial-eclipse solar disc (`rNorm < 1.08`). In WGSL `pow(e1, e2)` is indeterminate for `e1 < 0` (`NaN` on MSL), poisoning additive `rgba16float` HDR pixels before `post`. Replaced with `let limbT = ...; exp(-(limbT * limbT))`.
   - `fs` previously used `in.ray * inverseSqrt(lenRay2)` inside `select(..., ..., lenRay2 > 1e-12)`, which evaluates `0 * +Inf` in the unselected arm when `lenRay2 == 0`; switched to `inverseSqrt(max(lenRay2, 1e-12))`.
2. **`packages/render/src/sky-delighters/pass.ts`:**
   - Guarded `encode()` against `< 1 px` or non-finite `ctx.width`/`ctx.height`, non-finite `view.{yaw,pitch,fovRad}` (`fovRad <= 0`), and non-finite `#skyCamScratch[0..6]` / `[15]` (`inertialAngle`) before frustum setup, trig, or GPU uniform writes (`0` writes, `0` draws).
   - Sanitized `setDebugOverride().nightGain` to finite `[0, 1]` (`0` when non-finite) so `Infinity`/`NaN` cannot leak into sister-ring RGB HDR uniforms.
   - Wrapped `setScissorRect`, draw submission, `setScissorRect(0, 0, fbW, fbH)` restore, and `ownPass.end()` in `try/finally` so a draw error cannot leave clipped scissor state on a coalesced `sharedColorPass` or an unclosed standalone render pass.
3. **Tests (`pass.test.ts`, `pass.browser.test.ts`):**
   - Added 4 TDD unit regression cases (verified failing red before fix: `0x0`/non-finite viewport & camera guards, `nightGain: Infinity` uniform finiteness, `try/finally` scissor restore + `ownPass.end()` on draw throw, `init()` error buffer cleanup, and WGSL shader source check).
   - Added partial-eclipse inner solar limb (`rNorm ~ 0.78 < 1.08`) WebGPU render check verifying all 4 inner quadrants remain lit and free of `NaN` holes.

## Verification

- `pnpm --filter @arcward/render exec vitest run --project node src/sky-delighters/` (pre-fix TDD red): `4 failed | 11 passed (15)` in `pass.test.ts`.
- `pnpm --filter @arcward/render exec vitest run --project node src/sky-delighters/ src/sky/lifecycle.test.ts` (post-fix): `4/4` files, `19/19` tests PASS.
- `pnpm --filter @arcward/render exec vitest run --project node` (post-fix): `89/89` files, `559/559` tests PASS (`3.00 s`).
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/sky-delighters/pass.browser.test.ts src/sky-living-artefact/pass.browser.test.ts src/frame/renderer.browser.test.ts`: `3/3` files, `14/14` tests PASS (`1.64 s`, `sky-delighters` warm frame CPU median `0.090 ms`, `4/4` partial-eclipse inner limb quadrants lit).
- `node tools/check/src/cli.ts`: PASS.
- `pnpm turbo run typecheck lint --affected`: `4/4` tasks PASS (`biome` `337` render files `0` issues).
- `pnpm --filter @arcward/web build`: PASS (`✓ built in 391 ms`).
