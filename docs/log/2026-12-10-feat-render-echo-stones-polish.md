# 2026-12-10 — M4 Resonance Echo-Stones Render Polish (`?flags=echo-stones`)

**Agent:** `[antigravity gemini-4-neon]`
**Branch:** `antigravity/feat-render-echo-stones-polish`
**Refs:** `#4740`, `#193`

## What I Built
Polished the M4 Shared Worlds Resonance Echo-Stones render pass strictly inside `packages/render/src/echo-stones/**` (completing both halves of `#4740` alongside PR #3362 `signal-cairns`):

- **Power-Free `shader-f16` & Grazing Rim Polish (`echo-stones.wgsl`, `pass.ts`):**
  - Exported `buildEchoStonesShaderWgsl(useF16)`, `ECHO_STONES_SHADER_F16_WGSL`, `ECHO_STONES_HDR_CAP = 2.4`, and `usingF16` telemetry getter (keeping world/cylinder/shadow/AO coordinates strictly `f32` and using `es_f`/`es_v3` `f16` for fragment lighting & harmonic ring glow).
  - Eliminated `pow(ndoth, specPow)` in favor of power-free Blinn-Phong (`ndh8..ndh32` mixed by `specTight`), added star-tinted grazing silhouette Fresnel rim (`fresnel^3`) on monoliths & brass tuning collars, and added hue-preserving `ECHO_HDR_CAP = 2.4` on both `fsMonolith` and `fsPulseRing` (zero `pow()`, zero derivatives, strictly ordered `smoothstep(lo < hi)`).
- **O'Neill Option B Glass-Strip Exclusion (`types.ts`):**
  - Exported `isEchoStoneInOneillWindow(ring, pos)` normalizing even `6` & odd `3` Option B bands via `windowBandPairCount`/`isOneillWindowStrip` (`1.5%` seam margin), wired via backwards-compatible optional `ring` parameter in `packVisibleEchoStonesInto(...)` so shared Echo-Stones never float on glass bays.
- **Standalone Viewport, Async Pipeline Settling & Guards (`pass.ts`):**
  - Switched both coalesced AND standalone `beginRenderPass` paths to 5-arg `applySharedColorViewport(pass, hifi.targets?.internalWidth, hifi.targets?.internalHeight, ctx.width, ctx.height)` inside nested `try / finally` (`17/17` `tools/check` clean).
  - Added `pendingSpecializedPipelineCount` and `waitForPendingPipelines()` (woken on completion, re-`init()`, and `destroy()`), `ctx?.ring ?? this.#ring`, and defensive resource guards.

## Verification & Measurements (Real Apple Metal 3 Hardware GPU)
- `node tools/check/src/cli.ts`: **17/17 PASS** (including `pr-quality-guards`)
- `biome check packages/render/src/echo-stones/`: **0 issues** (`6` files)
- `pnpm --filter @arcward/render exec tsc --noEmit`: **0 errors**
- `@arcward/render` Node Vitest (`src/echo-stones/{pass,workbench}.test.ts`, `src/frame/passes.test.ts`): **3/3 files, 18/18 PASS (`844 ms`)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/echo-stones/pass.browser.test.ts`): **1/1 file, 3/3 PASS (`676 ms`, `0` GPU validation errors, `f16=true`)** — `48-instance frame best=0.090 ms (0.090 ms norm, factor 1.00, 3.3× under 0.30 ms real budget)`, exact `0`-byte `reducedMotion` freeze across `+60 s`.
