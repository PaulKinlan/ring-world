# 2026-12-09 — Standalone Kzinti Flycycle Garage & Boost-Envelope Demo (`demos/kzinti-flycycle-garage/`)

- **Tool / Model:** Antigravity (`[antigravity hydrogen-l-tf-high]`)
- **Branch:** `antigravity/feat-demos-kzinti-flycycle-garage`
- **Issue Refs:** `Refs #1115, #2329`

## What Was Built

1. **`demos/kzinti-flycycle-garage/README.md`**:
   - Rule-6 standalone demo README stating the thrust-to-weight, boost-burn thermal limits, Coriolis antispinward gravity envelope, and NMS-style cadence tuning question across `Great / Small / Bishop` rings, plus exact measured numbers.
2. **`demos/kzinti-flycycle-garage/physics.ts`**:
   - Deterministic Rule-7 simulator (`evaluateCraftEnvelope`, `computeEffectiveGravity`) via `../../packages/detmath/src/index.ts` (`clamp`, `dcos`, `dsin`, `dsqrt`) with zero banned `Math.*`/`Date`/`**` and `NaN`/`-0` guards (`normZero`).
   - Derives `v_spin = sqrt(g0 * R)`, `g_eff = ((v_spin ± v_ground)^2) / (R * g0)`, drag, peak Mach, thermal burn/cooldown cadence, orbital weightlessness warning, and a 24-point boost/thermal trace.
3. **`demos/kzinti-flycycle-garage/index.html` & `demos/kzinti-flycycle-garage/main.ts`**:
   - Self-contained interactive garage & wind-tunnel viewer with craft/ring/direction toggles, throttle & boost-gain sliders, cross-craft matrix, and `createElementNS` SVG speed/thermal curve (`0` `innerHTML`, `0` `!important`, `:focus-visible`, `@media (prefers-reduced-motion: reduce)`, `@media (forced-colors: active)`, discrete `role="status"` `aria-live="polite"`, `pagehide`/`pageshow` lifecycle cleanup).
4. **`demos/kzinti-flycycle-garage/physics.test.ts`**:
   - Vitest coverage of Rule-7 spin/zero-g crossover (`bishop` `3.13 km/s`), thermal clamping (`[0, 100]`), Bishop skiff weightlessness (`0.0002 g`, `100.0%` loss), deterministic repeatability, safe SVG/DOM mounting, and `@arcward/perfkit` `measureBudget` (`0` raw `performance.now()`).

## Verification

- `npx biome check .`: `Checked 2609 files in 696ms. No fixes applied.`
- Strict `tsc --noEmit --allowImportingTsExtensions`: passed with `0` errors.
- `pnpm exec vitest run --dir demos/kzinti-flycycle-garage physics.test.ts`: `1 passed (1)` file, `4 passed (4)` tests in `152ms` (`evaluateCraftEnvelope = 0.00201 ms/call`, `factor=1.00`, `<= 0.050 ms` budget).
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, content-manifest`.
