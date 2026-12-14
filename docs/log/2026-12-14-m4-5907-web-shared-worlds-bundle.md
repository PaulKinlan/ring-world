# Log: 2026-12-14 — `#5907` (`web-shared-worlds-bundle`)

- **Tool / model:** Antigravity (`m4-bundle`, `gemini-4-hydrogen`)
- **Task:** [`docs/tasks/web-shared-worlds-bundle.md`](../tasks/web-shared-worlds-bundle.md) (Issue `#5907`, Gap G4 in [`2026-12-13-m4-shared-worlds-gap-audit.md`](../reviews/2026-12-13-m4-shared-worlds-gap-audit.md))
- **Branch:** `antigravity/m4-5907-web-shared-worlds-bundle` (from `origin/main` `ede57d626`)
- **PR:** `#6173`

## What was done

1. Added `SHARED_WORLDS_UMBRELLA = 'shared-worlds'` in [`apps/web/src/skeleton/default-flags.ts`](../../apps/web/src/skeleton/default-flags.ts).
2. Added umbrella flag [`apps/web/src/flags/shared-worlds.ts`](../../apps/web/src/flags/shared-worlds.ts) (`stage: 'core'`, `defaultEnabled: true`), with its `/w/` activation body lazy-split into [`apps/web/src/flags/shared-worlds/apply.ts`](../../apps/web/src/flags/shared-worlds/apply.ts) so `/` and `/r/` cold-boot bytes stay `< 1%` delta and zero shared-world runtime modules load on solo worlds:
   - `configure(opts)` runs only when `pathname` is `/w` or `/w/...` (and not opted out via `no-shared-worlds` / `-shared-worlds`), adds non-opted-out child flags (`shared-world-sync`, `shared-edits`, `explorer-avatars`, `shared-directory`) to `opts.workerFlags` (so `ExplorerAvatarsPass` loads in the render worker and `app.flags` reflects them), and sets up the `__arcwardExplorerAvatarsPort` `MessageChannel` (skipping if `?flags=explorer-avatars` is already explicitly in the link).
   - `apply(app)` dynamically imports `./shared-worlds/apply.ts` only when on `/w/` (or upon an `onRingChange` transition to `/w/`), activating all non-disabled, non-explicit child flags and tearing them down cleanly on `stop()`.
3. Updated [`apps/web/src/flags/shared-world-sync.ts`](../../apps/web/src/flags/shared-world-sync.ts), [`apps/web/src/flags/shared-edits.ts`](../../apps/web/src/flags/shared-edits.ts), [`apps/web/src/flags/explorer-avatars.ts`](../../apps/web/src/flags/explorer-avatars.ts), and [`apps/web/src/flags/shared-directory.ts`](../../apps/web/src/flags/shared-directory.ts) so `/w/` activation loads `boot.ts` directly (including `mountPlayerReports(app)` and `{ mountTrigger: true }` for `shared-edits`, and shared `applyExplorerAvatarsFlag` helper for `explorer-avatars`) while keeping `/r/` and `/` 100% silent.
4. Added unit tests in [`apps/web/src/flags/shared-worlds.test.ts`](../../apps/web/src/flags/shared-worlds.test.ts) and Chromium DOM tests in [`apps/web/src/flags/shared-worlds.browser.test.ts`](../../apps/web/src/flags/shared-worlds.browser.test.ts).
5. Bumped `MAX_DEFAULT_ON_FLAGS` (`71 -> 72`) in [`tools/check/src/ratchets/default-flags-ceiling.ts`](../../tools/check/src/ratchets/default-flags-ceiling.ts) per `#5905` precedent & `@coordinator` approval, and synced [`README.md`](../../README.md) via `pnpm --filter @arcward/web flags:doc`.

## Measurements

### Cold-boot `/` bundle size (`pnpm --filter @arcward/web build`)

Measured on `apps/web/dist/index.html` + all initial `<script>` / `<link rel="modulepreload">` assets (same graph checked by `bundle-budget.ts`):

| Metric | Baseline (`origin/main` `ede57d626`) | After `#5907` | Delta |
| --- | --- | --- | --- |
| Preloaded asset count | `11` | `11` | `+0` |
| Initial HTML + preload raw bytes | `318,752 B` | `321,680 B` | `+2,928 B` (`+0.92%`) |
| Initial HTML + preload gzip bytes | `108,282 B` | `109,203 B` | `+921 B` (`+0.85%`, budget `115,000 B`) |
| `onboarding-boot-*.js` gzip bytes | `46,090 B` | `46,170 B` | `+80 B` (`+0.17%`, budget `90,000 B`) |

## Checks

- Stage 1 (`--browser=none`): pending below.
- Stage 2 (full `pnpm check --strict` with `[chromium-slot]`): pending slot grant.
