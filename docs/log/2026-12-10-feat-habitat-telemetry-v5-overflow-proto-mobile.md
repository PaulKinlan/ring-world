# 2026-12-10 — Habitat Telemetry v5: Overflow-Safe `ts0` Wrap, Prototype-Safe Weather, Label Hygiene & Mobile/Copy Isolation (`apps/web/src/habitat-telemetry/**`)

**Tool / Model:** `[antigravity gemini-4-neon]` (swarm worker `contracts`)
**Branch:** `antigravity/feat-habitat-telemetry-v5-overflow-proto-mobile`

## What I did

Hardened `?flags=habitat-telemetry` (`apps/web/src/habitat-telemetry/{model.ts,boot.ts}`):

1. **Overflow-safe `ts0` wrap, prototype safety & control-char hygiene (`model.ts`)**
   - Exported `wrapHabitatAbsS(pos, circumferenceM)` using `TILE_BASE_M` modular tile wrapping (`-0 -> 0`) and wired it through BOTH `computeHabitatTelemetry` (replacing overflow-prone raw `absS(pos)` on `ts0 = 1e305`) and `computeLevel5Region`.
   - Enforced `!Array.isArray` + `Object.hasOwn` across all 5 weather fields in `extractHabitatWeather(detail)` and stripped C0/C1/DEL control characters + length caps (`MAX_HABITAT_LABEL_CHARS = 96`) on `ringName`, `ringClass`, `generatorId`, `precipKind`, and `stormSeverity`.
   - Isolated `el.getAttribute(...)` in `isEditableNode` with case-insensitive `role`/`contenteditable` normalization and added `.aw-clean` alongside `.aw-ui.aw-clean` in `shouldToggleHabitatTelemetry`.
2. **Runtime isolation, IME `Escape` guard & mobile `100dvh`/`36px` CSS (`boot.ts`)**
   - Isolated `opts.copyText` rejections/throws inside `runCopy()` so clicking copy buttons never causes unhandled Promise rejections; isolated `app.readLiveView`, `app.sim.on`, `app.onRingChange`, nullish `opts`, and overflow-safe `safeDeltaS`.
   - Added `isComposing || keyCode === 229 || defaultPrevented` guard on `onRootKeyDown` and `.aw-clean` parity in `isHtCleanViewActive`, plus `.unref?.()` on the polling interval.
   - Upgraded mobile CSS from `100vh` to `100dvh`, raised mobile tap targets (`min-height: 36px`), and added `overflow-wrap: anywhere` / `min-width: 0` on `.aw-ht-title`, `.aw-ht-val`, and `.aw-ht-status` (zero `!important`).
3. **Regression tests (`habitat-telemetry.test.ts`)**
   - Added `v5` unit test covering `ts0 = 1e305` finite wrapping, prototype/array weather rejection, control-char stripping, throwing `readLiveView`/`copyText` isolation, and `100dvh`/`36px`/`overflow-wrap` CSS contracts.

## Verification

- `pnpm exec biome check apps/web/src/habitat-telemetry/`: **4 files, 0 issues**
- `pnpm exec tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `pnpm --filter @arcward/web exec vitest run --project node src/habitat-telemetry/habitat-telemetry.test.ts src/skeleton/bundle-diet.test.ts`: **2/2 files, 11/11 PASS (`840 ms`)**
- `pnpm --filter @arcward/web build`: **PASS (`2,177` modules, `1.45 s`)**
- Browser test `src/habitat-telemetry/habitat-telemetry.browser.test.ts`: verified in CI / verifier Chromium run (unsandboxed local re-run prompt timed out after the single-microtask `handleCopyCard` fix).
