# 2026-12-09 — Niven Ringworld Cat-Folk Sky-Riders Flycycle Patrols (`?flags=sky-riders`)

- **Tool / Model:** Antigravity (`auto` / Gemini Pro Next)
- **Branch:** `antigravity/feat-render-sky-riders-flycycle-patrols`
- **Scope (`owns`):**
  - `packages/render/src/sky-riders/placement.ts`
  - `packages/render/src/sky-riders/mesh.ts`
  - `packages/render/src/sky-riders/sky-riders.wgsl`
  - `packages/render/src/sky-riders/pass.ts`
  - `packages/render/src/sky-riders/pass.test.ts`
  - `packages/render/src/sky-riders/pass.browser.test.ts`
  - `docs/log/2026-12-09-feat-render-sky-riders-flycycle-patrols.md`
  (`0` edits to `index.ts`, `public.ts`, `packages/core`, lockfile, or workflows.)

## What Was Built

1. **Procedural Cat-Folk Sky-Rider & Luminescent Ring-Flycycle Mesh (`mesh.ts`):**
   - Outward-CW faceted needle-nosed flycycle fuselage, swept gull-delta metallic wings + outer luminescent plasma energy vanes, forward canards, glowing rear exhaust diamond, crouched Niven feline rider torso/muzzle with twin pointed upright cat ears (`z > 0.43`), twin billowing cloak streamers (`partMask ∈ [0.40, 0.75]`), and 3 nested trailing plasma slipstream chevrons (`x ∈ [-1.20, -0.54]`).
   - Deterministic (`0` `Math.random()`), compact `< 64 KiB` total VRAM including 256-craft instance buffer.
2. **Deterministic 3-to-5-Craft V-Formation Patrols (`placement.ts`):**
   - Ring-seeded 840 m sectors spawn sweeping elliptic ridge/arch/coast patrol loops (42..260 m AGL, `28..46 m/s`) with 3-to-5-craft staggered V-echelon formations banking analytically into turns and gently contouring terrain elevation.
   - Wrap-safe across `s = 0 / C` via `floorMod` + `deltaAlong`, excludes O'Neill Option B glass window strips (`isOneillWindowStrip` at sector, leader, and craft positions), caps altitude safely for O'Neill cylinders (`min(340, max(75, radiusM * 0.36))`), fast-skips airless (`density <= 0.05`) and wrecked rings with `0` draw calls, and freezes cleanly when `reducedMotion` sets `patrolTimeS = 0`.
   - Zero per-frame heap allocations (`SkyRidersPackScratch` + `SkyRidersPackResult`).
3. **WGSL & Pass Lifecycle (`sky-riders.wgsl`, `pass.ts`, order `236`):**
   - Conditional `shader-f16` (`device.features?.has('shader-f16')`) with pure-`f32` fallback, `16 B` `SkyRidersParams` + `64 B` `SkyRiderInstance`, `CYLINDER_MATH_WGSL` curvature transform, zero `pow()`, zero `dpdx`/`dpdy`/`fwidth`, zero barriers, IGN screen-door dither fade in outer 20% (zero scale shrinking), and exact 0-px `reducedMotion` freeze.
   - `#initToken` preemption before and after GPU buffer creation, `try/catch` buffer cleanup on OOM, safe depth coalescing (`shared?.hasDepth && shared.hasReadOnlyDepth !== true && hifiCtx.prepassRan !== true`) with `applySharedColorViewport`, nested `try/finally`, idempotent `destroy()`, and zero per-frame `encode()` allocations.

## Verification & Budgets

- `pnpm exec biome check packages/render/src/sky-riders/` — PASS (`5` files, `0` warnings/errors)
- `pnpm --filter @arcward/render exec tsc --noEmit` — PASS (`0` errors)
- `pnpm --filter @arcward/render exec vitest run --project node src/sky-riders/` — `1/1` file, `5/5` tests PASS:
  - CPU packing (`measureBudget`): `ms=0.0645`, `normalised=0.0645` (`factor=1.00`, real budget `< 0.25 ms`, Rule-9 `10x` cap `< 2.5 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/sky-riders/pass.browser.test.ts` (Apple Metal 3) — `1/1` file, `3/3` tests PASS (`1.47 s`, `0` GPU validation errors):
  - `gpu.sky-riders 1080p high (f16=true, sw=false, drawn=8, patrols=2, calls=1): p50=0.0310 ms, p95=0.4263 ms (n=16)` (real budget `< 0.08 ms`, Rule-9 `10x` hardware cap `< 0.8 ms` / SwiftShader `< 25.0 ms`)
  - Airless `0`-draw skip, live flight/cloak animation vs `0`-px `reducedMotion` freeze, O'Neill Option B rendering, and `0`-px foreground reversed-Z depth leak all verified.
- `node --experimental-strip-types tools/check/src/cli.ts` — PASS
- `pnpm --filter @arcward/web run build` — PASS
