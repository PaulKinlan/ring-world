# 2026-12-09 — Live Artificial-Gravity, Centrifuge Balance & Coriolis Plumb-Bob HUD (`?flags=gravity-lab`)

- **Tool / Model:** Antigravity (`[antigravity hydrogen-l-tf-high]`)
- **Branch:** `antigravity/feat-ring-gravity-lab`
- **Issue Refs:** `Refs #331, #736, #1844`

## What Was Built

1. **`apps/web/src/gravity-lab/centrifuge.ts`**:
   - Deterministic rotating-frame gravity & Coriolis sampler `sampleGravityLab()` via `@arcward/detmath` (`clamp`, `datan2`, `dsqrt`) with zero banned `Math.*`/`Date`/`**`, `NaN`/`-0` guarded via `normZero()`.
   - Computes exact spin speed (`sqrt(g*r)`), angular velocity (`omega`), rotation period, centrifuge effective-g (`(v_spin + v_spinward)^2 / (r * g0)`), anti-spinward zero-g threshold (`-v_spin`), 100 m drop Coriolis drift (`(1/3) * omega * g * t^3`), plumb-bob cant angle, and Walk (`5 m/s`) / Flycycle (`90 m/s`) / Ship (`600 m/s`) spinward vs anti-spinward force vectors across `Live`, `Great`, `Small`, and `Bishop` presets.
   - Safe `globalThis.localStorage` persistence (`loadGravityLabPrefs` / `saveGravityLabPrefs`) inside `try/catch`.
2. **`apps/web/src/gravity-lab/ui.ts`**:
   - Accessible `.aw-ui.aw-gravity-lab` HUD with `Live`/`Great`/`Small`/`Bishop` preset toggles, `-100%..+100%` spinward velocity fraction slider, telemetry readout, Walk/Flycycle/Ship delta-g breakdown, and `createElementNS` SVG plumb-bob & centrifuge g-curve diagram (`0` `innerHTML`).
   - `#5106`-compliant CSS (`0` `.aw-ui[hidden]`, `0` `!important`, `html.aw-clean` + `body:has(.aw-ui.aw-clean)`, `:focus-visible`, `@media (forced-colors: active)` `Highlight`, `@media (prefers-reduced-motion: reduce)`), discrete `role="status"` `aria-live="polite"` status region, `keydown` `stopPropagation()` passing `Escape`/`KeyH`/`Alt+Shift+Y`, and full `destroy()` teardown.
3. **`apps/web/src/gravity-lab/boot.ts` & `apps/web/src/flags/gravity-lab.ts`**:
   - Lazy `?flags=gravity-lab` feature flag (`configure` omitted, `0` bytes on bare `/`, `.then(...).catch(...)` + `obs.error`, `if (stopped)` guards).
   - Collision-free `Alt+Shift+Y` (`KeyY` = physical artifacts; `Shift+Y` = sky-patrol) guarded against IME (`isComposing`/`keyCode === 229`), Shadow DOM `composedPath()[0]`, editable `activeElement`, `.aw-clean`, and `dialog[open]`/`[aria-modal="true"]` with `try/catch` selector fall-through. Pauses `rAF` while hidden.
4. **`apps/web/src/gravity-lab/gravity-lab.test.ts`**:
   - Unit, hotkey, CSS/SVG/teardown, and `@arcward/perfkit` `measureBudget` tests (`0` raw `performance.now()`).

## Verification

- `npx biome check --write apps/web/src/gravity-lab apps/web/src/flags/gravity-lab.ts`: checked 5 files, clean.
- `pnpm --filter @arcward/web typecheck`: passed with 0 errors.
- `pnpm --filter @arcward/web exec vitest run --project node src/gravity-lab/gravity-lab.test.ts`: `6 passed (6)` — measured `sampleGravityLab = 0.00050 ms/call` (`<= 0.050 ms` real budget, `<= 0.50 ms` Rule-9 10x CI cap, `factor=1.00`).
- `pnpm --filter @arcward/web exec vitest run --project node`: `145 passed (145)` test files, `712 passed (712)` tests in `21.30s` (auto-discovered by `flag-hub`).
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden`.
- `pnpm --filter @arcward/web run build`: `✓ built in 4.63s`.
