# 2026-12-10: `?flags=coriolis-hops` Web Flag & Live Physics Bridge (`Refs #173`, PR 3/3)

- **Tool / Model:** Antigravity (`@ui-craft`, `[antigravity gemini-4-neon-high]`)
- **Branch:** `antigravity/feat-173-web-coriolis-hops`
- **Issue:** Refs `#173` (PR 3/3 wiring merged `@arcward/sim` `coriolis-hops` `#4674` + merged `@arcward/ui` `coriolis-hops` panel `#4678`)

## Summary of Changes

1. **Opt-In Lazy Feature Flag (`apps/web/src/flags/coriolis-hops.ts`):**
   - Registered `CORIOLIS_HOPS_FLAG = 'coriolis-hops'` (auto-discovered, strictly opt-in with zero `defaultEnabled` and zero `configure()` so bare `/` incurs 0 bundle bytes and 0 startup CPU).
   - Dynamically imports `../coriolis-hops/boot.ts` inside `apply(app)` with pre/post-await `stopped` cancellation, `obs.error` load failure reporting, and idempotent teardown.
2. **Live Rotating-Frame Physics Bridge (`apps/web/src/coriolis-hops/boot.ts`):**
   - Samples live player pose via `app.readLiveView` / `app.readCurrentView`, derives tangential speed `v_s` and vertical speed `v_h` across consecutive samples using overflow-safe modular seam deltas (`wrapCoriolisAbsS`, `safeCoriolisDeltaS` — finite at `ts0 = 1e308` & `s = 0` seam wrap, `-0 -> 0`, teleport reset `> 500 m`).
   - Evaluates rotating-frame apparent gravity via zero-alloc `evaluateCoriolisGravityInto` and caches side-by-side `compareDirectionalHops` solutions by `(spec, speedBucket, altBucket)` so steady-state 10 Hz sampling incurs zero RK4 re-solves.
   - Dispatches `CORIOLIS_HOPS_EVENT` to the dormant `@arcward/ui` `coriolis-hops` panel, replays immediately on `CORIOLIS_HOPS_READY_EVENT` (`#959`), pauses/resumes rAF cleanly on `visibilitychange`, resets state on `onRingChange`, and emits `{ active: false, visible: false }` on idempotent `stop()`.
   - Adds collision-free capture-phase hotkeys **`Alt+Shift+\`** (`Backslash`, visibility toggle) and **`Alt+Shift+-`** (`Minus`, live sample anti-spin ballistic hop preview stepped via `stepCoriolisHop`), guarded against wrong modifiers, repeats, `defaultPrevented`, IME `229`, editable targets (including Shadow DOM `composedPath()`), open modals, and Clean View.
3. **Tests & Flag Documentation:**
   - `apps/web/src/coriolis-hops/coriolis-hops.test.ts`: 5 Node unit tests covering lazy opt-in flag cancellation, `ts0 = 1e308` / `s = 0` seam math, live anti-spin/spinward gravity + `+900 m` teleport velocity reset + `READY` replay + preview hop + `visibilitychange` + `onRingChange` + `stop()`, complete `Alt+Shift+\` / `Alt+Shift+-` guard matrix, and Rule-9 `measureBudget`.
   - `apps/web/src/coriolis-hops/coriolis-hops.browser.test.ts`: Chromium end-to-end integration test driving `@arcward/ui` `mountCoriolisHopsPanel` from `attachCoriolisHops`.
   - `README.md`: regenerated via `pnpm --filter @arcward/web flags:doc` after merging latest `origin/main` (`057aa318f`) (`249 flags, 41 on by default`).

## GPU Verification (`[gpu-lock]`)

- Merged latest `origin/main` (`057aa318f`) and regenerated `README.md` via `pnpm --filter @arcward/web flags:doc` (`249 flags, 41 on by default`).
- Ran `pnpm install --frozen-lockfile --prefer-offline && pnpm check` on `cfc722783` (identical `.ts` / `README.md` to final pushed commit):
  - **`pnpm check passed on cfc722783 in 45 s`**
  - `repo checks`: `17/17` passed in `3.1 s`
  - `typecheck, lint, Node tests, and build (affected)`: passed in `8.7 s` (`@arcward/web:lint` `950` files clean, `@arcward/web:typecheck` clean, `@arcward/web:test:node` `263/263` files / `1503/1503` tests in `6.70 s` incl. `coriolis-hops.test.ts` `5/5` in `10 ms` with `sampleNow raw=0.0006ms norm=0.0006ms` vs `0.05 ms` real / `0.50 ms` Rule-9 10x cap, `@arcward/web:build` clean)
  - `browser tests (@arcward/web)`: passed in `30.6 s`:
    - `chromium-isolated`: `92/92` files, `241/241` tests in `18.66 s` (incl. `src/coriolis-hops/coriolis-hops.browser.test.ts` `1/1` in `3 ms`)
    - `vitest.copy.config.ts`: `22 passed | 1 skipped (23)` files, `72 passed | 2 skipped (74)` tests in `10.56 s` (pre-existing copy-mode skip only)
