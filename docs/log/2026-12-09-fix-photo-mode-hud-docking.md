# 2026-12-09 — Fix Photo Mode HUD Overlap, Hide HUD Toggle & Escape Close

- **Agent:** `[antigravity gemini-4-neon]` (`visual-qa`)
- **Branch:** `antigravity/fix-photo-mode-hud-docking`
- **Scope:** `apps/web/src/photo-mode/{ui.ts,boot.ts,photo-mode.test.ts}`, `docs/log/2026-12-09-fix-photo-mode-hud-docking.md`

## Problem Observed on Real Chrome Apple Metal 3

During the live 500-PR Apple Metal 3 visual sweep (`?flags=photo-mode`, `1440×900`), opening Photo Mode (`Shift+P`) surfaced three concrete HUD/UX defects:

1. **Bottom-right overlap:** `.aw-photo-drawer` used `position: absolute; right: 1rem; bottom: 1rem`, stacking directly on top of the `PRIVACY · Telemetry: On` card (`[data-panel="telemetry-notice"]`). Docking inside `.aw-area.aw-bottom-right` also proved untenable because the ~300 px tall drawer collided vertically with the top-right `PERFORMANCE` panel (`60 px` overlap at `1440×900` and worse at `1280×720`).
2. **`Hide HUD` visual no-op:** `@arcward/ui` hides `.aw-area` panels in JS (`mount.ts`), not via `.aw-clean` CSS rules, so Photo Mode's default `Hide HUD: ON` state left all 8 core HUD panels visible behind the drawer.
3. **`Escape` failed to close Photo Mode:** `packages/input/src/capture.ts` registers its `window` `keydown` listener at boot in the bubble phase and calls `e.preventDefault()` on `Escape` (`releasePointer`), so `photo-mode/boot.ts`'s later bubble-phase listener saw `e.defaultPrevented === true` and ignored `Escape`.

## Changes Made

1. **`apps/web/src/photo-mode/ui.ts`**
   - Centered `.aw-photo-drawer` at bottom-center (`left: 50%; bottom: 1rem; transform: translateX(-50%); width: min(22rem, calc(100vw - 2rem))`) with `data-panel="photo-mode"` and `.aw-photo-drawer[hidden] { display: none; }`.
   - Added `html.aw-photo-hide-hud` CSS rule hiding `.aw-ui .aw-area > :not(.aw-photo-drawer)`, `.aw-lock-hint`, and `.aw-restore` (without touching `.aw-ui[hidden]` per `#5106`), toggled via `doc.documentElement?.classList?.toggle('aw-photo-hide-hud', state.active && state.hideHud)` in `sync()` and cleaned up in `dispose()`.
   - Synced `drawer.hidden = !state.active` alongside `overlay.hidden`.
2. **`apps/web/src/photo-mode/boot.ts`**
   - Registered and removed the `window` `keydown` listener in the **capture phase** (`true`) so `Escape` closes Photo Mode cleanly before boot-time `capture.ts` calls `e.preventDefault()`, while preserving all `#5106` guards (open modals, editable/Shadow DOM inputs, IME, repeat, modifiers).
3. **`apps/web/src/photo-mode/photo-mode.test.ts`**
   - Added unit coverage for bottom-center drawer CSS, `data-panel="photo-mode"`, `drawer.hidden`, `html.aw-photo-hide-hud` lifecycle (`sync` ON/OFF + `dispose`), and capture-phase `Escape` precedence over a boot-time bubble `preventDefault()` listener.

## Verification & Measurements

- **Live Chrome Apple Metal 3 (`channel: 'chromium'`, `--enable-unsafe-webgpu --use-angle=metal`, `/r/velvet-ridge/ba-bil/-4980.036,-5.529?t=0.38&look=0,-4&class=great&flags=photo-mode,models`):**
  - **`1440×900`:**
    - `Hide HUD: ON` (`Shift+P`): `hideHudClass: true`, `drawerVisible: true`, `otherVisiblePanels: []` (0 other HUD panels visible).
    - `Hide HUD: OFF`: `visiblePanelsCount: 8`, `overlaps: []` (`drawerBox: l=544..r=896, t=583..b=884`; `219 px` clear of `TIME`, `220 px` clear of `PRIVACY`, `115 px` clear of `PERFORMANCE`).
    - `Escape`: `hideHudClass: false`, `cleanClass: false`, `overlayHidden: true`, `drawerHidden: true`, `privVisible: true`, `err=0`.
  - **`1280×720`:**
    - `Hide HUD: ON`: `hideHudClass: true`, `drawerVisible: true`, `otherVisiblePanels: []`.
    - `Hide HUD: OFF`: `visiblePanelsCount: 8`, `overlaps: []` (`drawerBox: l=464..r=816, t=403..b=704`; `139 px` clear of `TIME`, `140 px` clear of `PRIVACY`).
    - `Escape`: `hideHudClass: false`, `cleanClass: false`, `overlayHidden: true`, `drawerHidden: true`, `privVisible: true`, `err=0`.
  - Visual screenshots inspected directly across all states (`0` overlaps, `0` console/page errors).
- **Local automated checks:**
  - `node tools/check/src/cli.ts`
  - `biome check apps/web/src/photo-mode/`
  - `tsc -p apps/web/tsconfig.json --noEmit` & `tsc -p apps/web/tsconfig.node.json --noEmit`
  - `vitest run --root apps/web --project node src/photo-mode/photo-mode.test.ts`
  - `vite build apps/web`
