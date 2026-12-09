# 2026-12-09 — Feature: Orbital Shade-Square Station-Keeping Attitude Tugs & Solar-Sail Arrays (`?flags=shadow-tugs`)

- **Tool / Model:** Antigravity (`player-controller`, `gemini-flash-next`; evacuated & scrubbed by `render-terrain`)
- **Branch:** `antigravity/feat-render-shadow-tugs`
- **Flag / Order:** `?flags=shadow-tugs` (`PASS_ORDER.clouds + 108 = 418`)
- **Scope:** `packages/render/src/shadow-tugs/{placement.ts,shadow-tugs.wgsl,pass.ts,pass.test.ts,pass.browser.test.ts}` and this log (`0` edits to `packages/core`, `packages/render/src/index.ts`, or `pnpm-lock.yaml`).

## Implementation Notes

- **Placement (`placement.ts`):**
  - Deterministic wrap-safe grid placement (`absS`, `floorMod`, `wrapDeltaS`) using independent salted `mixHashU32` (zero shifted `hashUnit(h >>> ...)` collapse, zero `Math.random()`).
  - Pre-allocated `ShadowTugsScratch` (`anchors`, `tugDist2`, `uniforms`, `instances`, and mutable `result`), warm `0`-scan cell cache, and O'Neill cylinder ceiling (`<= 0.72 * R`) + Option B window-strip exclusion (`bands = 6` & `bands = 3`).
  - WCAG 2.3.1 slow attitude-thruster modulation (`0.16..0.33 Hz <= 0.35 Hz`), calm HDR cap (`0.42`), and exact `0`-byte `reducedMotion` freeze.
- **Shader & Pass (`shadow-tugs.wgsl`, `pass.ts`):**
  - Single instanced draw call (`draw(18, tugCount, 0, 0)`) rendering 3 crisp parts per tug: diamond tensioned kapton/silver solar-sail kite array with NaN-safe specular sun glint, armored titanium truss w/ warm-amber nav beacons, and twin pulsing cyan ion RCS attitude-thruster cones.
  - Conditional `shader-f16` packed varyings with `f32` phase/trig and pure-`f32` fallback, premultiplied-alpha blending, reversed-Z `greater-equal` depth compare (`depthWriteEnabled: false`), `applySharedColorViewport` on both coalesced & pre-allocated standalone `#passDesc` (w/ nested `try/finally`), and `0` `performance.now()`.

## Verification & Measurements

- `pnpm exec biome check packages/render/src/shadow-tugs docs/log/2026-12-09-feat-render-shadow-tugs.md` — passed (`Checked 4 files`, 0 issues, 0 warnings)
- `pnpm --filter @arcward/render exec tsc --noEmit` — passed (0 errors)
- `pnpm --filter @arcward/render exec vitest run --project node src/shadow-tugs/` — passed (`1/1` file, `5/5` tests; `[shadow-tugs] warm CPU packShadowTugsInto: normalised=0.0155 ms/frame (budget 0.15 ms, 10x guard 1.5 ms)`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated --no-file-parallelism src/shadow-tugs/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts` — passed (`2/2` files, `4/4` tests in `2.34s` on Apple Metal 3; `[shadow-tugs] 1080p high warm encode: normalised=0.145 ms, f16=true, tugs=47, cacheHit=true, scanned=0, software=false, cap=2.5 ms`, `0` GPU validation errors; both pure-`f32` and `shader-f16` WGSL compiled cleanly via `getCompilationInfo()`)
- `node tools/check/src/cli.ts` — passed (`16/16` checks)
- `pnpm --filter @arcward/web run build` — passed (`1753 modules transformed`)
