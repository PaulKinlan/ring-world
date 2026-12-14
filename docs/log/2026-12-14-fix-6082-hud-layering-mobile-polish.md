# 2026-12-14 — `fix(web,ui)` HUD Layering, Mobile `390x844` Polish & Discovery Observer (`#6082`)

- **Branch:** `antigravity/fix-6082-hud-layering-mobile-polish`
- **Issue:** `#6082`
- **Status:** In progress (Draft PR opened to secure claim; fixing HUD z-ladder elevation, `390x844` top-center collisions, `>= 44 px` coarse/mobile touch targets, `pump-basin` collapsed default + a11y rules, and `tool-dock/discovery-goals.ts` `MutationObserver` filtering).

## Scope (Zero overlap with `packages/core`, `pnpm-lock.yaml`, `apps/web/src/skeleton/**`, `apps/web/src/exploration-history/**`)

1. Elevate `.aw-photo-overlay:has(.aw-photo-drawer:not([hidden]))`, `.aw-lore-clue`, `.aw-fl-next`, `.aw-pump-basin[open]`, and `.aw-upcoming.aw-upcoming-floating[open]` onto `var(--aw-z-hud-popover, 50)`.
2. Eliminate `390x844` top-center overlap across `.aw-opt-trigger`, `.aw-atlas-trigger`, and `.aw-fl-next`; bring coarse/mobile interactive targets to `>= 44 px`; add `prefers-reduced-motion` + `forced-colors` and collapsed default (`root.open = false`) to `apps/web/src/pump-basin/ui.ts`.
3. Filter/drain `MutationObserver` in `apps/web/src/tool-dock/discovery-goals.ts` with target check + `observer.takeRecords()` in `finally`.
4. Add unit and browser regression tests; verify Stage 1 (`--browser=none`) and Stage 2 (`[chromium-slot]` Metal 3).
