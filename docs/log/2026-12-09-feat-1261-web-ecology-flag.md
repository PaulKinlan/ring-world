# 2026-12-09 — `?flags=ecology` Lazy Ecological Field Readout & Seasonal HUD (#1261)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Issue:** Closes #1261 (`Refs #537`, `docs/tasks/worldgen-ecology-grid.md` follow-up)
- **Branch:** `antigravity/feat-web-ecology-flag`

## Summary

Wired the canonical `?flags=ecology` feature flag into `apps/web` behind a lazy dynamic import so default page startup pays zero bundle bytes and zero CPU cost:

- **`apps/web/src/flags/ecology.ts`**: Auto-discovered feature flag (`name: 'ecology'`, `task: 'worldgen-ecology-grid'`) dynamically importing `../ecology/boot.ts` only when `?flags=ecology` is active, with safe teardown even if stopped before the dynamic import resolves.
- **`apps/web/src/ecology/boot.ts`**:
  - Lightweight frame-sliced whole-ring `@arcward/worldgen` ecology sampler (`maxCells: 1024`, `warmupSteps: 4`, `colsPerPoll: 8`, 2 Hz default poll) synchronised to `app.spec`, `app.onRingChange`, and `app.readCurrentView()` / `app.readLiveView()`.
  - Compact, Clean-View (`.aw-clean`)-respecting Ecological Field Readout pill toggled via `Shift+E` (guarded against editable inputs, open modals, modifier keys, repeats, and Clean View), built with pure DOM APIs (zero `innerHTML`).
  - Displays live seasonal forcing (`orbital` / `squares` / `artificial`, phase angle, `ΔT`, growth multiplier), dominant local species + ecological role, producer/consumer biomass totals, local disturbance damage, and interactive `Disturb Cell` / `Restore Cell` local impulse buttons.
  - Emits typed `arcward:ecology` `CustomEvent<EcologyHudSnapshot>` updates and guarantees idempotent teardown in `stop()`.
- **`apps/web/src/flags/ecology.test.ts`** & **`apps/web/src/ecology/boot.test.ts`**: 6 unit & `@arcward/perfkit` `measureBudget` tests covering flag registration, immediate/deferred teardown, sliced stepping & clock sync, local damage/restore, ring hot-swap reset, `Shift+E` hotkey guards, and per-poll CPU budget.

## Verification & Measurements

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `pnpm --filter @arcward/web typecheck`: PASS (`tsconfig.json` + `tsconfig.node.json`, 0 errors)
- `pnpm --filter @arcward/web lint`: PASS (`biome check .`, 229 files, 0 issues)
- `pnpm --filter @arcward/web build`: PASS (`vite build`, `463 ms`)
- `pnpm --filter @arcward/web exec vitest run src/flags/ecology.test.ts src/ecology/boot.test.ts`: PASS (**2/2 files, 6/6 tests**)
  - Active sliced poll (`1024 cells`, `8 cols/poll`): **`20.3 us/poll`** (`0.0203 ms/poll`, runner factor `1.00`, budget `< 0.5 ms/poll`, 10× CI guard `< 5.0 ms/poll`)
