# 2026-12-10 — Web Craft Bridge, Envelope, Audio & Soundscape Hardening (`apps/web/src/craft/**`)

Tool / model: `antigravity gemini-4-neon`
Branch: `antigravity/feat-craft-web-optionb-overflow-isolation`

## What changed

Hardened `?flags=craft` runtime modules strictly inside `apps/web/src/craft/**`:

1. **Option B `NaN`/mixed-case bands, overflow-safe `ts0 = 1e305` wrap & own-property guards (`envelope-bridge.ts`):**
   - Updated `resolveWebCraftOptionBBandPairs` to normalize `bands: NaN` / omitted `bands` on trimmed case-insensitive `'oneill-banded-v1'` (`ends === 'caps'`) to `3` pairs (`3L+3W`).
   - Exported overflow-safe `wrapWebCraftAbsS(pos, circumferenceM)` (`TILE_BASE_M`) and wired it through `isWebCraftPosOverOptionBWindow` and `sampleWebCraftEnvelopeInto` so large finite `ts0 = 1e16` preserves sub-meter precision and extreme `ts0 = 1e305` never overflows to `NaN` (bypassing O'Neill glass-bay touchdown warnings).
   - Sanitized non-finite `pos.{ts0,s,u,h}` before populating `out.safeTouchdownPos` and enforced `Object.hasOwn` in `parseAutopilotActiveDetail`.
2. **Controller boundary & `matchMedia`/`readCurrentView` isolation (`controller.ts`):**
   - Tightened `isObjectRef` with `!Array.isArray(value)`, validated all four own finite fields in `isFiniteRingPos`, wrapped `app.readCurrentView()` in `safeReadCurrentView` (`try/catch`), and wrapped `win.matchMedia` + `mql.addEventListener` in `try/catch`.
3. **Teardown isolation in craft audio bridge (`audio.ts`):**
   - Guarded non-object `app` and isolated every `stop()`, gesture listener, a11y callback, and ring-swap call in `safeCall` so throwing `removeEventListener` or `offRing` never skips `ctrl.dispose()`.
4. **`+Infinity` slipstream spike guard (`soundscape-bridge.ts`):**
   - Tightened `clamp01` to return `0` on `!Number.isFinite(x)` (preventing `Number.POSITIVE_INFINITY` from `computeCraftAirspeedFactor` spiking `craftAirspeed` to `1`) and guarded `!Array.isArray(input.craft)`.

## Verification & measurements

- `./node_modules/.bin/biome check apps/web/src/craft/`: **12 files, 0 issues**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`src/craft/ src/skeleton/bundle-diet.test.ts`): **6/6 files, 28/28 PASS (`1.03 s`; `sampleWebCraftEnvelopeInto = 0.165 µs/call` vs `50 µs` budget)**
- `@arcward/web` real Chromium (`--project chromium-isolated src/craft/craft.browser.test.ts`): **1/1 file, 1/1 PASS (`3 ms`)**
- `pnpm --filter @arcward/web build`: **PASS (`2,175` modules, `1.16 s`)**
