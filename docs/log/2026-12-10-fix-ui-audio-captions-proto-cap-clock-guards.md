# 2026-12-10 — Audio Captions Own-Property, Control-Char, Station Cap & Clock-Rebase Hardening

- **Agent:** `m2-world` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/fix-ui-audio-captions-proto-cap-clock-guards`
- **Scope:** `packages/ui/src/panels/audio-captions/{captions.ts,panel.ts,captions.test.ts}`

## What changed

1. **Own-property, control-char, length-cap, station-cap & clock-rebase guards (`captions.ts`):**
   - Exported `MAX_CAPTION_KIND_LEN = 48`, `MAX_CAPTION_LABEL_LEN = 160`, `MAX_TRACKED_RELAY_STATIONS = 128`.
   - Guarded `upsertCaption` against nullish/array/prototype-inherited cues, stripped C0/C1/DEL control chars (normalizing tabs/newlines to spaces) and capped lengths, and guarded `pruneCaptions` against non-array inputs.
   - Enforced `Object.hasOwn` across every cross-feature event field in `evaluateCrossFeatureCaption`, bounded `tracker.lastRelayStations` at `128` with oldest eviction, and made `canEmitKind` clock-rebase-safe (`safeNow >= prev && safeNow - prev < CAPTION_TRANSITION_COOLDOWN_MS`).
2. **Panel CSS & event boundary hardening (`panel.ts`):**
   - Completed all 5 Clean View selectors (`html.aw-clean`, `.aw-clean`), added `forced-color-adjust: auto` and `:disabled` `GrayText` in `@media (forced-colors: active)` (zero `!important`).
   - Guarded `muteBtn`/`toggle` clicks with `destroyed`, enforced `!Array.isArray` + `Object.hasOwn` on `onCue`/`onSoundscapeState`/`onMuteChange`, optional-chained `state.address`, and made `destroy()` idempotent.
3. **Unit regression tests (`captions.test.ts`):**
   - Added pure-Node unit tests covering prototype rejection, C0/C1/DEL stripping, length caps, clock-rebase recovery, station-set eviction cap, and 5-selector Clean View / forced-colors CSS.

## Verification

- `./node_modules/.bin/biome check packages/ui/src/panels/audio-captions/`: 5 files, 0 issues
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit`: 0 errors
- `node tools/check/src/cli.ts`: 17/17 PASS
- `./node_modules/.bin/vitest run --root packages/ui --project node`: 57/57 files, 253/253 PASS (`926 ms`)
- `./node_modules/.bin/vitest run --root packages/ui --project chromium-isolated src/panels/audio-captions/captions.browser.test.ts`: 7/7 PASS (`194 ms`, `DOM cue update = 0.0027 ms`)
