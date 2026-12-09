# 2026-12-08 — Fix `#988`: signal-cairns standalone `readView` and full-viewport marker layer

- **Tool / Model:** `antigravity gemini-4-neon` (`@terrain-fix`)
- **Issue:** Closes #988 (`bug(ui,web): signal-cairns standalone readView, late-mount ready handshake, and backdrop-filter marker layer`)
- **Branch:** `antigravity/fix-988-cairns-standalone-layer`

## Context & Status on `origin/main`

Prior PR `#963` (`1726be3`, closing `#959`) already landed item 1 of `#988` (`SIGNAL_CAIRNS_READY_EVENT` late-mount handshake and replay in `packages/ui/src/panels/cairns/panel.ts` and `apps/web/src/cairns/boot.ts`). Two live-page bugs from `#988` remained when loading `?flags=signal-cairns` standalone (without `?flags=ui-atlas-and-waypoints`):

1. **Missing standalone `readView` projection:** `packages/ui/src/panels/cairns/panel.ts` gated both `projectMarkers()` and its rAF loop strictly on `api.readViewSnapshot`, which is only attached by `?flags=ui-atlas-and-waypoints`. Standalone `?flags=signal-cairns` could never project markers on screen.
2. **Shrunk `backdrop-filter` containing block:** `.aw-cairn-markers-layer` (`position: fixed; inset: 0`) was appended inside `.aw-panel.aw-p-cairns`, which inherits `backdrop-filter: blur(14px) saturate(1.25)` from `.aw-panel`. In CSS, a non-`none` `backdrop-filter` creates a containing block for `position: fixed` descendants, shrinking the marker layer to the bottom-left button box instead of the full viewport.

## Changes

- [`packages/ui/src/panels/cairns/types.ts`](../../packages/ui/src/panels/cairns/types.ts):
  - Added optional `readonly readView?: ((out: ViewState) => boolean) | null` to `SignalCairnsPanelDetail` (additive, zero breaking changes).
- [`packages/ui/src/panels/cairns/panel.ts`](../../packages/ui/src/panels/cairns/panel.ts):
  - Stored `eventReadView` from `SignalCairnsPanelDetail.readView` (cleared on `{ active: false }` and `destroy()`), using `api.readViewSnapshot` when present and falling back to `eventReadView` in `projectMarkers()`, `frame()`, and `syncLoop()`.
  - Mounted `.aw-cairn-markers-layer` directly on `el.closest('.aw-ui') ?? doc.body` (outside `.aw-panel`'s `backdrop-filter` containing block) so `position: fixed; inset: 0` spans the full viewport.
  - Added `.aw-cairn-markers-layer[hidden] { display: none; }` and `.aw-ui.aw-clean .aw-cairn-markers-layer, html.aw-clean .aw-cairn-markers-layer { display: none; }`, toggled `markersLayer.hidden` on deactivate/re-activate, and removed `markersLayer` cleanly in `destroy()`.
  - Added `destroyed` guards in `dispatchAction()` and `openComposer()`.
- [`apps/web/src/cairns/boot.ts`](../../apps/web/src/cairns/boot.ts):
  - Added a single reusable lock-free `readView(out: ViewState): boolean` callback backed by `app.readLiveView()` → `app.readCurrentView?.()` → finite `lastViewPos` / `lastViewLook` (with `DEFAULT_FOV_RAD` and `stopped` guard), delivered on every active `SIGNAL_CAIRNS_EVENT` (including `SIGNAL_CAIRNS_READY_EVENT` replays) and cleared with `readView: null` on deactivation/`stop()`.
- Regression tests:
  - [`packages/ui/src/panels/cairns/cairns.browser.test.ts`](../../packages/ui/src/panels/cairns/cairns.browser.test.ts): verified `.aw-cairn-markers-layer` parent (`.aw-ui`, outside `.aw-panel`), full-viewport bounding rect, `.aw-ui.aw-clean` hiding, deactivate/re-activate toggling, `destroy()` removal, and standalone `detail.readView` projection + rAF rotation + stop cleanup when `api.readViewSnapshot` is omitted.
  - [`apps/web/src/flags/signal-cairns.browser.test.ts`](../../apps/web/src/flags/signal-cairns.browser.test.ts): verified end-to-end standalone `?flags=signal-cairns` marker projection without `api.readViewSnapshot` across both `app.readLiveView()` and `app.readCurrentView()` fallback.
  - [`apps/web/src/cairns/boot.test.ts`](../../apps/web/src/cairns/boot.test.ts): verified `readView` delivery on `SIGNAL_CAIRNS_READY_EVENT` replay, pose population with `DEFAULT_FOV_RAD`, and `{ active: false, readView: null }` cleanup on `stop()`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `@arcward/ui` `typecheck` & `lint` (`91` files, `0` issues): PASS
- `@arcward/web` `typecheck` (browser + node) & `lint` (`175` files, `0` issues): PASS
- `@arcward/ui` Node Vitest: **17/17** files, **78/78** tests PASS
- `@arcward/ui` Chromium isolated (`cairns.browser.test.ts` + `mount.browser.test.ts`): **2/2** files, **27/27** tests PASS (`dormant=0.0001 ms/frame`, `panelUpdate(12)=0.0144 ms` vs `0.200 ms` budget)
- `@arcward/web` Node Vitest (`src/cairns/`): **2/2** files, **6/6** tests PASS
- `@arcward/web` Chromium isolated (`src/flags/signal-cairns.browser.test.ts`): **1/1** file, **3/3** tests PASS
- `@arcward/web` `vite build`: PASS (`368 ms`)
