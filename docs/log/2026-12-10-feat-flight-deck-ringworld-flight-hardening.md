# 2026-12-10 — Bundled Flight HUD Hardening (`apps/web/src/{flight-deck,ringworld-flight}/**`)

- **Agent:** `[antigravity gemini-4-neon]` (`testkit-fix`)
- **Branch:** `antigravity/feat-flight-deck-ringworld-flight-hardening`
- **Scope:** `apps/web/src/flight-deck/{boot.ts,telemetry.ts,ui.ts,flight-deck.test.ts}` + `apps/web/src/ringworld-flight/{envelope.ts,tools-dock.ts,ringworld-flight.test.ts,ringworld-flight.browser.test.ts}` + this log.

## Real Bugs Fixed & Hardening
### 1. `apps/web/src/ringworld-flight/**` (v3)
- **26/26 live generator parity & prototype-leak fix (`envelope.ts`):** added missing curated flight profiles for `bioluminescent-fjords-v1` and `redwood-calderas-v1`; exported `hasCuratedRingworldFlightGenerator`, `MAX_RINGWORLD_FLIGHT_WARNING_CHARS = 180`, and zero-regex C0/DEL/C1 `sanitizeRingworldFlightText`; guarded `GENERATOR_FLIGHT_PROFILES[rawGen]` with `Object.hasOwn` so prototype keys (`toString`, `constructor`, `__proto__`) never leak `Object.prototype` functions.
- **Defaulted Option B 3L+3W & prototype-safe envelope sanitizer (`envelope.ts`):** updated `resolveRingworldFlightBandPairs` to resolve omitted/non-finite `bands` on `ends === 'caps'` + trimmed lowercase `'oneill-banded-v1'` to `3` pairs (keeping explicit Option A `bands < 2` and open rings at `0`); hardened `sanitizeRingworldFlightEnvelope` with `!Array.isArray` + `Object.hasOwn` + C0/DEL/C1 warning sanitization.
- **Clean View dialog hide, stale async `<dialog>` `'close'` guard & URL/mobile hardening (`tools-dock.ts`):** added all 4 Clean View CSS selectors for `dialog.aw-rf-dialog` (previously only `.aw-rf-dock` was hidden!), guarded `onDialogClose` against stale queued `'close'` events when `isOpen()` is true, suppressed `toggleButton.focus()` in Clean View, rejected `//`/`/\` pathnames in `buildFlightOverlayToggleUrl`, and upgraded dialog/mobile CSS to `dvh`/`dvw`, `box-sizing: border-box`, `overscroll-behavior: contain`, `overflow-wrap: anywhere`, and `min-height: 36px` touch targets (zero `!important`).

### 2. `apps/web/src/flight-deck/**`
- **`visibilitychange` rAF pause/resume & full isolation (`boot.ts`):** paused `requestAnimationFrame` when `document.hidden === true` and resumed cleanly on `visibilitychange` (detaching idempotently on `stop()`); added `body.aw-clean` and `.aw-clean` to `hasCleanModeActive`; walked full `e.composedPath()`; isolated `readLiveView`, `readCurrentView`, `obs.event`, `sim.on`, `onRingChange`, `addEventListener`, and `stop()` teardown in `try/catch`.
- **Overflow-safe `ts0 = 1e305` / `s = 1e308` wrap & prototype-safe profile lookup (`telemetry.ts`):** exported `wrapFlightDeckAbsS` & `safeFlightDeckDeltaS` (`TILE_BASE_M` modular fallback), guarded `PROFILE_ENVELOPES` with `Object.hasOwn`, and rejected nullish/array `input` fields cleanly.
- **Ref-counted style lifecycle & 5-selector Clean View / mobile CSS (`ui.ts`):** replaced single-owner `createdStyle` boolean with `WeakMap<Document, number>` ref-counting so destroying one instance never strips CSS from a sibling; completed `.aw-clean .aw-flight-deck` (5th selector), upgraded to `100dvh`/`100dvw` + `overscroll-behavior: contain` + `overflow-wrap: anywhere` + `@media (max-width: 600px)` `min-height: 36px` touch targets (zero `!important`).

## Verification
- `./node_modules/.bin/biome check apps/web/src/flight-deck/ apps/web/src/ringworld-flight/`: **11 files, 0 issues**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`src/flight-deck/ src/ringworld-flight/ src/skeleton/bundle-diet.test.ts`): **3/3 files, 19/19 PASS (`1.04 s`, `computeFlightDeckTelemetry = 0.00094 ms/call` vs `0.050 ms` budget)**
- `@arcward/web` real Chromium (`--project chromium-isolated src/flight-deck/flight-deck.browser.test.ts src/ringworld-flight/ringworld-flight.browser.test.ts`): **2/2 files, 4/4 PASS (`22 ms` + `66 ms`)**
- `vite build` (`apps/web`): **PASS (`2,180` modules, `1.15 s`)**
