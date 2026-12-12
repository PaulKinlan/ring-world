# 2026-12-11 — Wire `renderGroves.subscribe` to `safePatchOverview` (#5279)

- **Agent:** Antigravity (`gemini-4-neon-high`, `render-post`)
- **Issue:** #5279 (`Refs #5202, #5133`)
- **Branch:** `antigravity/perf-5279-arch-groves-patch-overview`

## What changed

1. **`apps/web/src/seed-carrying/arch-groves.ts`**
   - Split `withArchGroves` into pure composable helpers: `archGrovePatches`, `indexArchGrovePatches`, `applyArchGrovePatches`, and `diffArchGrovePatches` (keeping `withArchGroves` exported and unchanged in behaviour).
   - `diffArchGrovePatches` compares a band's previously applied `GroveOverviewPatch` map against the next patches and emits only:
     - added or colour-changed texels (`next.rgb`),
     - removed texels restored to `prev.before` (exact underlying base/tinted band RGB),
     - nothing for unchanged texels.

2. **`apps/web/src/integration/worldgen-link.ts`**
   - Replaced `groveBands = new WeakSet<OverviewData>()` with `grovePatchesByBand = new WeakMap<OverviewData, Map<number, GroveOverviewPatch>>()`, populated during `archGroves(band)` on initial/replay band uploads and updated incrementally in `renderGroves.subscribe(...)`.
   - `renderGroves.subscribe(...)` now diffs all bands for the active ring, skips no-op updates completely (0 `patchOverview`, 0 `uploadOverview`), batches all changed/removed texels across bands into a single `safePatchOverview(deltaPatches)` call, and falls back to `uploadRaw(applyArchGrovePatches(shown, nextPatches))` only for affected bands when any taker lacks `patchOverview` or declines (e.g. downsampled overview or incomplete skirt stream).

3. **Tests**
   - `apps/web/src/seed-carrying/arch-groves.test.ts`: verified `diffArchGrovePatches` for add, unchanged no-op, single-texel colour update, and remove restoring exact `before` RGB.
   - `apps/web/src/integration/worldgen-link.test.ts`: verified (a) planting, unchanged time ticks, removing (restoring base RGB), and repeated empty updates use `safePatchOverview` with 0 full-band uploads; (b) fallback to full-band upload when a taker declines `patchOverview`, followed by clean `patchOverview` once accepted; (c) groves already present during initial band upload are tracked so removing them patches via `safePatchOverview` with 0 full-band uploads.

## Verification

- `biome check` on all 4 touched files: 0 issues.
- `TURBO_FORCE=true pnpm check --strict --browser=none`: passed (`0` cached; 19/19 repo checks, `@arcward/web` lint 1350 files, typecheck, `vite build`, Node 356/356 files / 2173/2173 tests in 21 s).
- Full `TURBO_FORCE=true pnpm check --strict` (with Chromium) queued on `[chromium-slot]`.
