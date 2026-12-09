# 2026-12-09 — Nocturnal Orbital Airglow Limb (`?flags=airglow-limb`, `feat-render-airglow-limb`)

**Agent:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
**Branch:** `antigravity/feat-render-airglow-limb`

## Summary

Implemented the auto-discovered `AirglowLimbPass` (`packages/render/src/airglow-limb/**`, gated behind `?flags=airglow-limb`) rendering a calm, physically motivated two-layer orbital airglow horizon limb on open atmospheric Ringworld skies at night and during shadow-square eclipse totality:

- **Lower 557.7 nm O(`^1S`) emerald-green band** centered at `3.4°` above the horizon (`greenCol = (0.055, 0.215, 0.105)`), tapering cleanly toward `0` before `14°`.
- **Upper 589.3 nm Na/OH amber-gold fringe** hovering at `6.6°` (`amberCol = (0.22, 0.145, 0.042)`), cleanly separated above the emerald band.
- **Mesospheric gravity-wave modulation** (`sin(az * 5.0 + phase + animT * 0.11) * cos(elevDeg * 0.75 - animT * 0.08)`), seamless across `±π` azimuth and **exact `0`-byte frozen** when `reducedMotion` is enabled (`animTimeS = 0`).
- **Pass ordering & coalescing:** Registered at unused `AIRGLOW_LIMB_PASS_ORDER = PASS_ORDER.clouds + 42` (`352`, strictly after `MeteorShowerPass` `350` and `SkyRainbowPass` `351`, before `StarwellBeamsPass` `356`). Coalesces cleanly into both depthless and `hasReadOnlyDepth` `ctx.sharedColorPass` via `createSharedColorPipelines`/`resolveSharedColorPipeline`, respects dynres `internalWidth`/`internalHeight`, and falls back to a standalone color-only pass when `sharedColorPass` holds writable depth.
- **Shader & GPU safety:** Automatic `shader-f16` (`ag_f`/`ag_vec3`) + `f32` fallback, fast elevation early-out (`dir.z <= -0.02 || dir.z >= 0.32`) before reading `depthTex`, strictly open-sky reversed-Z depth gate (`sceneDepth > 1e-6` -> `0` bleed on terrain silhouettes), zero `pow()`, zero fragment derivatives (`dpdx`/`dpdy`/`fwidth`), strictly monotonic `smoothstep(lo < hi)`, and WCAG-calm `0.16` additive HDR cap.
- **Zero-cost fast-skips (`0` GPU draws):** Closed O'Neill cylinders (`ends === 'caps'`), airless/vacuum rings (`density <= 0.02`), `wrecked` rings, daylight (`sunElev > 0.04 rad`), and disabled overrides (`strength <= 0`).

## Verification & Measurements

- **Biome:** `pnpm exec biome check --write packages/render/src/airglow-limb/` — 5 files checked, 0 fixes needed.
- **Typecheck:** `pnpm --filter @arcward/render exec tsc --noEmit` — 0 errors.
- **Repo checks:** `node tools/check/src/cli.ts` — all 15/15 checks passed (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest`).
- **Node unit & contract tests (`vitest --project node src/airglow-limb/pass.test.ts src/frame/passes.test.ts`):** 2/2 files, 8/8 tests PASS:
  - `packAirglowLimbInto` normalised CPU cost: **`1,025.2 ns/frame` (`0.00103 ms`)** (budget `< 0.05 ms/frame`).
- **Real Apple Metal 3 WebGPU (`vitest --project chromium-isolated src/airglow-limb/pass.browser.test.ts`):** 1/1 file, 2/2 tests PASS in `173 ms`:
  - Verified layered 557.7 nm emerald lower band (`G > 1.4*R`, `G > 1.2*B`) + upper 589.3 nm amber-gold fringe (`R/G > 1.4x` lower band), `0`-byte `reducedMotion` freeze across `+60 s`, `0`-draw/`0`-px fast-skips on daylight, closed cylinder, and vacuum, and exact `0`-px bleed onto opaque terrain silhouette (`depth = 0.25`).
  - `1080p high` warm CPU encode: **`p50 = 0.0100 ms`**, `p95 = 0.0650 ms`, `f16 = true`, `software = false` (budget `< 0.05 ms`, `0` GPU validation errors).
