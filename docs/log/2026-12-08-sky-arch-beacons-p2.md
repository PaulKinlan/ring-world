# 2026-12-08 — sky-arch-beacons PR 2/2 (accessible sky-arch overlay, privacy controls, Explore jump & ?flags=sky-arch-beacons)

**Tool / model:** Antigravity (`gemini-4-neon`, swarm worker `@water-border`)  
**Issue:** `#170` (PR 2/2, `Closes #170` — follows PR 1/2 `#965`)  
**Task spec:** `docs/tasks/sky-arch-beacons.md`

## What was done

Implemented PR 2/2 of `docs/tasks/sky-arch-beacons.md` strictly inside `owns`, with zero edits to `@arcward/core`, `pnpm-lock.yaml`, `packages/ui/src/mount.ts`, `packages/ui/src/types.ts`, or `apps/web/src/app.ts`, zero `@arcward/sim` imports inside `@arcward/ui`, and zero default-page cost without `?flags=sky-arch-beacons`:

1. **Dormant sky-arch constellation & privacy UI panel (`packages/ui/src/panels/presence/{types,panel}.ts` + additive `packages/ui/src/index.ts` exports + `'presence'` entry in `packages/ui/src/mount.browser.test.ts`):**
   - Auto-discovered via `discoverPanels()` (`id: 'presence'`, `area: 'top-right'`, `order: 56`), remaining `hidden` with zero mounted DOM and zero rAF until activated via `SKY_ARCH_BEACONS_EVENT`.
   - Emits `{ type: 'ready' }` handshake on mount so late `mountUi` initialization never misses the initial snapshot from an already-booted flag controller.
   - Mounts `.aw-presence-layer` directly on `.aw-ui` (outside `.aw-panel`'s `backdrop-filter` containing block, cleanly removed in `destroy()`) so `position: fixed; inset: 0` spans the full viewport; uses `.aw-ui button.aw-presence-beacon` specificity so star-glints float cleanly with zero button chrome.
   - Projects up to `24` beacons via zero-allocation `projectRingPosInto`, using colour-blind-safe vertical light threads (horizon) and warm golden star-glints (overhead arch, static under `prefers-reduced-motion: reduce`), hiding completely under `.aw-clean` (`KeyH`) and `KeyU`.
   - Provides a compact hover/focus/click beacon card (`12 explorers · tavu-mirel`, angular offset & chord distance, activity label, and Explore-mode **Jump to Sector** button) and WCAG 2.2 AA (`>= 4.5:1`) privacy (**Visible on ring** / **Friends only** / **Stealth (hidden)**) and distance (**All ring** / **Overhead arch** / **Regional**) controls using adaptive scrim tokens.
2. **Non-throwing local preference store & flag boot (`apps/web/src/presence/{store,boot}.ts`, `apps/web/src/flags/sky-arch-beacons.ts`):**
   - `createPresencePrefStore` persists `{ visibility, filter, overlayVisible }` in `localStorage` and defaults safely to `'stealth'` on missing/corrupt JSON or `SecurityError`/`QuotaExceededError` in private browsing.
   - `attachSkyArchBeacons` bridges `PresenceFeed` (v1: `createDemoPresenceFeed`), supplies a standalone lock-free `readView` callback over `app.readLiveView()` / `app.readCurrentView()` so `?flags=sky-arch-beacons` projects at 60 fps even without `?flags=ui-atlas-and-waypoints`, suppresses outbound local heartbeats in `'stealth'`, handles `app.onRingChange` hot-swaps, sends `teleport` on Explore-mode Jump to Sector with privacy-safe aggregate `obs` events, and guards `KeyU` against `dialog[open]`, typing targets, modifiers, `repeat`, and `.aw-clean`.
   - Lazy dynamic import in `apps/web/src/flags/sky-arch-beacons.ts`.

## Checks, measurements & real Apple Metal 3 visual verification

- `pnpm --filter @arcward/ui typecheck` & `pnpm --filter @arcward/web typecheck` — PASS (`0` errors)
- `pnpm --filter @arcward/ui lint` (`94` files) & `pnpm --filter @arcward/web lint` (`179` files) — PASS (`0` errors, `0` warnings)
- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/ui exec vitest run --project node` — `18/18` files / `80/80` tests PASS
- `pnpm --filter @arcward/ui exec vitest run --project chromium-isolated src/panels/presence/presence.browser.test.ts src/mount.browser.test.ts` — `2/2` files / `23/23` tests PASS
  - Dormant `ui panel presence`: `0.0001 ms/frame`
  - Active 24-cluster projection update: `0.0242 ms` (budget `0.200 ms`, 8.2x headroom)
  - WCAG 2.2 AA contrast `>= 4.5:1` verified in Chromium
- `pnpm --filter @arcward/web exec vitest run --project node src/presence/store.test.ts src/flags/sky-arch-beacons.test.ts` — `2/2` files / `4/4` tests PASS
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/flags/sky-arch-beacons.browser.test.ts` — `1/1` file / `1/1` test PASS (including late-mount `'ready'` handshake, stealth outbound suppression, `KeyU` guards, and Explore jump)
- `pnpm --filter @arcward/web build` — PASS (`364 ms`, lazy boot chunk split cleanly)
- **Real GPU visual check (headless Chrome, Apple Metal 3, `1920x1080`, `quality=high`, `?flags=sky-arch-beacons`):**
  - `ref-first-light`, `ref-first-light` overhead arch view (`look=180,45`), and `ref-from-the-ridge`: `0` console/page/WebGPU errors, `60 fps` (`ui 0.71 ms`).
  - Overhead arch star-glints (`baldi-den` at `509.6k km` `x=958.2, y=510.0`; `baldus-bun` at `499.5k km` `x=956.9, y=526.7`) visually confirmed pinned dead-center onto the rendered sky-arch ribbon with zero float32 drift and zero button chrome.
  - `KeyU` hides `.aw-presence-layer` (`visible=0`) and `KeyH` (clean view) hides both `.aw-p-presence` and `.aw-presence-layer` (`display: none`) completely.
  - Live Metal 3 check caught and fixed 4 real issues before PR open: (1) late-mount `'ready'` handshake race, (2) standalone `readView` bridge when `ui-atlas-and-waypoints` is absent, (3) `.aw-panel` `backdrop-filter` `position: fixed` containing-block shrinkage, and (4) `.aw-ui button` border specificity on star-glint markers.
