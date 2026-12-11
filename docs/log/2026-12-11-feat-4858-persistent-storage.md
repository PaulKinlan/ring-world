# 2026-12-11 — Request Browser Persistent Storage for Local Saves (`Closes #4858`)

- **Date:** 2026-12-11
- **Tool / Model:** Antigravity (`gemini-flash-next`, swarm role `player-controller`)
- **Issue:** `Closes #4858` (`Local saves can be evicted: ask the browser for persistent storage`)
- **Branch:** `antigravity/feat-4858-persistent-storage` (off `origin/main` `8b8307db5`)

## Summary of Changes

1. **`apps/web/src/save-registry/persistence.ts`:**
   - Added `createStoragePersistenceController` and default session helpers (`checkStoragePersistence`, `requestPersistentStorageOnce`, `requestPersistentStorage`, `subscribeStoragePersistence`, `getStoragePersistenceSnapshot`).
   - Requests `navigator.storage.persist()` at most once per session after the first meaningful player save (checking `navigator.storage.persisted()` first to emit `'already-granted'` cleanly without redundant prompts).
   - Emits telemetry grant-rate counters (`storage.persist.attempt`, `storage.persist.granted`, `storage.persist.denied`, `storage.persist.already_granted`, `storage.persist.unsupported`, `storage.persist.error`) and structured `obs.event('storage.persist', { outcome, granted, trigger, reason })` events.
2. **Meaningful-Save Hooks (`digging`, `building`, `journal`, `cairns`, `world-markings`, `artifacts`, `echo-stones`, `arcward:postcard`):**
   - Trigger `requestPersistentStorageOnce(reason)` only when real browser persistence (OPFS/IDB/localStorage, excluding memory fallback) commits non-empty player creations (`entries.length > 0`, `parts.length > 0`, non-`province` journal entries, or CRDT `ops.length > 0`), so passive bare-`/` boot writes never prompt prematurely.
3. **Options UI (`apps/web/src/save-registry/persistence-ui.ts` + lazy `apps/web/src/skeleton/wire.ts` hook):**
   - Watches `dialog.aw-opt-dialog` to render a `Browser Storage` status + `"Ask browser to keep saves"` button inside both `#aw-options-drawer-dialog` and `@arcward/ui` Options `.aw-opt-grid` while staying zero-overlap with `stores.ts`, `world-file/`, and `options-drawer/boot.ts`.
   - Listens to `'arcward:postcard'` and hides the ask button once granted or unsupported; zero `innerHTML`, zero `!important`, full `forced-colors: active` support, and ref-counted style teardown.

## Verification

- Focused Node `--repeats 5` (`persistence.test.ts`, `stores.test.ts`, `bundle-diet.test.ts`, `bare-launchers.test.ts`): passed (`4/4` files, `20/20` tests × 5, `18.55 s`).
- Uncached off-GPU `pnpm check --browser=none` (`49b11fe98` merged): passed in `29 s` (`19/19` repo checks, `4/4` Turbo tasks `21.654 s`: `@arcward/web` `lint` `1,115` files, `typecheck`, `build`, `test:node` `307/307` files / `1,775/1,775` tests in `18.79 s`).
- Full uncached `[chromium-slot]` `pnpm check` on `c6fe951f8` (merged latest `origin/main`): `pnpm check passed on c6fe951f8 in 74 s` (`0` cached; `19/19` repo checks `3.6 s`; `typecheck, lint, Node tests, and build (affected)` `4/4` tasks `14.8 s`, `@arcward/web:test:node` `313/313` files / `1,824/1,824` tests; `@arcward/web:test:browser` `55.0 s`, `chromium-isolated` `105/105` / `298/298` + `vitest.copy.config.ts` `22 passed | 1 skipped (23)` / `72 passed | 2 skipped (74)`).
