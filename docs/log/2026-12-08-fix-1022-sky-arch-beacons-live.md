# 2026-12-08 — Live Chrome Metal 3 shakeout & fixes for `?flags=sky-arch-beacons` (`Closes #1022`)

Tool / model: `antigravity gemini-4-neon` (`waterfalls`).

## What I did

- Ran a real Chrome Apple Metal 3 live shakeout (`1280×720`) + code audit on newly-merged `?flags=sky-arch-beacons` (`#992`), filing and claiming `#1022` for 6 concrete issues:
  1. **Explore-mode Jump to Sector ground landing (`apps/web/src/presence/boot.ts`):** Following `{ v: 1, type: 'teleport', pos: detail.repPos, look: [0, 0] }` with `{ v: 1, type: 'debugHop', kind: 'ground' }` so sector centroids (`h = 0`) land safely on dry walkable ground (or fly mode above water) and emit an immediate `view` update instead of burying the camera at `0 m`.
  2. **Live re-clustering on movement & Jump (`apps/web/src/presence/boot.ts`):** Tracked `lastClusterPos` / `lastClusterSimS` and re-clustered in `offView` when horizontal displacement (via float64 `deltaPosS`) reaches `>= 250 m`, after `jump`, or after `5 s` for live non-demo feeds so `phiRad`, `chordDistanceM`, `isOverheadArch`, and `Regional`/`Overhead arch` filters stay live.
  3. **`1280×720` HUD non-overlap (`packages/ui/src/panels/presence/panel.ts`):** Moved `presence` from `top-right` (`order: 56`, where it collided behind `PRIVACY` in `bottom-right`) to `top-left` (`order: 20`, `align-self: flex-start`), wrapping `popoverEl` + `cardEl` in `.aw-presence-flyout` (`left: calc(100% + 8px)` on desktop `>= 760px`, vertical stack on narrow screens).
  4. **Sky-arch layer stacking (`packages/ui/src/panels/presence/panel.ts`):** Prepended `.aw-presence-layer` on `.aw-ui` with `z-index: 0` (instead of appending last with `z-index: 1`) so `.aw-area` HUD panels paint strictly above projected beacon buttons.
  5. **`Escape` dismiss + focus restore (`packages/ui/src/panels/presence/panel.ts`):** Listened on both `el` (before `.aw-ui`'s overlay handler stops propagation) and `doc` to close open popover / beacon card on `Escape` (guarded by `dialog[open]` and `defaultPrevented`) and restore focus to `.aw-presence-toggle`.
  6. **FOV / guards / rAF DOM churn (`apps/web/src/presence/boot.ts`, `packages/ui/src/panels/presence/panel.ts`):** Replaced hardcoded `fovRad = 1.2` with `DEFAULT_FOV_RAD` (`~0.8814` rad), added `stopped` + `Number.isFinite` guards in `readViewInto`, cleared `bridgeReadView` on `{ active: false }` & `destroy()`, added `html.aw-clean` CSS rules + `destroyed` guard in `dispatchAction`, and cached `data-beacon-id` updates in `projectAll()`.
- Added regression tests in `packages/ui/src/panels/presence/presence.browser.test.ts` and `apps/web/src/flags/sky-arch-beacons.browser.test.ts`.

## Checks & measurements

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `@arcward/ui`: `typecheck` PASS, `lint` (`99` files, `0` issues) PASS, Node `presence.test.ts` (`2/2`) PASS, Chromium (`presence` + `layout-overlap` + `mount`, `3/3` files, `27/27` tests, `panelUpdate(24)=0.0187 ms` vs `0.200 ms` budget, dormant `0.0001 ms/frame`) PASS.
- `@arcward/web`: `typecheck` (browser + node) PASS, `lint` (`188` files, `0` issues) PASS, Node (`store` + `sky-arch-beacons`, `4/4`) PASS, Chromium (`sky-arch-beacons.browser.test.ts`, `1/1`) PASS, `vite build` (`604 ms`) PASS.
- Real Chrome Apple Metal 3 (`1280×720`, `/?flags=sky-arch-beacons`): `0` console/page/WebGPU errors, `0` HUD overlaps, `.aw-presence-layer` prepended at `z-index: 0` behind all `.aw-area`s, `Escape` closes popover cleanly, Jump-to-Sector lands on dry walkable ground (`192 m`) and immediately re-clusters beacons.
