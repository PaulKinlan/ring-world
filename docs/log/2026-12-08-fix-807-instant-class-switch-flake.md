# 2026-12-08 — Fix `#807`: `instant-class-switch` rapid-swap stale view fence & test poll (`@arcward/web`)

**Tool / model:** Antigravity (`hydrogen-l-tf-xhigh`)
**Issue:** #807 (`found`, `bug`, `size-S`)
**Branch:** `antigravity/fix-807-instant-class-switch-flake`

## Root cause

`apps/web/src/flags/instant-class-switch.browser.test.ts:293-295` failed under CI load in both `chromium` (`48174061264`) and `chromium-isolated` (`48175086405`) with `AssertionError: expected 'walk' to be 'fly'`:

1. **Main-thread swap fence in `apps/web/src/app.ts`:** After `Digit5` (`great` -> `bishop`, where `great` sits at `u = -294,912,000 m` and `bishop` clamps to `u = -194,614 m`, `groundH = 2,400.33 m`), `app.updateRing` only filtered `viewScratch.tick !== lastLiveSwapTick` and did not fence in-flight pre-swap `'view'` messages or `sim` ticks still running on `great` (`h = 263 m`). When `Digit3` (`bishop` -> `tuned`, where `tuned` ground is `-247.54 m`) ran while `readCurrentView()` observed stale `great` height (`263 m`) against `bishop`'s `2,400 m` ground, `computeHotSwapTransform` clamped `clearance` to `0`, sending `altM = -247.54 m` (`< 0` sea level) so `resolvePlacement` dropped `sim` into `'walk'`.
2. **Fixed sleep in browser test:** `instant-class-switch.browser.test.ts` waited a fixed `250 ms` sleep after `Digit3` instead of polling with `vi.waitFor` for the settled `'fly'` state + `+40°` pitch, and started `Digit5` once `mode === 'fly'` without verifying `pos.h > 200` from `debugHop`.

## What changed

- [`apps/web/src/app.ts`](../../apps/web/src/app.ts): added `pendingSwapTarget` + `isSwapSnapshotPending` (shared by `readCurrentView()` and `sim.on('view')`) to ignore stale pre-swap `'view'` / `ViewSnapshot` poses outside the swapped ring's `(s, u, altM)` envelope until `sim` settles near `next.spawn` (or `5 s` timeout).
- [`apps/web/src/app.test.ts`](../../apps/web/src/app.test.ts): added regression assertion verifying an older pre-swap `great` `'view'` arriving after `updateRing(bishop)` cannot overwrite `readCurrentView()` mode or altitude (observed failing before `app.ts` fix, passing after).
- [`apps/web/src/flags/instant-class-switch.browser.test.ts`](../../apps/web/src/flags/instant-class-switch.browser.test.ts): verified `v.pos.h > 200` after `debugHop` and replaced the fixed `250 ms` sleep with `await vi.waitFor(..., { timeout: 6_000 })` checking `mode === 'fly'` and `+40°` pitch.

## Checks & measurements

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`).
- `TURBO_SCM_BASE=origin/main pnpm check` (`3/3` `@arcward/web` tasks in `48.569 s`):
  - `lint`: `154` files, `0` errors.
  - `typecheck`: `tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json` PASS.
  - `test`: Node + `chromium-isolated` **`52/52` files, `301/301` tests PASS (`29.65 s`; `instant-class-switch.browser.test.ts` `2/2` in `2042 ms`)**; `vitest.copy.config.ts` **`17/17` files, `88/88` tests PASS (`17.37 s`; `instant-class-switch.browser.test.ts` `2/2` in `1701 ms`)**.
- `pnpm --filter @arcward/web build`: PASS (`405 ms`, `372` modules).
