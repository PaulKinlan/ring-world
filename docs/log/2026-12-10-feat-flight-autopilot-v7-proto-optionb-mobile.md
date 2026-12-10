# 2026-12-10 — Flight Autopilot v7 Hardening (`apps/web/src/flight-autopilot/**`)

Tool / model: `antigravity gemini-4-neon`
Branch: `antigravity/feat-flight-autopilot-v7-proto-optionb-mobile`

## What changed

Hardened `?flags=flight-autopilot` (`apps/web/src/flight-autopilot/**`) strictly inside its owned folder:

1. **Prototype-key crash fix across 3 generator profile lookups (`model.ts`):**
   - Guarded `CIRCUIT_GENERATOR_PROFILES` lookups with `Object.hasOwn` in `resolveAutopilotGeneratorDefaults`, `buildAutopilotScenicCircuit`, and `buildAutopilotTelemetry` so `'toString'`/`'constructor'`/`'__proto__'` generator strings no longer return `Object.prototype` functions or crash `profile.stops[0]` with `TypeError`.
2. **Overflow-safe `ts0 = 1e305` wrapping & throwing height-sampler isolation (`model.ts`):**
   - Exported `wrapAutopilotAbsS(pos, circumferenceM)` using modular `TILE_BASE_M` arithmetic and wired it across `resolveOneillStripCorridor`, `buildAutopilotScenicCircuit`, `engageAutopilotPreset`, `stepAutopilotSession`, and `buildAutopilotCircuitShareUrl` (eliminating `"Glass Window Strip NaN/3"` and `?s=Infinity` at extreme `ts0 = 1e305`).
   - Isolated `sampleHeightM` calls inside `stepAutopilotSession` via `safeSampleHeight` (`try/catch`) so a throwing terrain sampler never crashes the rAF flight loop.
3. **Strict `http(s)` share URL origin & prototype-safe craft envelope (`model.ts`, `boot.ts`):**
   - Restricted `buildAutopilotCircuitShareUrl` to `http:`/`https:` origins (rejecting `javascript:`/`file:`/`data:` URLs), blocked protocol-relative `//evil` pathnames while preserving `/w/` shared-world URLs, and sanitized non-finite `s`/`u`/`alt` query params.
   - Hardened `sanitizeCraftEnvelopeSnapshot` with `!Array.isArray(detail)` and `Object.hasOwn` across every field.
4. **Mobile `390×844` dialog overflow fix (`396px -> <= 370px`), 5-selector Clean View & bare-`/` yields (`boot.ts`):**
   - Added `box-sizing: border-box`, `max-width: calc(100vw - 20px)`, `overscroll-behavior: contain`, and `100dvh` height clamps on `.aw-fa-dialog` (fixing the real `396px > 390px` horizontal overflow on `390×844` mobile).
   - Added 5th Clean View selector `.aw-clean .aw-fa-host` / `.aw-clean dialog.aw-fa-dialog` and wired `isFlightAutopilotCleanViewActive(doc)` into `setOpen(false)` and `onDialogClose()` focus restoration.
   - Added monotonic `:where(body:has(...))` dialog height yields for bare-`/` `.aw-p-audio-captions` and `.aw-toast.aw-show`, `overflow-wrap: anywhere` on `.aw-fa-status`, and `@media (max-width: 600px)` `min-height: 36px` mobile tap targets on `.aw-fa-chip`, `.aw-fa-close`, and `.aw-fa-switch` (zero `!important`, `@media (forced-colors: active)` last).

## Verification & measurements

- `./node_modules/.bin/biome check apps/web/src/flight-autopilot/`: **4 files, 0 issues**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`src/flight-autopilot/ src/skeleton/bundle-diet.test.ts`): **2/2 files, 18/18 PASS (`789 ms`)**
- `@arcward/web` real Chromium (`--project chromium-isolated src/flight-autopilot/flight-autopilot.browser.test.ts`): **1/1 file, 3/3 PASS (`35 ms`, verified `390×844` open dialog `0 px` horizontal overflow, captions+toast height yield, and `>= 36 px` mobile chip tap height)**
- `pnpm --filter @arcward/web build`: **PASS (`2,170` modules, `1.13 s`)**
