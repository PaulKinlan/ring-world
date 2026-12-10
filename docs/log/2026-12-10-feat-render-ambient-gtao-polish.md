# 2026-12-10 — Core Ambient GTAO M2/M3/M6 Polish (`packages/render/src/ambient/**`)

- **Agent / Model:** Antigravity (`gemini-4-neon`), swarm worker `bank-lip`
- **Branch:** `antigravity/feat-render-ambient-gtao-polish`
- **Scope:** Strictly `packages/render/src/ambient/{gtao.wgsl,resources.ts,pass.ts,gtao.test.ts,pass.browser.test.ts}` + this session log (zero edits to `packages/core`, `packages/render/src/index.ts`, any other pass, prior logs, or `pnpm-lock.yaml`).

## What changed
1. **100% `pow()`-free GTAO WGSL & `NaN`-safe packing (`gtao.wgsl`, `pass.ts`):**
   - Replaced `pow(max(rawAo, 1e-6), max(cfg.grading.x, 0.01))` with `exp2(log2(max(rawAo, 1e-6)) * max(cfg.grading.x, 0.01))`.
   - Hardened `packAoDepth`, `fsBlitAmbient`, and `csPackR8` (`loadAoScalar` + 4-lane fast path) against `NaN` via explicit `select(1.0, v, v == v)` clamping to `[0.0, 1.0]`.
2. **Prebuilt `GTAO_SHADER_F16_WGSL`, race-free `usingF16`, & tracked async pipelines (`pass.ts`):**
   - Exported prebuilt `GTAO_SHADER_F16_WGSL = buildGtaoShaderWgsl(true)` alongside `GTAO_SHADER_WGSL` so `init()` performs zero runtime string replacement.
   - Added race-free `get usingF16(): boolean` (committed strictly after both `gen !== this.#initGen` guards, reset to `false` in `destroy()`).
   - Added `pendingSpecializedPipelineCount` and `waitForPendingPipelines()` (settled in `finally` and reset in `destroy()`).
3. **WCAG `reducedMotion` temporal rotation freeze & blit viewport safety (`pass.ts`):**
   - Added `AmbientPassOptions` (`{ reducedMotion?: boolean }`), `get reducedMotion()`, and `setReducedMotion(reduced)` freezing the temporal R2 noise index (`controls.z`) at `0` under `prefers-reduced-motion` and resetting history on toggle.
   - Applied 5-arg `applySharedColorViewport(rpass, halfW, halfH, externalAmbientTex?.width ?? halfW, externalAmbientTex?.height ?? halfH)` inside the `r8unorm` fallback blit render pass (nested `try / finally`).
4. **Safe numeric WebGPU bitflags (`pass.ts`, `resources.ts`):**
   - Replaced every bare `GPUShaderStage.*`, `GPUBufferUsage.*`, and `GPUTextureUsage.*` global in `pass.ts` and `resources.ts` with safe numeric bitflag fallbacks (`GPU_STAGE_*`, `GPU_BUF_*`, `GPU_TEX_*`), enabling Node/SSR tests without global WebGPU enum stubs.

## Verification
- `./node_modules/.bin/biome check packages/render/src/ambient/`: **14 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/ambient/` + `src/frame/passes.test.ts`): **5/5 files, 30/30 PASS (`877 ms`)**
- Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/ambient/pass.browser.test.ts src/ambient/wiring.browser.test.ts`): **2/2 files, 11/11 PASS (`2.73 s`, `flat-plane warm encode CPU = 0.009 ms`, `footAo = 0.737`, `openAo = 1.000`, `behindEdgeAo = 1.000`, `usingF16 === true`, `waitForPendingPipelines() -> 0`, `0`-byte `reducedMotion` steady-state freeze, `0` GPU validation errors across full Prepass + Ambient + Terrain + Trees + GroundCover wiring)**.
