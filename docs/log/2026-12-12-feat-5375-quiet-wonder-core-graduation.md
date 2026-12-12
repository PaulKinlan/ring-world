# Wave 32 Final Critical Path: Quiet Wonder & M3/M4 Core Graduation (`web-quiet-wonder-core-graduation`, Refs #5375, Refs #4853)

- **Date:** 2026-12-12
- **Branch:** `antigravity/feat-5375-quiet-wonder-core-graduation`
- **Decisions:** `2026-12-12-quiet-wonder-discovery-loop`, `2026-12-12-minimal-default-hud`, `2026-12-12-deep-sweep-serene-core-and-pruning`

## What changed

1. **Core/Living-Ring Pass Graduation (`apps/web/src/flags/*.ts`):**
   - Added [`apps/web/src/flags/hero-landmarks.ts`](apps/web/src/flags/hero-landmarks.ts) (`hero-landmarks`, `defaults: { group: 'living-ring', order: 10 }`) to graduate Builder monoliths, transit portals & dusk trailhead beacons onto default bare `/`.
   - Added [`apps/web/src/flags/habitat-lights.ts`](apps/web/src/flags/habitat-lights.ts) (`habitat-lights`, `defaults: { group: 'living-ring', order: 11 }`) to graduate nocturnal horizon settlements and ridgeway lights (`0` GPU draw calls in daylight `sunVis > 0.35`, skipped cleanly on `lowStart`, toggleable via `?flags=no-habitat-lights`).
   - Graduated [`apps/web/src/flags/web-season-look.ts`](apps/web/src/flags/web-season-look.ts) (`season-look`, `defaults: { group: 'living-ring', order: 12 }`) alongside `living-ring` high defaults with `lowStart` skip and `?flags=no-season-look`.
   - Graduated [`apps/web/src/flags/web-vista-hunts.ts`](apps/web/src/flags/web-vista-hunts.ts) and [`apps/web/src/flags/web-first-lap.ts`](apps/web/src/flags/web-first-lap.ts) with `defaultEnabled: true` behind idle-yielded lazy boot (`mountLazyFlag`) and bare-`/` initial tucking (`initialVisible: explicit`), keeping standalone triggers visible on explicit `?flags=vista-hunts` / `?flags=first-lap`.
   - Added Flag Hub metadata to [`apps/web/src/flags/web-arch-telescope.ts`](apps/web/src/flags/web-arch-telescope.ts) while keeping `?flags=arch-telescope` opt-in.

2. **Tucked Bare-`/` Discovery & Goals + `first-light:next` (`apps/web/src/tool-dock/discovery-goals.ts`, `vista-hunts/`, `first-lap/`):**
   - Added `initialVisible: false` support, close/re-tuck controls, `arcward:open-vista-hunts` / `arcward:open-first-lap` handlers, and complete Clean View CSS selectors (`html.aw-clean`, `body.aw-clean`, `.aw-clean`, `body:has(.aw-ui.aw-clean)`) in `vista-hunts/ui.ts`, `vista-hunts/boot.ts`, `first-lap/ui.ts`, and `first-lap/boot.ts`.
   - Added [`apps/web/src/tool-dock/discovery-goals.ts`](apps/web/src/tool-dock/discovery-goals.ts) grouping `vista-hunts`, `first-lap`, and zero-reload `waypoints` inside one collapsed-by-default `<details class="aw-tooldock-discovery">` section in `Tools` (`/`), surfacing opt-in `arch-telescope` in `Explore`, and mounting one quiet 1-line dismissible continuation banner (`.aw-fl-next`) only after `first-light:next` fires.

3. **Docs & Default Flags Bookkeeping:**
   - Regenerated `README.md` via `pnpm --filter @arcward/web flags:doc` (`281 flags, 84 on by default`; `DOCKED_TOOLS_DEFAULT_FLAGS` remains `['a11y-settings']`).

## Verification

- **Off-GPU check (Part 1):** Pending run on committed head.
- **Browser & Apple Metal 3 hardware frame timings (Part 2):** Pending `[chromium-slot]`.
