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
- **`apps/web/src/flags/first-light.ts`**: attach passive `{ once: true }` `keydown`/`pointerdown` listeners whenever `window` is present, pass live `shouldSkipArrivalFraming: () => userActed` to `attachFirstLight`, and clean up on `stop()`.
- **`apps/web/src/skeleton/walk-mechanics.browser.test.ts`**: opt out of `no-first-light` alongside `no-app-sector-link-landing,no-expedition-journal` and `await active.app.ringReady` before polling live views.
- **`apps/web/src/first-light/first-light.test.ts`** & **`apps/web/src/flags/first-light.test.ts`**: add unit tests covering ungrounded `readLiveView() === null` deferral to grounded `sim` `'view'`, cancellation on late `keydown` before grounded view, and horizontal-movement abort during target selection.

## Verification

- Stage 1 off-GPU (`--browser=none`, `0` Chromium): pending.
- Stage 2 browser (`pnpm check --strict` default `maxWorkersCap: 1` incl. `walk-mechanics.browser.test.ts` & `first-light.browser.test.ts`): pending exclusive `[chromium-slot]`.
