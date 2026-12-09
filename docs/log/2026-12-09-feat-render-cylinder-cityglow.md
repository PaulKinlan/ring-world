# 2026-12-09 — O'Neill Interior Nocturnal Opposite-Strip City Glow & Axial-Hub Beacons (`?flags=cylinder-cityglow`, `feat-render-cylinder-cityglow`)

**Agent:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
**Branch:** `antigravity/feat-render-cylinder-cityglow`

## Summary

Implemented the auto-discovered `CylinderCityglowPass` (`packages/render/src/cylinder-cityglow/**`, gated behind `?flags=cylinder-cityglow`) — the nighttime architectural counterpart to `?flags=axial-beams` for closed O'Neill cylinders (`ends === 'caps'`, Island Three & Rama):

- **Warm Amber Opposite-Strip Atmospheric City-Light Glow (`cylinder-cityglow.wgsl`):** Analytic cylinder-barrel intersection (`cgCylinderHit`) evaluates seamless integer-harmonic settlement domes & luminous urban avenues across curved distant land strips overhead and down-barrel (`tHull > 0.22`). On Option B banded cylinders (`bands >= 2`, e.g., 3+3 Island Three), `cgLandMask(sNorm, bandPairs)` strictly masks out all transparent `60°` glass window strips (`ph ∈ [0.5, 1.0)` -> exact `0.0`) so deep-space stars remain pitch-crisp through the glass. On Option A continuous-land cylinders (`bands === 1`), glow spans all `360°`.
- **Analytic Zero-G Axial Spine & End-Cap Hub Navigation Beacons:** Closed-form closest-approach ray-to-axis math (`O(1)` per fragment, zero raymarch loops) places 15 alternating warm-amber / cool-cyan navigation beacons along the central zero-G spin axis (`h = R`, `qx = 0, qz = 0`) plus a central warm airlock beacon and 6-spoke cool-cyan docking ring on each end-cap hub (`u = ±W/2`, `rho = 0.075 R`). Soft pulsing freezes to **exact `0`-byte diffs** under `reducedMotion`.
- **Depth Truncation & GPU Safety (`pass.ts`):** Reversed-Z `sceneDepth` truncates both opposite-strip glow and axial/hub beacons cleanly so foreground hills and structures occlude with exact `0` bleed. Auto-discovered at unused `CYLINDER_CITYGLOW_PASS_ORDER = PASS_ORDER.clouds + 45` (`355`, strictly between `NacreousCloudsPass` `354` and `StarwellBeamsPass` `356`), coalesces into depthless & `hasReadOnlyDepth` `ctx.sharedColorPass` via `createSharedColorPipelines`/`resolveSharedColorPipeline` with dynres-safe `applySharedColorViewport`, automatic `shader-f16` (`cg_f`/`cg_vec3`) + `f32` fallback, zero `pow()`, zero derivatives, strictly monotonic `smoothstep(lo < hi)`, WCAG-calm `0.24` additive HDR cap, and strict `0`-draw fast-skips on open Ringworlds (`ends !== 'caps'`), bright daytime (`daylight >= 0.45`), vacuum (`density <= 0.02`), `wrecked`, and disabled overrides.

## Verification & Measurements

- **Biome:** `pnpm exec biome check packages/render/src/cylinder-cityglow/` — 5 files checked, 0 issues.
- **Typecheck:** `pnpm --filter @arcward/render exec tsc --noEmit` — 0 errors.
- **Repo checks:** `node tools/check/src/cli.ts` — all 15/15 checks passed (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest`).
- **Node unit & contract tests (`vitest --project node src/cylinder-cityglow/pass.test.ts src/frame/passes.test.ts`):** 2/2 files, 9/9 tests PASS:
  - `packCylinderCityglowInto` normalised CPU cost: **`2,236.5 ns/frame` (`0.00224 ms`)** (budget `< 0.05 ms/frame`).
- **Real Apple Metal 3 WebGPU (`vitest --project chromium-isolated src/cylinder-cityglow/pass.browser.test.ts`):** 1/1 file, 2/2 tests PASS in `32 ms`:
  - Verified Option B opposite Land Strip 1 warm amber city glow (`R > 1.1*G`, `G > 1.3*B`), Option B transparent Window Strip 0 exact `0` lit px vs Option A active at the exact same view, axial & end-cap hub warm-amber + cool-cyan beacons, exact `0`-byte `reducedMotion` freeze across `+60 s`, `0`-draw/`0`-px fast-skips (daytime, open Ringworld, vacuum), and reversed-Z foreground `depth = 0.5` exact `0` bleed.
  - `1080p high` warm CPU encode: **`p50 = 0.0050 ms`**, `p95 = 0.0150 ms`, `f16 = true`, `software = false` (budget `< 0.05 ms`, `0` GPU validation errors).
