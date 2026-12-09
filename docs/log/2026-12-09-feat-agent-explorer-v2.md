# 2026-12-09 — Autonomous Agent Explorer v2 (`?flags=agent-explorer`)

- **Tool / Model:** Antigravity (`gemini-4-neon`, worker `testkit-fix`)
- **Branch:** `antigravity/feat-agent-explorer-v2`
- **Scope:** Strictly inside `apps/web/src/agent-explorer/**` + this log (zero edits to `apps/web/src/flags/agent-explorer.ts`, `webmcp/`, `field-guide/`, `fast-travel/`, `expedition-journal/`, `flag-hub/`, `packages/core`, or `pnpm-lock.yaml`; cold-boot-diet safe; zero new HUD pills).

## What changed

1. **O'Neill Option B Window-Strip Safe AI Pathing (`engine.ts`, `types.ts`):**
   - Added wrap-safe `classifyAgentStripStatus`, `isOptionBWindowStrip`, `clampToOptionBLandStrip`, and `computeCompanionGravityG` (`axialMicrogravityState`).
   - Ground-mode companions (`scout`) never spawn on, target, or step onto Option B transparent glass window strips (`ends === 'caps' && bands >= 2`) — they steer cleanly back onto adjacent land strips with live reasoning notes, while airborne companions (`surveyor`, `glider`) glide freely across the cylinder cavity (clamped safely `<= 0.85 * R`).
2. **Smooth 1-Click "Follow Agent" Spectator Mode with Manual-Input Yield (`boot.ts`):**
   - Smooth wrap-safe camera tracking during ride-along (instant snap under `prefers-reduced-motion: reduce`, initial start, or `jumpToAgent`).
   - Yields immediately on manual movement keys (`WASD` / arrows / `Space`), pointer drag outside the HUD, `Escape`, `onRingChange`, or `stop()`, preserving AG3 solo-only `/r/` enforcement and detaching all listeners cleanly on `stop()`.
3. **Live Explorer Intent & Habitat Telemetry Readout (`boot.ts`, `engine.ts`, `types.ts`):**
   - Added an `aria-live="polite"` intent & gravity/strip status readout inside the existing drawer (e.g., *Skirting Window Strip*, *Gliding Across Cavity*, *Climbing Alpine Ridge*, *Surveying Coastline*, plus `g(h)` and strip classification).
4. **Tests (`agent-explorer.test.ts`):**
   - Pinned Option B ground land-strip clamping + 20-step movement invariant, airborne cavity glide, live `aria-live="polite"` intent/gravity DOM readout, WASD / pointer-drag / `Escape` ride-along yields, and zero-leak listener teardown.

## Verification

- `node tools/check/src/cli.ts`: PASS (15/15 incl. `ui-hygiene`, `no-innerhtml`, `no-aw-ui-hidden`, `layers`, `exports`, `content-manifest`).
- `biome check apps/web/src/agent-explorer/`: PASS (5 files, 0 issues).
- `tsc --noEmit` (`apps/web/tsconfig.json` & `tsconfig.node.json`): PASS (0 errors).
- `@arcward/web` Node Vitest (`agent-explorer.test.ts`, `flag-hub/catalog.test.ts`, `skeleton/flags.test.ts`, `skeleton/bundle-diet.test.ts`): PASS (4/4 files, 17/17 tests, 1.30 s).
- `pnpm --filter @arcward/web exec vite build`: PASS (1,523 modules, 1.10 s).

