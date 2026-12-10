# 2026-12-09 — Ring Mini-Map v2 (`?flags=ring-minimap`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`markings-ui` swarm worker)
- **Branch:** `antigravity/feat-ring-minimap-v2`
- **Scope:** Strictly inside `apps/web/src/ring-minimap/{diagram,boot,ring-minimap.test,ring-minimap.browser.test}.ts` + this log file (zero edits to `apps/web/src/flags/ring-minimap.ts`, `ring-atlas/`, `living-explore/`, `controls-guide/`, `packages/ui/`, `packages/core`, or `pnpm-lock.yaml`; cold-boot-diet safe; ZERO new HUD pills; preserves `#2739` exact `0`-overlap `.aw-rm-root` dock placement `top: 112px; right: 372px;` byte-for-byte).

## What Changed

1. **O'Neill Option B 3+3 Cross-Section Window Arcs, Boundary Ticks & Legend (`diagram.ts`, `boot.ts`):**
   - Handles both even (`bands: 6`) and odd (`bands: 3`) Option B specs cleanly as `3+3` alternating 60° **Land** (`#3fd490`, `stroke-width: 7.5`) vs **60° Glass Window** (`#5ce1ff`, `stroke-width: 5` + dashed glass mullion overlay `data-strip-glass="window"`, non-color-only WCAG 1.4.1 distinction) arcs.
   - Adds 6 radial strip-seam boundary ticks (`data-layer="strip-ticks"` / `data-strip-tick`), dynamic active-strip highlight halo (`data-marker="active-strip"`), `computeNextWindowDistanceM()`, and a compact Option B legend row (`[data-minimap-legend="option-b"]`) displaying live `Next Window <dist>` or `On Glass Window` (strictly hidden on Open Rings and Option A continuous cylinders).
2. **Live Directional Heading Cone Wedge (`diagram.ts`, `boot.ts`):**
   - Reads live camera yaw (`live?.look?.[0] ?? cur?.look?.[0]`) into `computeMinimapSnapshot(spec, pos, timeS, yawRad)` and renders `<path data-marker="heading-cone">` centered at `(dotX, dotY)` via `buildHeadingConePathD()`, rotating smoothly around the explorer dot with camera `yaw` (`0` = spinward `+s`, `+π/2` = `+u`).
   - Enforces explicit SVG `display="none"` + `[hidden]` hygiene whenever `headingCone`, `activeStripArc`, `stripTicksGroup`, `halfGRing`, or `radialTether` are hidden; honors `@media (prefers-reduced-motion: reduce)`.
3. **Compact Generator & Altitude/Gravity Footer Caption (`diagram.ts`, `boot.ts`):**
   - Adds `formatAltitudeLabel()` (`m` below `1 km`, `km` at/above `1 km`, signed for negative altitudes) and `formatAltitudeGravityCaption()`.
   - Renders `[data-minimap-caption="generator"]` (`spec.generator ?? 'ring-v1'`) and `[data-minimap-caption="altitude"]` (`25 m AGL` on Open Rings; `1.60 km · 0.50g` on closed O'Neill cylinders) inside `.aw-rm-card` — zero `innerHTML`, WCAG 2.2 AA `>= 4.5:1` contrast over a white sky backdrop, `#5106`-clean CSS, capture-phase `Escape`, and full idempotent `stop()`.

## Verification

- `node tools/check/src/cli.ts`: **PASS (`16/16` incl. `ui-hygiene`, `test-hygiene`, `no-innerhtml`, `no-aw-ui-hidden`)**
- `./node_modules/.bin/biome check apps/web/src/ring-minimap/`: **PASS (`4` files, `0` issues)**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json`: **PASS (`0` errors)**
- `@arcward/web` Node Vitest (`src/ring-minimap/ring-minimap.test.ts`, `src/skeleton/bundle-diet.test.ts`, `src/flag-hub/catalog.test.ts`, `src/skeleton/flags.test.ts`): **4/4 files, 17/17 PASS (`1.27 s`)**
- `@arcward/web` Chromium Vitest (`--project chromium-isolated src/ring-minimap/ring-minimap.browser.test.ts`): **1/1 PASS (`24 ms`)** — verified `#2739` `top: 112px; right: 372px;` dock placement, Option B (`bands: 6` & `bands: 3`) Land/Window arcs + glass mullions + seam ticks + active strip + next-window caption, live heading cone rotation & hidden `display: none`, WCAG 2.2 AA `>= 4.5:1` across all captions, capture-phase `Escape`, Clean View hiding, and idempotent `stop()`.
- `./node_modules/.bin/vite build apps/web`: **PASS (`1,619` modules, `1.22 s`)**
