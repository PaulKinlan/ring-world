# 2026-12-08 — Explore-loop HUD panels (`ui-atlas-and-waypoints`, #473) [draft staging]

- **Agent:** `[antigravity auto]` (`ui-craft` swarm worker)
- **Branch:** `antigravity/ui-atlas-and-waypoints-473` (from `origin/main` `c1f8578`, includes `featureName` from `#457` `e70fe2a`)
- **Task spec:** `docs/tasks/ui-atlas-and-waypoints.md` (milestone M1.6, wave 8)
- **Tracking:** `Refs #473` (held draft until `contract-explore` #456 / `PR #466` and `sim-atlas` #471 / `PR #474` merge)
- **Feature flag:** `?flags=ui-atlas-and-waypoints` (registered in `apps/web/src/flags/ui-atlas-and-waypoints.ts`; all new panels stay empty/hidden with zero rAF loops or timers when disabled)

## What is staged

- **`packages/ui/src/panels/atlas/`**
  - `contract-mirror.ts`: isolated temporary mirror matching `PR #466` (`#456` `packages/core/src/explore.ts` and message shapes) 1:1, plus `FEATURE_KINDS`, `FEATURE_KIND_LABELS`, `formatFeatureKind`, `EXPLORE_FLAG`, `isExploreEnabled`, `isEditableTarget`, and zero-idle-cost connected-gamepad button edge watcher `watchGamepadButton`. Marked `TODO(#456)` to swap straight to `@arcward/core` once `PR #466` lands.
  - `virtual.ts` & `virtual.test.ts`: pure virtual-window slicing (`visibleRange`), fast-path newest-first ordering (`sortNewestFirst` — zero copy when already descending, reverse when monotonically ascending, stable descending index sort otherwise), `filterByKind`, and ICU-free integer/sector counter formatters (`formatCount`, `formatSectorsCounter`).
  - `panel.ts` & `panel.browser.test.ts`: toggleable via its bottom-right `Atlas` pill button, unmodified `Tab` when focus is outside `.aw-ui` and editable controls (never traps `Tab` traversal inside the overlay; releases pointer lock on open), or connected standard gamepad View (button 8); `Escape` closes and restores focus. Shows `Sectors visited` (`visited / total`), `Features found`, kind filter chips (`All` + all 7 kinds), a virtualised pooled row viewport scaling row height dynamically with root font size (200% `--aw-scale: 2` support) and lazily memoising `featureName(kind, nameSeed)` solely for rendered visible rows, click/Enter to call `api.setWaypoint({ pos, label, feature })`, and an active `Waypoints (N / 16)` list with per-row `Remove` (`api.clearWaypoint`).
- **`packages/ui/src/panels/waypoints/`**
  - `project.ts` & `project.test.ts`: cancellation-free float64 cylindrical ring-coordinate projection (`projectRingPosInto`, zero per-frame allocations) built on `@arcward/core`'s `deltaPosS` and `1 - cos(theta) = 2 * sin(theta / 2)^2`, matching `packages/render/src/frame/camera.ts`'s camera basis and keeping markers accurate across the `s = 0` seam, on the curved overhead arch (`phi = pi/2`, `pitch = pi/4`), and on great-ring scales (`R ~ 1.53e11 m`). Off-screen and behind-camera targets clamp to the viewport margin with a directional `arrowDeg` without flipping left/right. Includes `estimateSurveyHitPos` matching `groundSurveyRangeM` in `@arcward/sim`.
  - `panel.ts` & `panel.browser.test.ts`: fixed full-viewport non-interactive overlay pooling 16 marker pills (`MAX_WAYPOINTS = 16`), diamond pin on-screen, rotated SVG chevron off-screen, distances formatted with shared `formatLength` (`m`, `km`, `million km`). Runs `requestAnimationFrame` strictly while enabled with at least one waypoint and `api.readViewSnapshot` present.
- **`packages/ui/src/panels/discovery-toast/`**
  - `panel.ts` & `panel.browser.test.ts`: top-centre non-interactive 4-second banner (`DISCOVERY_TOAST_MS = 4000`) driven strictly by `state.latestDiscovery` (so hydrating historical entries in `state.atlas` on boot never emits spurious toasts). Deduplicates by `ref:how:atMs`, displays `featureName(kind, nameSeed)` + kind, announces once through a polite `role="status"` live region without stealing focus or pointer lock, and honours `prefers-reduced-motion: reduce`.
- **`packages/ui/src/panels/survey-readout/`**
  - `format.ts` & `format.test.ts`: attaches optional `feature` (`name` via `@arcward/address` `featureName`, `kindLabel`, and `isNew = !result.feature.discovered`, matching `sim-atlas` `PR #474`'s contract where `discovered = !outcome.isNew` so a same-batch companion `atlas` snapshot never flashes `"New"` away prematurely). Leaves results without `feature` byte-identical.
  - `panel.ts` & `panel.browser.test.ts`: under the explore flag, displays feature kind, name, and high-contrast `"New"` pill above sector/distance, and lazily mounts the `Mark` button (`M` capture shortcut outside editable targets; connected standard gamepad X button 2) emitting `api.setWaypoint({ pos, label, feature })` on snapped features (preferring exact `entry.pos` when cached in `state.atlas`) or bare ground/arch beam hits (omitted for open sky or when flag is off).
- **`packages/ui/src/types.ts` & `packages/ui/src/mount.browser.test.ts`**: minimal additive optional fields on `UiRing`, `UiState`, and `UiApi` (at the ends of each interface, disjoint from open `PR #461`'s `releaseGameInput`) plus adding `atlas`, `discovery-toast`, and `waypoints` to the panel discovery inventory test.
- **`apps/web/src/flags/ui-atlas-and-waypoints.ts`**: feature-flag registration file.

## Shortcuts compatibility note

- The task spec binds **Mark** to `(M, pad X)` and **Atlas** to `(Tab, pad View)`. To stay backwards-compatible when the flag is off (or when using the overlay with a keyboard), `KeyM` only intercepts when `?flags=ui-atlas-and-waypoints` is active and a markable survey readout is displayed (otherwise `ring-picker` keeps `M`), and `Tab` only toggles Atlas when focus is outside `.aw-ui` and outside editable inputs (avoiding any WCAG keyboard trap). Note for final wiring review: `Pad2` (X) is also bound to `survey` in `@arcward/input` default bindings and `Tab` also toggles pointer-lock cursor mode in `@arcward/input` (`PR #367`).

## Local verification (`c1f8578` base, CPU-only / zero Mac GPU)

- `pnpm exec biome check` on all 18 touched files — 0 errors (0 warnings in production modules; 14 `noNonNullAssertion` warnings confined to new browser test files, cleanable in the promotion commit).
- `pnpm --filter @arcward/ui typecheck` — pass.
- `pnpm --filter @arcward/web typecheck` — pass.
- `pnpm --filter @arcward/ui exec vitest run --project node` — 6/6 files, 28/28 tests pass (439 ms).
- `node tools/check/src/cli.ts` — pass (`layers, imports, determinism, task files, wgsl`).
- Full `@arcward/ui` Chromium browser suite (incl. 10,000-entry virtualisation + `ui.update` budget log and WCAG 2.2 AA contrast / target-size / 200%-scale audit) runs on Linux CI `check` for this draft PR.

## Remaining before marking Ready for Review

1. Wait for `PR #466` (`#456` `contract-explore`) and `PR #474` (`#471` `sim-atlas`) — plus `PR #461` (`#416`) if open — to land on `main`.
2. Merge `origin/main`, remove the mirrored contract types from `packages/ui/src/panels/atlas/contract-mirror.ts`, and import them directly from `@arcward/core`.
3. Wire live `sim` ↔ `ui` plumbing (`atlas`, `discovery`, `setWaypoint`, `clearWaypoint`, `readViewSnapshot`, `totalSectors`, `circumferenceM`) behind `?flags=ui-atlas-and-waypoints` (and record the CI/local 10k-entry `ui.update` number plus small/great-ring panel screenshots).
4. Flip PR from Draft to Ready with `Closes #473`.
