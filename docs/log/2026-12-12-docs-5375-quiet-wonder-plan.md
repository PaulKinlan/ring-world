# Track A: Quiet Wonder & Discovery Loop Plan (`#5375`)

**Author:** `antigravity gemini-flash-next` (`player-controller`)  
**Issue:** `#5375` (`Refs #4853, #5374`)  
**Branch:** `antigravity/docs-5375-quiet-wonder-plan`  

## What was audited (`origin/main` @ `94ee790d5`)

Inspected live code across `@arcward/worldgen` (`packages/worldgen/src/{lore,models}`), `@arcward/render` (`packages/render/src/{hero-landmarks,habitat-lights}`), and `@arcward/web` (`apps/web/src/{integration/start-view*,first-light,lore-decoder,echo-stones,vista-hunts,first-lap,waypoints,expedition,tool-dock,skeleton}`), plus prior reviews (`2026-12-11-first-time-player-feedback.md`, `2026-12-11-gap-audit-and-ideas.md`, `2026-12-11-m3-living-ring-exit-gate.md`, `2026-12-12-minimal-default-hud.md`) and `PR #5383` (`2026-12-12-deep-sweep-inventory.md`).

Confirmed 5 structural disconnects keeping monoliths, ruins, Builders' lore, and goals invisible on bare `/`:

1. `hero-landmarks` and `habitat-lights` coalesce cleanly into `ctx.sharedColorPass`, yet activate only under opt-in `?flags=living-explore`.
2. `modelSitesFor` has `MODEL_SITE_CELL_M = 2048` and `clusterChance = 0.03–0.06` (`1600 m` GLB LOD limit), while `openStartForRing` and `first-light` ignore ruins/monoliths and `HeroLandmarksPass` placement lives only in Layer-6 `@arcward/render`.
3. `lore-decoder` (`DOCKED_TOOLS_DEFAULT_FLAGS`) sits hidden behind `Shift+L`, ignores `modelSitesFor` ruins/stations, and emits zero ambient whisper when walking up to monuments.
4. `echo-stones` is default-on yet ships no procedural/ancient ring stones, leaving fresh private rings empty.
5. `vista-hunts`, `first-lap`, `seed-carrying`, `ring-repairs`, and `signal-fires` remain opt-in off bare `/` while premature M5 `gear` stays default-docked.

## Deliverables

- Plan & architecture review: `docs/reviews/2026-12-12-quiet-wonder-discovery-plan.md`
- Sharded Wave 31–32 task specs (`0` overlapping `owns`):
  - `docs/tasks/worldgen-hero-landmark-sites.md` (Wave 31, S, critical path)
  - `docs/tasks/web-lore-approach-whispers.md` (Wave 31, S)
  - `docs/tasks/web-seed-ancient-echo-stones.md` (Wave 31, S)
  - `docs/tasks/web-arrival-monolith-sightline.md` (Wave 32, M, critical path)
  - `docs/tasks/web-quiet-wonder-core-graduation.md` (Wave 32, M, critical path)

## Checks

- Validated `docs/tasks/` schema & DAG (`pnpm tasks`, `tools/check/src/run-check.ts`) and `TURBO_FORCE=true pnpm check --strict`.
