# 2026-12-16 — Modularize `ring-atlas/boot.ts` & Graduate Allowlist (#6926)

- **Task:** `#6926` (`Refs #5374`)
- **Branch:** `antigravity/web-ring-atlas-boot-split-6926`

## Changes
Split `apps/web/src/ring-atlas/boot.ts` (`1,865` LOC) cleanly into cohesive, acyclic submodules strictly `<= 600` LOC under `apps/web/src/ring-atlas/boot/` while preserving every existing named export (`ATLAS_CSS`, `RingAtlasController`, `AttachRingAtlasOptions`, `attachRingAtlas`) identically from `boot.ts`:

- `apps/web/src/ring-atlas/boot.ts` (`580` LOC) — Controller state, HUD lifecycle (`setOpen`, `toggleOpen`, `teleportToCoord`, `recenterOnExplorer`, `saveCurrentBookmark`, `deleteBookmark`, `exportJson`, `importJson`, `stop`), journey section integration, and clean re-exports.
- `apps/web/src/ring-atlas/boot/types.ts` (`89` LOC) — Public `RingAtlasController` / `AttachRingAtlasOptions` types and internal DOM ref / explorer pose / target interfaces.
- `apps/web/src/ring-atlas/boot/styles.ts` (`484` LOC) — Verbatim `ATLAS_CSS` (incl. `@media (forced-colors: active)`, responsive coarse/mobile queries, clean-view hiding, zero `!important`) and ref-counted `<style>` injection (`acquireStyle`, `releaseStyle`).
- `apps/web/src/ring-atlas/boot/utils.ts` (`186` LOC) — SVG/DOM helpers (`createSvgEl`, `addChildren`, `mkBtn`, `safeCall`, `dispatchDocEvent`), ring dimension & SVG coordinate projection, explorer pose reader, and clipboard fallback helper.
- `apps/web/src/ring-atlas/boot/map-render.ts` (`234` LOC) — Strip-map SVG renderer (`renderAtlasMap`) drawing O'Neill `3+3` land/window sectors, filtered landmark pins, explorer marker, journey route overlay, target marker, legend, sector summary, and readout.
- `apps/web/src/ring-atlas/boot/panels.ts` (`240` LOC) — Header badges, filtered landmarks list, Featured Worlds card grid, and personal bookmarks list renderers.
- `apps/web/src/ring-atlas/boot/dom.ts` (`294` LOC) — Zero-`innerHTML` trigger button and `<dialog>` DOM assembly (`buildAtlasDom`).
- `apps/web/src/ring-atlas/boot/events.ts` (`143` LOC) — Dialog, capture-phase `Escape` / `Alt+Shift+Z` toggle, `arcward:open-ring-atlas`, and cross-tab `storage` listener wiring & teardown (`bindAtlasEvents`).
- `apps/web/src/ring-atlas/boot/barrel.test.ts` (`68` LOC) — Barrel export parity, CSS forced-colors/no-`!important`, `<= 600` LOC, and acyclic import DAG unit tests.
- `tools/check/src/ratchets/god-files-allowlist.json` — Graduated `"apps/web/src/ring-atlas/boot.ts": 1865` out of the allowlist (`-1,865` cap LOC).

## Verification
- **Stage-1 off-GPU (`--strict --browser=none`):** passed in `42 s`:
  - `repo checks`: `24/24` passed in `5.3 s` (including `max-loc`, `dead-code`, `ip-hygiene`, `no-innerhtml`, `ui-hygiene`, `hud-z-ladder`, `ratchets`).
  - `typecheck, lint, Node tests, and build (affected)`: passed in `36.4 s` (`@arcward/tool-check` `33/33` files / `240/240` tests, `@arcward/web:test:node` `481/481` files / `2936/2936` tests incl. `src/ring-atlas/` `3/3` files / `17/17` tests).
  - `bundle-budget ratchet (post-build)`: passed.
- **Stage-2 full `pnpm check` (Chromium, default worker cap):** executed on latest committed HEAD with `origin/main` merged cleanly; exact commit SHA and per-suite pass counts posted on the PR check comment (`pnpm check passed on <short sha>`).
