# Session Log: Modularize `apps/web/src/scenic-tour/routes.ts` (#7050)

- **Issue:** `#7050` (`Refs #5374`)
- **Branch:** `antigravity/web-scenic-tour-routes-split-7050`

## What changed

Split the 1,510-LOC god file `apps/web/src/scenic-tour/routes.ts` into cohesive, strictly acyclic `<= 600` LOC submodules under `apps/web/src/scenic-tour/routes/`, preserving 100% of value/type exports, deterministic waypoint/route generation, `#8544` IP-hygiene allowlist caps, and bundle-diet invariants:

1. `apps/web/src/scenic-tour/routes/types.ts` (`96` LOC) — Constants (`SCENIC_TOUR_FLAG`, `SCENIC_TOUR_HOTKEY_CODE`, `CYLINDER_MAX_H_FRAC`, `SCENIC_ALTITUDE_PROFILES`, labels & scales) and public/shared stop/profile/options interfaces.
2. `apps/web/src/scenic-tour/routes/geometry.ts` (`304` LOC) — WeakMap-cached `@arcward/worldgen` ground lookup, wrap/clamp helpers (`clampU`, `clampCylinderH`, `wrapAt`, `wrapScenicAbsS`, `normalizeOptionBBandPairs`, `isScenicPosOnOptionBWindow`), leg metrics (`computeScenicLegMetrics`, `formatScenicLegDistance`), and share URL construction (`buildScenicTourShareUrl`).
3. `apps/web/src/scenic-tour/routes/profiles-part1.ts` (`345` LOC) — Curated open-ring scenic tour profiles (first 12 generators).
4. `apps/web/src/scenic-tour/routes/profiles-part2.ts` (`447` LOC) — Curated open-ring and O'Neill habitat scenic tour profiles (remaining generators).
5. `apps/web/src/scenic-tour/routes/profiles.ts` (`68` LOC) — `formatGeneratorDisplayName` and `createScenicProfileRegistry` assembling `SCENIC_TOUR_CURATED_GENERATORS`, `hasCuratedScenicGeneratorProfile`, and `getScenicGeneratorProfile`.
6. `apps/web/src/scenic-tour/routes/builder.ts` (`272` LOC) — `buildOneillRoute` and `buildOpenRingRoutePayload`.
7. `apps/web/src/scenic-tour/routes.ts` (`142` LOC; was `1,510` LOC) — Barrel re-exporting all original symbols and orchestrating `classifyScenicWorldKind` & `buildScenicTourRoute`.
8. `apps/web/src/scenic-tour/routes-barrel.test.ts` (`82` LOC) — Export parity (`17/17` values), `<= 600` LOC ceiling, and acyclic import DAG regression test.
9. `tools/check/src/ratchets/god-files-allowlist.json` — Removed `"apps/web/src/scenic-tour/routes.ts": 1510` (`-1,510` cap LOC).

## Checks & measurements

### Stage-1 (`--strict --browser=none`, `0` Chromium)
- Tested on `4bab78bbc` (`origin/main@7eab5f258`):
  - `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none`:
  - `repo checks`: `24/24` passed in `5.1 s` (including `ip-hygiene`, `dead-code`, `max-loc`, and `ratchets`).
  - `typecheck, lint, Node tests, and build (affected)`: `7/7` tasks passed in `41.67 s` (`@arcward/tool-check:lint`, `@arcward/tool-check:typecheck`, `@arcward/tool-check:test:node`, `@arcward/web:build`, `@arcward/web:test:node` `497` files / `2,973` tests passed including `src/scenic-tour/scenic-tour.test.ts`, `src/scenic-tour/routes-barrel.test.ts`, `dev/worklet-dist.test.ts`).
  - `bundle-budget ratchet (post-build)`: passed.
  - `pnpm check passed on 4bab78bbc in 47 s`.
- Updated this log and re-verified `env -u CI pnpm check --strict --browser=none` on the final Draft PR commit.
