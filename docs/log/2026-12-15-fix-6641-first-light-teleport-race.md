# 2026-12-15: Fix residual first-light arrival teleport race after #6619 (#6641)

- **Issue:** #6641 (`Refs #6618, #5374`)
- **Branch:** `antigravity/fix-6641-first-light-teleport-race` (from `origin/main@7ebc39a3d`)
- **Role:** `[antigravity m4-mcp-key]`

## Root Cause

After `PR #6619` (`96eb60a4f`) decoupled `app.started` from `boot.start-view` via `app.ringReady`, `apps/web/src/flags/first-light.ts` preloaded `first-light/boot.ts` while `boot.start-view` ran on `gen0`, so `attachFirstLight` ran right when `sendRing` + `ringReady.resolve()` settled. Two race defects remained:

1. **Ungrounded `h = 0` arrival teleport:** `first-light/boot.ts` called `app.readCurrentView()` before `app.readLiveView()`. When `sim` had not yet published its first grounded tick (`viewScratch.tick === 0`), `readCurrentView()` fell back to `lastView` (`h = 0` from `applyStartView`), causing `first-light` to post `{ type: 'teleport', pos: { ..., h: 0 }, look }` behind `setRing` — snapping a grounded or already-moving player back to ungrounded spawn.
2. **Input-listener teardown & test race:** `flags/first-light.ts` gated input listeners on `app.ringReady` and removed them before deferred framing settled; additionally, `walk-mechanics.browser.test.ts` opted out of `no-app-sector-link-landing` and `no-expedition-journal` (#6274) but left `first-light` enabled and did not await `active.app.ringReady`.

## Changes

- **`apps/web/src/first-light/boot.ts`** & **`apps/web/src/first-light/helpers.ts`** (extracted stylesheet ref-counting & pose/send helpers while keeping `FIRST_LIGHT_CSS` / `FIRST_LIGHT_STYLE_ID` in `boot.ts` under the 600 LOC cap):
  - Prefer grounded `app.readLiveView()` over `app.readCurrentView()` when choosing arrival pose.
  - When `readLiveView()` returns `null` (`sim` has not yet grounded the player), never emit a premature `h = 0` `teleport`; instead defer one-shot arrival framing to the first grounded `sim` `'view'` message (cancelled cleanly on dismiss, stop, ring swap, user input, or movement).
  - Add `shouldSkipArrivalFraming?: () => boolean` and re-check both live user input and horizontal movement (`> 0.05 m`) right before emitting `teleport`.
- **`apps/web/src/flags/first-light.ts`**: keep passive `{ once: true }` `keydown`/`pointerdown` listeners live across deferred framing when `app.ringReady && win` is present, pass live `shouldSkipArrivalFraming: () => userActed` to `attachFirstLight`, and clean up on `stop()`.
- **`apps/web/src/skeleton/walk-mechanics.browser.test.ts`**: opt out of `no-first-light` alongside `no-app-sector-link-landing,no-expedition-journal` and `await active.app.ringReady` before polling live views.
- **`apps/web/src/first-light/first-light.test.ts`**, **`apps/web/src/flags/first-light.test.ts`**, & **`apps/web/src/integration/start-view-decouple.test.ts`**: add/update unit tests covering ungrounded `readLiveView() === null` deferral to grounded `sim` `'view'`, cancellation on late `keydown` before grounded view, and horizontal-movement abort during target selection.

## Verification

- **Stage 1 off-GPU (`61217c5cb`, `0` Chromium):** `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none` -> `pnpm check passed on 61217c5cb in 32 s` (`repo checks` `24/24` in `3.9 s`, `@arcward/web:test:node` `473/473` files / `2,887/2,887` tests, `bundle-budget: passed`).
- **Stage 2 full browser (`2d2033b61`, merged onto `origin/main@985112e5c`, default `maxWorkersCap: 1`, `0` reruns):**
  - `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict` -> **`pnpm check passed on 2d2033b61 in 124 s`**:
    - `repo checks` (`24/24`, `layers..ratchets`): passed in `4.6 s`
    - `typecheck, lint, Node tests, and build (affected)`: `4/4` in `25.6 s` (`@arcward/web:test:node` `473/473` files / `2,887/2,887` tests, `[worklet-dist] jsAssets=670 preloads=8 bootClosure=71 renderClosureGz=128338 defaultPassesClosureGz=346161`)
    - `bundle-budget ratchet (post-build)`: `passed`
    - `@arcward/collector` + `@arcward/web:test:browser` (`0` cached, `0` reruns): `3/3` in `93.2 s` (`chromium-isolated` `144/144` files / `504/504` tests incl. `src/skeleton/walk-mechanics.browser.test.ts` `1/1` in `5187 ms` and `src/first-light/first-light.browser.test.ts` `2/2` in `12 ms`; `chromium` `22 passed | 1 skipped (23)` files / `75 passed | 2 skipped (77)` tests).
  - **`Workers Builds: arcward`**: `completed / success` on `2d2033b61`.
