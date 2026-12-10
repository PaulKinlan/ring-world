# 2026-12-10 — WCAG Audio Captions v2 (`packages/ui/src/panels/audio-captions/`)

**Agent / Model:** `m2-audio` (`[antigravity gemini-4-neon]`)
**Branch:** `antigravity/feat-ui-audio-captions-v2`

## What changed
Upgrades `packages/ui/src/panels/audio-captions/{captions,panel,captions.test,captions.browser.test}.ts` (strictly preserving `.aw-p-audio-captions` layout/position/empty-hidden rules so bare `/` mounts `0` DOM nodes; zero edits to `packages/ui/src/{index,mount,style,types}.ts`, `apps/web/src/flags/`, `packages/core`, or `pnpm-lock.yaml`):

1. **Transition-Only, Rate-Limited M4/M5/M6 Cross-Feature Caption Bridge (`captions.ts`, `panel.ts`):**
   - Added pure `createCrossFeatureCaptionTracker()`, `resetCrossFeatureCaptionTracker()`, and `evaluateCrossFeatureCaption()` (`CAPTION_TRANSITION_COOLDOWN_MS = 6,000 ms` anti-spam guard) bridging passive `doc -> win`-deduplicated events:
     - `arcward:building-enclosure` -> *"Shelter hearth crackling — exterior wind muffled"* (or *"Pressurized shelter dome sealed"* in pressurized vacuum domes)
     - `arcward:gear-beacon-deployed` -> *"Shelter beacon pulsing"*
     - `arcward:transit-relay-repaired` -> *"Transit relay chime online"* (on `'online'` per station)
     - `arcward:craft-flight-envelope` -> *"Vacuum boundary reached — exterior silent"* (on transition into orbital vacuum)
   - Resets tracker automatically on `state.address.ring` change and detaches every `doc`/`win` listener cleanly on `destroy()`.
2. **`@media (forced-colors: active)` & Clean View A11y Polish (`panel.ts`):**
   - Upgraded interactive `.aw-cap-toggle` button inside `@media (forced-colors: active)` from `Canvas`/`CanvasText` to `ButtonFace`/`ButtonText` with matching `:hover`, `[aria-pressed="true"]`, `[aria-pressed="true"]:hover`, and `:focus-visible` (`2px solid Highlight`), keeping `.aw-cap-pill` on `Canvas`/`CanvasText`.
   - Added `body.aw-clean` and `body:has(.aw-ui.aw-clean)` Clean View hide selectors.
3. **Tests (`captions.test.ts`, `captions.browser.test.ts`):**
   - Pinned transition-only firing, 6 s cooldown anti-spam, exit/re-entry hysteresis, ring-swap reset, forced-colors CSS parity, and real Chromium live DOM caption pills & teardown.

## Measurements & Checks
- `node tools/check/src/cli.ts`: **17/17 PASS** (including `ui-hygiene`, `pr-quality-guards`)
- `./node_modules/.bin/biome check packages/ui/src/panels/audio-captions/`: **5 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit`: **0 errors**
- `@arcward/ui` Node Vitest (`audio-captions/captions.test.ts`): **1/1 file, 4/4 PASS (`2 ms`)**
- `@arcward/ui` real Chromium (`audio-captions/captions.browser.test.ts`): **1/1 file, 3/3 PASS (`151 ms`, DOM cue update `raw = 0.0023 ms`, `norm = 0.0023 ms < 0.20 ms`)**
