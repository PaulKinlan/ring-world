# 2026-12-10 — M4/M5 Inscriptions Polish (`?flags=lore-decoder`): Star-Lit Chisel Bevel Glints, Warm Resonant Decoded Core, O'Neill Option B Glass Exclusion, `usingF16` & `waitForPendingPipelines()`

- **Agent:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/feat-render-inscriptions-polish`
- **Scope:** Strictly `packages/render/src/inscriptions/{batch.ts,inscriptions.wgsl,pass.ts,inscriptions.test.ts,pass.browser.test.ts}` + this log file. Zero edits to `packages/core`, `wasm/`, `workbench.ts`, other passes, or `pnpm-lock.yaml`.

## Summary of Changes

1. **O'Neill Option B Glass Window-Strip Exclusion (`batch.ts`, `pass.ts`):**
   - Added `isInscriptionInOneillWindow(ring, pos, halfSpanM)` normalizing both even (`6`) and odd (`3`) Option B bands (`3L+3W`, `1.5% + halfSpanM / circ` margin via `windowBandPairCount` / `isOneillWindowStrip`).
   - Added optional backwards-compatible trailing `ring?: RingSpec | null` parameter to `packVisibleInscriptionsInto(...)` (passed automatically from `InscriptionPass.encode()` using `ctx.ring ?? this.#ring`) and skipped Option B glass strips inside `generateProceduralInscriptions(...)`.
2. **Star-Lit Chisel Bevel Relief & Warm Resonant Decoded Core (`inscriptions.wgsl`):**
   - Added power-free Blinn-Phong star-lit rim glint (`ndh8` in native `insf16`/`insvec3`) along freshly chiselled builder-alloy bevels (`!INSC_USE_SPEC || INSC_SUN_LIT`), attenuated naturally by weathering.
   - Added crisp inner resonant decoded core (`core16 = smoothstep(0.54, 0.66, sdf)`) + gentle chisel-lip rim spill (`b16 * 0.16`) while keeping WCAG-calm `<= 0.20 Hz` breathing (`pulse = 1.0` under `reducedMotion`), clamped via hue-preserving `INSC_HDR_CAP = 1.65`.
   - Zero `pow()`, zero derivatives, all numeric `smoothstep(lo < hi)` strictly ordered.
3. **Pass & Test Hardening (`pass.ts`, `inscriptions.test.ts`, `pass.browser.test.ts`):**
   - Exported `INSCRIPTIONS_SHADER_F16_WGSL`, `INSCRIPTIONS_HDR_CAP`, `usingF16` telemetry flag, `pendingSpecializedPipelineCount`, and `async waitForPendingPipelines()` (woken cleanly on `destroy()` / re-`init()`).
   - Added unit assertions for Option B even `6` & odd `3` exclusion, WGSL `pow`/derivative/`smoothstep(lo < hi)` hygiene, `usingF16`, and `waitForPendingPipelines()` normal settlement & `destroy()` interruption.
   - Added real Apple Metal 3 browser assertions for exact `0`-byte `reducedMotion` freeze across `+60 s` (after `waitForPendingPipelines()`) and enabled optional `shader-f16` on the timestamp benchmark device.

## Verification
- `node tools/check/src/cli.ts`: **PASS (`17/17` incl. `pr-quality-guards`)**
- `biome check packages/render/src/inscriptions`: **PASS (`12` files, `0` issues)**
- `tsc -p packages/render/tsconfig.json --noEmit`: **PASS (`0` errors)**
- `@arcward/render` Node Vitest (`inscriptions.test.ts`, `wasm.test.ts`, `workbench.test.ts`, `passes.test.ts`): **PASS (`4/4` files, `22/22` tests, `1.28 s`; pack 256->64 OBBs `0.0547 ms`)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/inscriptions/pass.browser.test.ts`): **PASS (`1/1` file, `2/2` tests, `2.19 s`, `0` GPU validation errors, `f16 = true`)**
  - `gpu.inscriptions laptop` (`1920×1080`, `drawn = 64`, `f16 = true`): **`p50 = 0.1232 ms`, `p95 = 0.1280 ms`**
  - `gpu.inscriptions hero` (`2560×1440`, `drawn = 64`, `f16 = true`): **`p50 = 0.1930 ms`, `p95 = 0.1980 ms`**
