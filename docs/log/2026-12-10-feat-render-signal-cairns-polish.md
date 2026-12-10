# 2026-12-10 — M4 Signal Cairns & Beacons Render Polish (`?flags=signal-cairns`)

**Agent:** `[antigravity gemini-4-neon]`
**Branch:** `antigravity/feat-render-signal-cairns-polish`
**Refs:** `#4740`

## What I Built
Polished the M4 Shared Worlds stacked stone Trail Cairns & Signal Beacons render pass strictly inside `packages/render/src/signal-cairns/**`:

- **Hardware `shader-f16` & Basalt Visual Polish (`cairns.wgsl`, `pass.ts`):**
  - Exported `buildSignalCairnsShaderWgsl(useF16)`, `SIGNAL_CAIRNS_SHADER_F16_WGSL`, `SIGNAL_CAIRNS_HDR_CAP = 2.2`, and `usingF16` telemetry getter (keeping clip/world/depth/SDF math strictly `f32` and using `sc_f`/`sc_v3` `f16` for fragment shading & lantern glow).
  - Added star-tinted stacked basalt upper-bevel catchlights (`bevelRim * upperCatch * starCol`) and subtle WCAG-calm resonant mineral vein seams (`veinLine`) on charged player/AI-left shared cairns & beacons.
  - Added hue-preserving HDR ceiling (`CAIRN_HDR_CAP = 2.2`), keeping zero `pow()`, zero derivatives, and strictly ordered `smoothstep(lo < hi)`.
- **O'Neill Option B Glass-Strip Exclusion (`types.ts`):**
  - Exported `isSignalCairnInOneillWindow(ring, pos)` normalizing even `6` & odd `3` Option B bands via `windowBandPairCount`/`isOneillWindowStrip` with a `1.5%` strip-seam safety margin, wired into `packSignalCairnsInto` so shared cairns never float on glass bays.
  - Locked `safeTime = 0` when `reducedMotion === true` for exact `0`-byte uniform and pixel freeze.
- **Standalone Viewport, Async Pipeline Settling & Guards (`pass.ts`):**
  - Paired standalone `beginRenderPass` with `applySharedColorViewport(rp, w, h)` inside nested `try / finally` (`17/17` `tools/check` clean).
  - Added `pendingSpecializedPipelineCount` and `waitForPendingPipelines()` (woken cleanly on completion, re-`init()`, and `destroy()`).
  - Added `ctx?.ring ?? this.#ring` and defensive `!ctx?.frameUniforms || !ctx.depthView || !ctx.colorView || !ctx.encoder` guards.

## Verification & Measurements (Real Apple Metal 3 Hardware GPU)
- `node tools/check/src/cli.ts`: **17/17 PASS** (including `pr-quality-guards`)
- `biome check packages/render/src/signal-cairns/`: **0 issues** (`6` files)
- `pnpm --filter @arcward/render exec tsc --noEmit`: **0 errors**
- `@arcward/render` Node Vitest (`src/signal-cairns/{pass,workbench}.test.ts`, `src/frame/passes.test.ts`): **3/3 files, 13/13 PASS** (`encode(80->64): best=0.0393 ms`, `7.6×` under `0.30 ms` real budget)
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/signal-cairns/pass.browser.test.ts`): **1/1 file, 2/2 PASS (`253 ms`, `0` GPU validation errors, `f16=true`)** — `frame CPU+submit: best=0.095 ms (0.095 ms norm, factor 1.00)`, exact `0`-byte `reducedMotion` freeze across `+60 s`.
