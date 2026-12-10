# 2026-12-09 — Ring-Arch Opposite-Wall Nocturnal Archlight Sky Bounce (`?flags=arch-earthshine`, `feat-render-arch-earthshine`)

**Agent:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
**Branch:** `antigravity/feat-render-arch-earthshine`

## Summary

Implemented the auto-discovered `ArchEarthshinePass` (`packages/render/src/arch-earthshine/**`, gated behind `?flags=arch-earthshine`) — a signature Ringworld optical spectacle where the sunlit far-side Ringworld arch soaring overhead bathes the local night / eclipse sky along the **ring meridian plane (`|dir.y|` near `0`)** in serene cerulean-emerald opposite-arch scattered bounce light (archlight):

- **Opposite-Arch Sunlit Coupling & Rayleigh Scatter (`model.ts`, `arch-earthshine.wgsl`):**
  - Samples real opposite-arch illumination at `camAbsS + C/2` via zero-allocation `lightAtInto` (`scratch.oppLight`) alongside local lighting (`scratch.light`), activating in twilight, night (`sunElevRad <= 0.05`), AND shadow-square eclipse totality (`sunVisible <= 0.05`).
  - Scales smoothly with atmospheric Rayleigh scatter (`airDensity > 0.02`, softer on thin air, richer on dense atmosphere) and modulates cerulean (opposite oceans) -> emerald-teal (opposite continents) along the arch span (`atan2(dir.x, max(dir.z, 0.001))`), **exact `0`-byte frozen** under `reducedMotion`.
- **Pass Ordering, Fast-Skips & GPU Safety (`pass.ts`):**
  - Auto-discovered at unused `ARCH_EARTHSHINE_PASS_ORDER = PASS_ORDER.clouds + 57` (`367`, strictly after `NoctilucentCloudsPass` `366`, before `PASS_ORDER.post` `400`).
  - Strict `0`-draw fast-skips in un-eclipsed `daylight` (`sunElevRad > 0.05` & `sunVisible > 0.05`), closed O'Neill `cylinder` (`ends === 'caps'`), airless/`vacuum` (`density <= 0.02`), `wrecked`, `zero-viewport`, and `disabled`.
  - Automatic `shader-f16` (`ae_f`/`ae_vec3`) + `f32` fallback, fast horizon (`dir.z <= -0.015`) & ring-meridian (`abs(dir.y) >= 0.72`) early-out BEFORE reading `depthTex`, strictly open-sky reversed-Z depth gate (`sceneDepth > 1e-6` -> exact `0` bleed onto terrain silhouettes), coalescing into depthless & `hasReadOnlyDepth` `ctx.sharedColorPass` via `createSharedColorPipelines`/`resolveSharedColorPipeline` with dynres-safe `applySharedColorViewport`, left-handed Arcward camera basis matching `frame/camera.ts`, zero `pow()`, zero derivatives, strictly monotonic `smoothstep(lo < hi)`, WCAG-calm `0.16` additive HDR cap, stale async init cancellation, and clean `destroy()`.

## Verification & Measurements

- **Biome:** `pnpm exec biome check packages/render/src/arch-earthshine/` — 5 files checked, 0 errors, 0 warnings.
- **Typecheck:** `pnpm --filter @arcward/render exec tsc --noEmit` — 0 errors.
- **Repo checks:** `node tools/check/src/cli.ts` — all 16/16 checks passed (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest, test-hygiene`).
- **Node unit & contract tests (`vitest --project node src/arch-earthshine/pass.test.ts src/frame/passes.test.ts`):** 2/2 files, 8/8 tests PASS:
  - `packArchEarthshineInto` normalised CPU cost: **`1,040.0 ns/frame` (`0.00104 ms`)** (budget `< 0.05 ms/frame`).
- **Real Apple Metal 3 WebGPU (`vitest --project chromium-isolated src/arch-earthshine/pass.browser.test.ts`):** 1/1 file, 2/2 tests PASS in `186 ms`:
  - Verified cerulean-emerald along-meridian archlight (`G > 1.4*R`, `B > 1.4*R`, central meridian `> 1.8×` brighter than lateral edges), cross-ring off-meridian exact `0` lit px, Rayleigh density scaling (`1.2 > 0.15 * 1.3`), shadow-square eclipse totality active, exact `0`-byte `reducedMotion` freeze across `+60 s`, `0`-draw/`0`-px fast-skips (`daylight`, `cylinder`, `vacuum`), and exact `0`-px bleed onto opaque terrain silhouette (`depth = 0.25`).
  - `1080p high` warm CPU encode: **`p50 = 0.0050 ms`**, `p95 = 0.0100 ms`, `f16 = true`, `software = false` (budget `< 0.05 ms`, `0` GPU validation errors).
