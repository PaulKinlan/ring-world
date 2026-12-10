# 2026-12-09 — `?flags=habitat-telemetry`: Live Habitat & Microgravity Flight Telemetry Pill

- **Tool / Model:** `[antigravity gemini-4-neon]` (`testkit-fix`)
- **Branch:** `antigravity/feat-web-habitat-telemetry`

## Summary
Implements the Live Habitat & Microgravity Flight Telemetry Pill (`?flags=habitat-telemetry`) strictly inside `apps/web/src/habitat-telemetry/**` and `apps/web/src/flags/habitat-telemetry.ts` (zero `packages/core`, lockfile, or `flag-hub` edits; cold-boot-diet safe):

- `apps/web/src/flags/habitat-telemetry.ts`: cold-boot-diet-safe lazy `FeatureFlag` (`name: 'habitat-telemetry'`, zero eager `@arcward/{audio,light,worldgen,ui,sim,render,terrain}` value imports, auto-discovered by Flag Hub & `skeleton/flags.ts`).
- `apps/web/src/habitat-telemetry/model.ts`:
  - **O'Neill Cylinders (`ends === 'caps'`):** computes live effective centrifugal gravity `g(h, v_s) = g_0 * clamp(1 - h/R, 0, 1) * max(0, 1 + v_s/v_rim)^2`, axis microgravity zone (`surface`/`low-g`/`micro-g`/`zero-g`), end-cap distance (`max(0, W/2 - |u|)`), and Option B Land vs. Window strip badge (`Land Strip k/N` / `Window Strip k/N` matching `#3109`/`#3112` `bands: 6` parity).
  - **Open Ringworlds (`ends !== 'caps'`):** computes AGL altitude, ground/air speed, wrap-safe Level-5 `2,048 m` multiplayer region `(rs, ru)`, and rim-wall distance.
  - Collision-free **`Alt+Shift+Y`** (`KeyY`) `#5106` hotkey guard (avoiding bare `KeyY` `artifacts` & `Shift+Y` `sky-patrol`).
- `apps/web/src/habitat-telemetry/boot.ts`: WCAG 2.2 AA (`>= 4.5:1`), zero-`innerHTML`, `#5106`-compliant pill + expandable telemetry strip (`top: 64px; left: 50%; transform: translateX(-50%)`, 0 px overlap with `RING`/`COMPASS`/`Share`/`PERFORMANCE`/`Walk/Fly`/`PRIVACY`/`Captions`), capture-phase `Escape` close, Clean View `.aw-clean` hiding, `role="progressbar"` microgravity bar, ref-counted `<style>`, and idempotent `stop()`.
- `apps/web/src/habitat-telemetry/{habitat-telemetry.test,habitat-telemetry.browser.test}.ts`: Node + real Chromium tests.

## Verification
- `pnpm exec biome check apps/web/src/habitat-telemetry/ apps/web/src/flags/habitat-telemetry.ts`: 5 files, 0 issues.
- `node tools/check/src/cli.ts`: 14/14 repo checks PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, content-manifest`).
- `pnpm --filter @arcward/web exec tsc --noEmit` (`tsconfig.json` & `tsconfig.node.json`): PASS (`0` errors).
- `pnpm --filter @arcward/web exec vitest run --project node src/habitat-telemetry/habitat-telemetry.test.ts src/flag-hub/catalog.test.ts src/skeleton/flags.test.ts src/skeleton/bundle-diet.test.ts`: **4/4 files, 14/14 tests PASS** (`1.68 s`).
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/habitat-telemetry/habitat-telemetry.browser.test.ts`: **1/1 file, 1/1 test PASS** (`8 ms`).
- `pnpm --filter @arcward/web exec vite build`: PASS (`~1.0 s`).
