# 2026-12-10 — Celestial Sky Delighters Render Pass Polish (`?flags=sky-delighters`, `packages/render/src/sky-delighters/**`)

- **Agent / Model:** `antigravity gemini-4-neon` (`@terrain-fix`)
- **Branch:** `antigravity/feat-render-sky-delighters-polish`
- **Scope (`5` files):**
  - `packages/render/src/sky-delighters/delighters.wgsl`
  - `packages/render/src/sky-delighters/pass.ts`
  - `packages/render/src/sky-delighters/pass.test.ts`
  - `packages/render/src/sky-delighters/pass.browser.test.ts`
  - `docs/log/2026-12-10-feat-render-sky-delighters-polish.md`

## What Changed

1. **Hue-Preserving Finite HDR Radiance Cap (`delighters.wgsl`):**
   - Added `SKY_DELIGHTERS_HDR_CAP = 6.0` and `clampDelighterHdr(rawRgb)` in `f32` at the single exit of `fs()`, blocking `NaN` / `+Inf` fireflies into `rgba16float` Bloom / ACES while staying bit-identical on physical `[0, 6.0]` sister-ring, shooting-star, storm-glow, and diamond-ring corona radiance.
2. **Standalone & Coalesced 5-Arg `applySharedColorViewport` (`pass.ts`):**
   - Replaced manual `!ownPass` viewport setup with standardized 5-arg `applySharedColorViewport(pass, targets?.internalWidth, targets?.internalHeight, ctx.width, ctx.height)` on BOTH standalone and coalesced passes (fixing standalone HiFi-TAA dynamic resolution sub-rect rendering), tightening to the localized `(scX, scY, scW, scH)` scissor rect while keeping zero redundant restore on standalone teardown.
3. **Standardized Pass Surface & Exact `0`-Byte `reducedMotion` Freeze (`pass.ts`):**
   - Exported `SKY_DELIGHTERS_HDR_CAP = 6.0`, `SKY_DELIGHTERS_SHADER_F16_WGSL`, `SkyDelightersPassOptions`, and named `createSkyDelightersPass(options?)`.
   - Added `usingF16` getter (assigned strictly after `#initToken`/`#destroyed` guard, reset to `false` in `destroy()`), `pendingSpecializedPipelineCount` getter, `waitForPendingPipelines()` settling all in-flight async specialized pipelines (or cancelling cleanly on `destroy()`), safe numeric WebGPU bitflags, and pass-level `reducedMotion` freezing animated meteor streaks, arch-storm pulsing, and sky precession bit-exact (`frozenDiffBytes === 0` across `+60 s`).
4. **Unit & Real Apple Metal 3 Chromium WebGPU Coverage (`pass.test.ts`, `pass.browser.test.ts`):**
   - Pinned `SKY_DELIGHTERS_HDR_CAP`, zero `pow()`, strictly ordered numeric `smoothstep(lo < hi)`, `usingF16` lifecycle, `waitForPendingPipelines()`, standalone dynres viewport, and `reducedMotion`.
   - Verified `SKY_DELIGHTERS_SHADER_F16_WGSL` compile, `0` GPU validation errors (`pushErrorScope('validation') === null`), `waitForPendingPipelines()`, and exact `0`-byte `reducedMotion` freeze on real Apple Metal 3.

## Verification

- `pnpm exec biome check packages/render/src/sky-delighters/`: **7 files, 0 issues**
- `pnpm exec tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/sky-delighters/`, `src/sky/lifecycle.test.ts`, `src/frame/passes.test.ts`): **5/5 files, 32/32 PASS (`4.78 s`)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/sky-delighters/pass.browser.test.ts`): **1/1 file, 5/5 PASS (`368 ms`, `0` GPU validation errors; warm frame CPU `0.113 ms`, `f16 = true`, `sw = false`, `frozenDiffBytes = 0`, `draws = 1`)**
