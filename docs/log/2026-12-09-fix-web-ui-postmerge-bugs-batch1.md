# Fix Web UI Post-Merge Bugs Batch 1 (`Closes #2762`, `Closes #2972`)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]`
- **Date:** 2026-12-09
- **Branch:** `antigravity/fix-web-ui-postmerge-bugs-batch1`
- **Base `origin/main`:** `36c2ac873a9bb9c9cd2f917222f02a152c3fbf5d`
- **Status:** Fixed still-reproducible issues `#2762` and `#2972`; verified `#2744`, `#2946`, `#3094`, `#3124`, and `#3176` are already resolved on `main`.

## Fixes Implemented

### 1. Expedition Journal external `<dialog>` `'close'` sync (`#2972`, `#2762` Part 1)
- [apps/web/src/expedition-journal/boot.ts](../../apps/web/src/expedition-journal/boot.ts): Added an explicit `onDialogClose` listener on the mounted `<dialog>` (`dialog.addEventListener('close', onDialogClose)`) calling `handlers.onClose()`, plus cleanup in `removers` on `stop()`. External/native `dialog.close()` calls now resynchronize `open`, update `aria-expanded` on `.aw-ej-trigger`, emit `EXPEDITION_JOURNAL_EVENT`, and respect the `isExpeditionJournalCleanViewActive(doc)` focus guard.
- [apps/web/src/expedition-journal/expedition-journal.test.ts](../../apps/web/src/expedition-journal/expedition-journal.test.ts): Added deterministic unit regression test verifying native `dialog.close()` state/ARIA sync, trigger focus restoration, Clean View focus suppression, and listener removal on `stop()`.

### 2. WebMCP route-planner & generator `launchUrl` fixes (`#2762` Part 2)
- [apps/web/src/webmcp/tools.ts](../../apps/web/src/webmcp/tools.ts): Updated `arcward_plan_route` `{ targetS, targetU }` handling to convert absolute circumferential `targetS` via `fromAbsS(targetS, circumferenceM, targetU, origin.h)` instead of inheriting `origin.ts0` (which shifted destinations by `+origin.ts0 * 64 m` whenever `origin.ts0 !== 0`).
- [apps/web/src/webmcp/route-planner.ts](../../apps/web/src/webmcp/route-planner.ts):
  - Added circular distance helper `circularDistanceM` and `preferredLandStripIndex` parameter to `snapOffWindowStrip(...)`, clamping `avoidWindowStrips: true` ground detours onto the starting land strip (`startStrip.stripIndex`) even past a window strip's midpoint or when a coarse step jumps onto another strip.
  - Tracked `prevStripIndex` across waypoints on Option B `ends: 'caps'` cylinders so strip transitions crossing window strips (including coarse steps jumping between distinct even land strips) set `crossesWindowStrip = true`, emit a `window_strip` warning, and select `recommendedMode: 'fly'`.
- [apps/web/src/webmcp/telemetry.ts](../../apps/web/src/webmcp/telemetry.ts): Updated `buildWebMcpPreviewWorldGeneratorResponse` `launchUrl` builder for `ends === 'caps'` to include `cylinder=island-three-banded` when `bands >= 2` and `cylinder=island-three` when `bands < 2`.
- [apps/web/src/webmcp/webmcp.test.ts](../../apps/web/src/webmcp/webmcp.test.ts): Added assertions for `cylinder=island-three-banded` (`bands: 6`) and `cylinder=island-three` (`bands: 1`) in `launchUrl`, plus regression tests covering `origin.ts0 !== 0` `{ targetS, targetU }`, `avoidWindowStrips: true` past window midpoint, and cross-strip land-to-land jumps returning `recommendedMode: 'fly'`.

## Triaged Already-Fixed Issues on `main`

- **`#2744`**: `.aw-worldlab-gen-head`/`.aw-worldlab-cat-badge` moved outside `@media (forced-colors: active)` in `packages/ui/src/panels/world-lab/panel.ts`; `apps/web/src/field-guide/boot.ts` has `@media (max-width: 1280px)` layout rules, `dialogEl.addEventListener('close', onDialogClose)`, `getBoundingClientRect()` check, and `keyCode === 229` IME guards (`entries.ts` as well).
- **`#2946`**: `apps/web/src/field-guide/boot.ts` binds `ArrowRight`/`ArrowLeft` on tab buttons with `repeat`/`isComposing`/`keyCode === 229`/modifier guards, `<dialog>` `'close'` listener, Clean View focus guard (`!isFieldGuideCleanViewActive(doc)`), `getBoundingClientRect()`, and `@media (forced-colors: active)`; `apps/web/src/ring-minimap/boot.ts` includes `@media (forced-colors: active)`.
- **`#3094`**: `packages/render/src/canyon-swifts/placement.ts` uses pre-allocated `scratch.result` and `syncRingFingerprint`; `packages/render/src/canyon-swifts/pass.ts` reuses `#passDesc`/attachments, 5-arg `applySharedColorViewport`, and nested `try/finally`; `apps/web/src/fast-travel/boot.ts` includes forced-colors `.aw-ft-pill:hover` / `ButtonFace` / `ButtonText` rules and resets `open = false` in `stop()`.
- **`#3124`**: `packages/render/src/salt-mirage/placement.ts` reads `ring?.generator ?? ''` and reuses `#syncOut`/scratch; `packages/render/src/salt-mirage/pass.ts` uses 5-arg `applySharedColorViewport`; `apps/web/src/field-guide/boot.ts` uses `.aw-fg-copy-btn:hover:not(:disabled)` specificity and Clean View/`getBoundingClientRect` guards.
- **`#3176`**: `packages/render/src/parhelic-circle/pass.ts` passes 5-arg `applySharedColorViewport` on coalesced and standalone paths; `apps/web/src/shared-directory/boot.ts` uses `ButtonFace` forced-colors rules and `getBoundingClientRect()`; `apps/web/src/agent-explorer/{boot,personas}.ts` uses `ButtonFace` rules and current `badlands-hoodoos-v1` / `glacial-lagoons-v1` presets.

## Verification

Post-log checks run on `antigravity/fix-web-ui-postmerge-bugs-batch1` (rebased onto `origin/main` `36c2ac873`):
- `pnpm exec biome check --vcs-enabled=false <7 changed files>` — pass
- `pnpm --filter @arcward/web exec tsc -p tsconfig.json --noEmit` — 0 errors
- `pnpm --filter @arcward/web exec vitest run --project node --repeats 10 src/expedition-journal/expedition-journal.test.ts src/webmcp/webmcp.test.ts` — pass
- `pnpm --filter @arcward/web exec vitest run --project node --reporter=dot` — pass
- `node tools/check/src/cli.ts` — 17/17 repo checks pass
- `pnpm --filter @arcward/web run build` — Vite production build pass
- Browser/real-GPU tests: not required (`0` render/GPU changes; Node/JSDOM-stub tests and Vite build cover all modified UI/WebMCP logic).
