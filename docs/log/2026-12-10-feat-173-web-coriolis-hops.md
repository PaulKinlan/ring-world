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
   - `apps/web/src/coriolis-hops/coriolis-hops.test.ts`: 5 Node unit tests covering lazy opt-in flag cancellation, `ts0 = 1e308` / `s = 0` seam math, live anti-spin/spinward gravity + `READY` replay + preview hop + `visibilitychange` + `onRingChange` + `stop()`, complete `Alt+Shift+\` / `Alt+Shift+-` guard matrix, and Rule-9 `measureBudget`.
   - `apps/web/src/coriolis-hops/coriolis-hops.browser.test.ts`: Chromium end-to-end integration test driving `@arcward/ui` `mountCoriolisHopsPanel` from `attachCoriolisHops`.
   - `README.md`: regenerated via `pnpm --filter @arcward/web flags:doc` (`249 flags, 36 on by default`).

## Off-GPU Verification

- `pnpm --filter @arcward/web lint` (`biome check .`): PASS (`949` files, `0` fixes)
- `pnpm --filter @arcward/web typecheck`: PASS (`0` errors)
- `pnpm --filter @arcward/web exec vitest run --project node --repeats 10 src/coriolis-hops/coriolis-hops.test.ts`: PASS (`1/1` file, `5/5` tests x10 in `921 ms`; `raw=0.0005-0.0006 ms`, `norm=0.0005-0.0006 ms` vs `0.05 ms` real budget / `0.50 ms` Rule-9 10x cap)
- `pnpm --filter @arcward/web exec vitest run --project node src/skeleton/bundle-diet.test.ts src/skeleton/flags-doc.test.ts`: PASS (`2/2` files, `7/7` tests)
- `pnpm --filter @arcward/web test:node`: PASS (`262/262` files, `1501/1501` tests in `4.18 s`)
- `pnpm --filter @arcward/web build`: PASS (`built in 1.31 s`)
- `node --experimental-strip-types tools/check/src/cli.ts`: PASS (`17/17` repo checks)

## Pending `[gpu-lock]` Check

- Merge latest `origin/main` (refreshing `README.md` via `flags:doc` if any flag PR lands ahead of us) and run `pnpm install --frozen-lockfile --prefer-offline && pnpm check` under `[gpu-lock]`.
