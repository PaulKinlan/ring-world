# Fix #6198 — Detect `Hide me` / `Go Public` in Two-Player Smoke Visibility Check

## Root cause

In `apps/web/src/live-presence/boot.ts`, `button[data-role="visibility-toggle"]` reflects current state via its action label (`Hide me` when `public`, `Go Public` when `stealth`) and does not set `aria-pressed` (which belongs to `button[data-role="agents-toggle"]`). Previously, `readVisibilityState` in `tools/bench/src/two-player/run.ts` inspected `btn.getAttribute('aria-pressed')`, saw `null`, reported `state: null` (`unknown`), and `ensurePublicVisibility` clicked whenever `before.state !== 'public'`. On fresh `/w/` players that start `public` (`Hide me`), the smoke tool clicked both `Hide me` buttons into `stealth` and failed `poseFramesBothWays` (`visibilityAfter === 'public'`).

## Changes

- `tools/bench/src/two-player/visibility.ts`: Added `parseVisibilityActionText`, `parseVisibilityButtonState`, and `ensurePublicVisibilityState` implementing real action-label semantics (`Hide me` -> `'public'`, `Go Public` -> `'stealth'`, anything else -> `null`), waiting for a non-disabled recognized state (`state !== null`), clicking only when `state === 'stealth'`, and never clicking `'public'` or `null` (`unknown`).
- `tools/bench/src/two-player/run.ts`: Replaced `aria-pressed` DOM scraping with `btn.textContent` + `btn.disabled` fed into `parseVisibilityButtonState` and `ensurePublicVisibilityState`.
- `tools/bench/src/two-player/two-player.test.ts`: Added unit tests covering `Hide me` (`public`, 0 clicks), `Go Public` (`stealth` -> clicks once -> `public`), unrecognized/unknown text (0 clicks), disabled `Go Public` (0 clicks), transient hydration from empty label to `Hide me` (0 clicks), and fresh `public` read-only `analyzeTwoPlayerTraffic` (`clickedGoPublic: false`, `poseFramesBothWays.passed: true`).

## Verification

- `pnpm --filter @arcward/tool-bench exec vitest run src/two-player/two-player.test.ts`: `7 passed (7)` in `5 ms`.
- `pnpm --filter @arcward/tool-bench lint`: `181` files checked, `0` errors.
- `pnpm --filter @arcward/tool-bench typecheck`: `0` errors.
- Full Stage 1 (`pnpm check --strict --browser=none`) and Stage 2 (`pnpm check --strict`) check receipts are recorded on the pull request comments for `#6198`.
