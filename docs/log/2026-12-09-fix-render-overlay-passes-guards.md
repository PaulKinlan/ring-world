# 2026-12-09 — Fix `render/{system-space,micro-life,signal-cairns}`: WGSL `safeAtan2`/clamps, `NaN` `radiusM`/extreme `ts0`, strict `[0, 1)` wrap, `0`-target fallback & isolated GPU teardown

- **Agent:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Branch:** `antigravity/fix-render-overlay-passes-guards`

## Summary of Changes

Cohesive 3-pass hardening across `packages/render/src/{system-space,micro-life,signal-cairns}/`:

1. **`packages/render/src/system-space/{system-space.wgsl,scene.ts,pass.ts,system-space.test.ts}`**
   - **`system-space.wgsl`**: added non-eager `safeAtan2(y, x)` (`atan2(y, select(1.0, x, ok))`) at both ring and shadow-plate hit azimuth sites, clamped `sys.shadowRing.z` to `[0.04, 0.96]`, and bounded `rSh = max(sys.shadowRing.x, 1e-4)`.
   - **`scene.ts`**: fixed `Math.max(1_000, NaN) = NaN` `radiusM` poisoning, added overflow-safe wrapped `safeThetaRad()` for extreme `pos.ts0` (`1e308`), guarded non-finite `camStarPosM`/`aspect`/`plates.count`/`shadowPhase`/`camTheta`, guarded non-bigint `ring.seed` (`TypeError`), added `default: return 0.0` in `breachStrengthForCondition()`, and guarded missing `ring.star.colorRGB` / `luminositySun`.
   - **`pass.ts`**: fixed `0`/non-finite `targets.internalWidth`/`internalHeight` fallback to `ctx.width`/`ctx.height`, normalized setters, and nested `try { pass?.end(); } finally { clear #colorAttachment.view }`.

2. **`packages/render/src/micro-life/{micro-life.wgsl,config.ts,pass.ts,config.test.ts,pass.test.ts}`**
   - **`micro-life.wgsl`**: clamped `ml.box.z` to `[0.0, 1.0]` before `u32(...)` cast and clamped `ml.box.w / 0.55` to `[0.0, 1.0]`.
   - **`config.ts`**: enforced strict `[0, 1)` `wrapUnit()` in `computeCameraWrapInto()` (eliminating `-1e-17 -> 1.0` and `-0`), guarded nullish `ring`/`wrap`/`blend`/`starRGB`/`sunDir`, non-finite `seedU32`, and negative HDR `starRGB`.
   - **`pass.ts`**: added exact modulo-28 `wrapAbsS` fallback (`(ts0 % 7) * 64 + (s % 28)`) on extreme `ts0`, guarded `ring.star?.colorRGB`, isolated `destroy()` via `safeDestroy()` after clearing handles, and nested `try { rp?.end(); } finally { clear #colorAttachment.view }`.

3. **`packages/render/src/signal-cairns/{cairns.wgsl,types.ts,pass.ts,pass.test.ts}`**
   - **`cairns.wgsl`**: clamped `cairns.starTint.w` to `[0.0, 0.25]` (WCAG ceiling) and `cairns.sunDir.w` to `[0.0, 1.0]`.
   - **`types.ts`**: guarded nullish `ring`/`camPos`/`items`/`sunDirLocal`/`starTint` and clamped negative HDR `starTint` to `>= 0`.
   - **`pass.ts`**: fixed `targets.internalWidth`/`internalHeight` `< 1` skipping frames with `zero-viewport` instead of falling back to `ctx.width`/`ctx.height`, guarded `Array.isArray(cairns)` & `ring.star?.colorRGB`, added `safeDestroy()` across `init()` catch & `destroy()`, and nested `try { rp?.end(); } finally { clear #colorAttachment.view }`.

## Verification

- `node tools/check/src/cli.ts`: **PASS**
- `pnpm --filter @arcward/render exec tsc --noEmit`: **PASS**
- `pnpm --filter @arcward/render exec biome check .`: **PASS** (`467` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/system-space/ src/micro-life/ src/signal-cairns/`: **PASS** (`4/4` files, `20/20` tests, `1.64 s`; `system-space uniform = 0.0008 ms/call`, `signal-cairns encode(80->64) = 0.0636 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/system-space/pass.browser.test.ts src/micro-life/pass.browser.test.ts src/signal-cairns/pass.browser.test.ts`: **PASS** (`3/3` files, `7/7` tests, `2.18 s`; `micro-life warm CPU = 0.130 ms`, `signal-cairns CPU+submit = 0.195 ms`, `system-space 1080p p50 = 0.3215 ms / 1440p p50 = 0.4231 ms`)
