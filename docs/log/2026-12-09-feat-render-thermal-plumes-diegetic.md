# 2026-12-09 — Diegetic Rising Thermal Updraft Ribbons (`?flags=thermal-plumes`)

- **Agent:** Antigravity (`gemini-4-neon`, swarm worker `bank-lip`)
- **Branch:** `antigravity/feat-render-thermal-plumes-diegetic`
- **Scope:** Strictly inside `packages/render/src/thermal-plumes/**` + this session log (zero edits to `packages/core`, `apps/web`, `packages/sim`, `packages/worldgen`, or `pnpm-lock.yaml`).

## Summary

Upgraded the existing `?flags=thermal-plumes` render pass (`order = 338`, `ThermalPlumesPass`) from neon HUD-style arcs into organic, sunlit diegetic mist/pollen/air-streamline updraft ribbons (`50 m..1,800 m` flying sightlines) with deterministic wrap-safe seeded ambient column fallback, forward Mie dust/vapor scattering, strict night (`sunVis <= 0.15`) & vacuum `0`-draw fast-skips, exact `0`-byte `reducedMotion` freeze, and full backwards compatibility with `apps/web/src/thermal-plumes/render-bridge.ts`.

### Changes
1. **`packages/render/src/thermal-plumes/plumes.ts`**:
   - Added `createSeededThermalPool()` and `generateSeededThermalPlumesInto(ring, viewPos, outPool)` for zero-allocation per-frame wrap-safe deterministic ambient thermal columns on a `450 m` ring-seeded grid within `[50 m, 1,800 m]` (up to `8` columns, respecting `ring.widthM` margins and capping O'Neill cylinder height at `0.35 * radiusM`).
   - Expanded `THERMAL_PLUMES_UNIFORM_FLOATS` from `12` to `16` (`64 B`) to pack `optics = (sunVisScale, nearFadeStartM, farFadeEndM, seededAmbientFlag)` while keeping 10-argument `packThermalPlumesInto(...)` callers 100% backwards-compatible.
   - Froze `timeS = 0` inside uniform packing under `reducedMotion` for exact `0`-byte buffer stability across advancing `timeS`.
2. **`packages/render/src/thermal-plumes/plumes.wgsl`**:
   - Replaced arcade neon colors with naturalistic sunlit mist/pollen/spray/alpine-vapor palettes (`tpPlumeAlbedo`) modulated by live `frame.sunColor.rgb` and algebraic Henyey-Greenstein forward Mie dust/vapor scattering (`g = 0.65`, zero `pow()`, zero `dpdx`/`dpdy`/`fwidth`).
   - Added live `frame.sunDir.w * tp.optics.x` daylight fade (`smoothstep(0.15, 0.35, sunVis)`), smooth near-camera gossamer fade (`14..48 m`), far sightline fade (`50..1,800 m` for ambient / `6.2 km` for explicit landmark columns), 3-arm expanding funnel geometry, and wispy axial streamline filaments while preserving reversed-Z `depthTex` occlusion.
3. **`packages/render/src/thermal-plumes/pass.ts`**:
   - Added `'night'` skip reason (`sunVis <= 0.15`), pre-allocated `#seededPool`, `#lightSample`, and `#packOpts` (zero per-frame heap allocations in `encode()`).
   - Automatically generates deterministic sunlit seeded ambient columns when `setPlumes(...)` is empty/uncalled and `seededFallback` is enabled, skipping with `0` GPU writes/draws at night (`lightAtInto` `sunVisible <= 0.15`), in vacuum (`density <= 0.005`), or when `setActive(false)`.
   - Added `setSeededFallback(boolean)`, `setSunVisible(number | null)`, `setDebugOverride(...)`, `lastSeededMode`, and `lastSunVisible` while preserving `setPlumes(...)` compatibility with `apps/web/src/thermal-plumes/render-bridge.ts`.
4. **`packages/render/src/thermal-plumes/{pass.test,pass.browser.test}.ts`**:
   - Added Node tests covering seam-wrapped deterministic seeded placement, O'Neill height caps, night `0`-draw fast-skip, read-only-depth shared color pass coalescing, `0`-byte `reducedMotion` freeze, and WGSL static audit (`0` `pow()`, `0` derivatives).
   - Added real Apple Metal 3 Chromium WebGPU test verifying seeded noon rendering, midnight `0`-draw fast-skip, exact `0`-byte `reducedMotion` pixel freeze across `+45 s`, reversed-Z occlusion, coalescing, and `1080p` warm frame CPU timing.

## Measurements & Verification

- `node tools/check/src/cli.ts`: PASS (`14/14` repo checks incl. `wgsl`, `layers`, `exports`, `perf-now`)
- `./node_modules/.bin/biome check packages/render/src/thermal-plumes/`: PASS (`4` files, `0` issues)
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: PASS (`0` errors)
- `@arcward/render` Node Vitest (`src/thermal-plumes/pass.test.ts`): PASS (`4/4` tests, `6 ms`)
- `@arcward/web` Node Vitest (`src/thermal-plumes/plumes.test.ts`): PASS (`3/3` tests, `29 ms`)
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/thermal-plumes/pass.browser.test.ts`):
  - **2/2 tests PASS (`577 ms`)**, `0` GPU validation errors
  - **`1080p high` warm frame CPU:** **`0.115 ms`** (`128` ribbon instances = `8` sunlit columns × `16` streamlines; `< 0.15 ms` budget)
  - `reducedMotion` pixel diff across `+45 s`: **`0` bytes**
  - Midnight `sunVis <= 0.15` & vacuum: **`0` draws / `0` RGB**
