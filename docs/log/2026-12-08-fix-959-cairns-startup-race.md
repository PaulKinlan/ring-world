# 2026-12-08: Fix `signal-cairns` vs `mountUi` async startup race (#959)

- **Tool / Model:** Antigravity (`hydrogen-l-tf-xhigh`)
- **Issue:** `#959` (`bug`, `found`, `size-S`)
- **Branch:** `antigravity/fix-959-cairns-startup-race`

## What changed

1. **`packages/ui/src/panels/cairns/types.ts`** & **`packages/ui/src/index.ts`**:
   - Added and exported `SIGNAL_CAIRNS_READY_EVENT` (`'arcward:signal-cairns-ready'`).
2. **`packages/ui/src/panels/cairns/panel.ts`**:
   - Dispatches `SIGNAL_CAIRNS_READY_EVENT` synchronously on `document` immediately after attaching its `SIGNAL_CAIRNS_EVENT` listener.
3. **`apps/web/src/cairns/boot.ts`**:
   - Subscribes to `SIGNAL_CAIRNS_READY_EVENT` (cleaned up on `stop()`) and invokes `publish()` so `mountUi()` finishing after `loadRing()` still hydrates **Place Cairn**, persisted cairns, counts, and `?cairn=` arrival previews.
4. **Regression tests**:
   - `packages/ui/src/panels/cairns/cairns.browser.test.ts`
   - `apps/web/src/flags/signal-cairns.browser.test.ts`

## Verification (in progress)

- Running `biome`, `typecheck`, `vitest` (`node` + `chromium-isolated`), `@arcward/web build`, `tools/check`, and live Cloudflare Preview `?flags=signal-cairns` check.
