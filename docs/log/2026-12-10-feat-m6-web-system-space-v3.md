# 2026-12-10 — M6 System Space & Orbital Jump-Sequence Bridge v3

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-m6-web-system-space-v3`
- **Issue Refs:** `Refs #1411`, `Refs #2219`, `Refs #331`

## What changed

Strictly inside `apps/web/src/system-space/**` (zero edits to `apps/web/src/flags/`, `packages/core`, `packages/render/`, `packages/ui/`, or `pnpm-lock.yaml`; zero new floating HUD pills; cold-boot budget untouched):

1. **Pure Zero-DOM M6 Jump-Sequence & O'Neill Exterior Module (`jump-sequence.ts`):**
   - Added `SYSTEM_SPACE_CRAFT_ENVELOPE_EVENT = 'arcward:craft-flight-envelope'`, `SYSTEM_SPACE_ONEILL_MIRROR_BANK_DEG = 45`, `sanitizeSystemSpaceCraftEnvelope()` (all 5 `#3410` regimes: `'surface-aero'`, `'stratosphere-blend'`, `'exosphere-rcs'`, `'orbital-handoff'`, `'oneill-axial-lowg'`), `normalizeSystemSpaceOptionBBandPairs()` (normalizing even `6`, odd `3`, AND omitted `bands` on `oneill-banded-v1` identically to `3` pairs `3L+3W`), `resolveSystemSpaceOneillExterior()` (45° solar mirror bank + axial zero-G metrics), and `evaluateSystemSpaceJumpSequence()` (orbital handoff readiness, Rim Launch Plume burn phase, Builders' Gate approach proximity `0..1`).
2. **In-Dialog Telemetry Strip & Passive Event Bridge (`boot.ts`, `render-bridge.ts`):**
   - Attached `{ passive: true }` `WeakSet<Event>`-deduplicated `doc -> win` listeners on `arcward:craft-flight-envelope`, cleanly reset on `onRingChange` and `jumpToSystem`, and detached in `stop()`.
   - Mounted `.aw-ss-v3-strip` (`[data-ss-telemetry="true"]`) strictly inside existing `dialog.aw-uchart-dialog` (hidden when idle on open rings — zero new floating pills, `0 px` HUD overlap at `1440×900`), styled with ref-counted `<style id="aw-system-space-v3-styles">` (`body.aw-clean` / `html.aw-clean`, zero `!important`, full `@media (forced-colors: active)` button/container/disabled/pressed/hover separation).
   - Added strictly backwards-compatible additive telemetry fields onto `SystemSpaceRenderSnapshot` (`orbitalHandoffReady`, `craftRegime`, `plumeClimbPhase`, `gateApproach01`, `oneillBandPairs`, `mirrorBankDeg`, `axialZeroGRadiusM`), `SystemSpaceOrbitalTelemetry`, and `SystemSpaceController`.
3. **Clean View & Capture-Phase Escape/IME Hardening (`boot.ts`):**
   - Hardened `shouldIgnoreSystemSpaceHotkey` and orbital flight keys against `body.aw-clean`, `isComposing`, and `keyCode === 229`.
   - Added capture-phase `Escape` handler on `win` respecting `defaultPrevented`, `repeat`, `isComposing`, `keyCode === 229`, `isEditableKeyTarget`, and stacked modal `<dialog open>` overlays.

## Verification

- `./node_modules/.bin/biome check apps/web/src/system-space/`: 8 files, 0 issues
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: 0 errors
- `node tools/check/src/cli.ts`: 17/17 PASS
- `./node_modules/.bin/vitest run --root apps/web src/system-space/boot.test.ts src/system-space/audio.test.ts src/skeleton/bundle-diet.test.ts`: 3/3 files, 13/13 PASS (`sampleNow = 3.14 us < 100 us`)
- `./node_modules/.bin/vitest run --root apps/web --project chromium-isolated src/system-space/system-space.browser.test.ts src/flags/system-space.browser.test.ts`: 2/2 files PASS (real Chromium `1440×900`, `0 px` overlap)
- `./node_modules/.bin/vite build apps/web`: clean production build
