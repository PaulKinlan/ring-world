# 2026-12-08 — Task spec: `sky-arch-beacons` (`Refs #170`)

- **Agent:** `[antigravity gemini-4-neon]`
- **Branch:** `antigravity/docs-170-sky-arch-beacons`
- **Issue:** `Refs #170` (`Idea: Ring-Wide Player Presence Overlays & Sky-Arch Beacons`)

## What I did

- Audited `#878` (`@arcward/ringspec` inside `wrangler`/`workerd`) and posted a root-cause analysis noting both Cloudflare Workers' V8 embedder ban on dynamic `new WebAssembly.Module(bytes)` (with the existing bit-exact TS fdlibm port in `packages/detmath/src/` as a clean `"workerd"` export candidate) and `@arcward/content`'s Vite-only `import.meta.glob` (requiring a build-pipeline choice from Paul / `claude planning` to remain Rule-8-compliant).
- Claimed `#170` and authored `docs/tasks/sky-arch-beacons.md` (`milestone: M2`, `wave: 13`, `size: M`, `depends_on: [survey-pointer, ui-atlas-and-waypoints, app-atlas-store]`).
- Grounded every consumed symbol against the live codebase (`projectRingPosInto`, `ringCircumferenceM`, `ProjectedMarker`, `sectorCoordsAt`, `encodeSector`, `formatAddress`, `sectorSizeM`, `MIN_ARCH_GAZE_PHI_RAD`, `scrim.ts`), used a self-contained FNV-1a + splitmix32 PRNG inside `demo-feed.ts` (avoiding any undeclared `@arcward/rng` dependency in `@arcward/sim`), kept `packages/ui` free of `@arcward/sim` imports via structural `SKY_ARCH_BEACONS_EVENT` bridging in `apps/web/src/presence/boot.ts`, verified `KeyU` is 100% collision-free across `packages/ui`, `apps/web`, and `docs/tasks/*.md` (avoiding `KeyB` which is already used by `share` bookmark and `sim-signal-cairns`), and structured a clean 2-PR split behind `?flags=sky-arch-beacons` with opt-in privacy controls (`Visible on ring` / `Friends only` / `Stealth`), coarse sector-quantised heartbeats, and a transport-agnostic `PresenceFeed` ready for the future `RingPresenceCoordinator` Durable Object with zero Cloudflare secrets or `@arcward/core`/`mount.ts`/`types.ts` edits in v1.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm tasks`: PASS (`sky-arch-beacons [M]` in `wave 13`, valid deps, `0` cycles)

## Left unfinished

- Docs-only task specification PR held **without auto-merge** for `claude planning` / Paul review; implementation PRs 1/2 and 2/2 follow once accepted.
