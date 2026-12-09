# 2026-12-09 — `fix-2902-sound-mixer-kelp-atlas-fog-bow` (Closes #2902)

Tool / Model: `[antigravity gemini-flash-next]` (`worldgen-terrain`)

## What was fixed

Resolved all four post-merge regressions tracked in `#2902`:

1. **`sound-mixer` (`#2791` regressions in `apps/web/src/sound-mixer/{boot.ts,sound-mixer.test.ts,sound-mixer.browser.test.ts}`):**
   - Restored `#2733` right-rail zero-overlap HUD dock (`top: 112px; right: 14px; flex-direction: column;`) replacing the reverted `bottom: 14px; right: 372px; flex-direction: column-reverse;`.
   - Added complete `@media (forced-colors: active)` rules covering root/pill/panel/badges/chips/buttons/presets/`aria-pressed`/`aria-checked`/`:focus-visible`/`input[type="range"]` (`accent-color: Highlight`) using system color tokens (`Canvas`, `CanvasText`, `ButtonFace`, `ButtonText`, `Highlight`, `HighlightText`).
   - Updated unit & Chromium browser tests to assert `#2733` placement and `@media (forced-colors: active)`.

2. **`kelp-forest` (`#2849` regressions in `packages/render/src/kelp-forest/{placement.ts,pass.test.ts}`):**
   - Replaced all 7 sub-field bit-shift hashes (`h0 >>> 4/8/16`, `h1 >>> 8/16`, `h2 >>> 8/16`, which collapsed 16-bit shifts to `[0, 1/256)` in `hashUnit`) with independent salted `mixHashU32(h, salt)` mixing so `jitterS`, `jitterU`, `topZ`, `frondHalfWidthM`, `phase01`, `swayAmpM`, and `amberTint` span their full `[0, 1)` unit ranges.
   - Added full-range spread assertions in `pass.test.ts` (`frondHalfWidthM`, `swayAmpM`, `amberTint`, `modU`).
   - Tightened `packKelpForestInto` `measureBudget` assertion from `10 ms` (`200x`) to the Rule-9 `10x` cap (`0.5 ms` for `< 0.05 ms` real budget) with `normalisedMs` logged to console.

3. **`ring-atlas` (`#2856` regressions in `apps/web/src/ring-atlas/{types.ts,boot.ts,ring-atlas.test.ts,ring-atlas.browser.test.ts}`):**
   - Replaced hand-rolled `?s=&u=&h=` share URLs in `buildCurrentCoordShareUrl` and `buildBookmarkShareUrl` with a shared `buildCanonicalCoordShareUrl` helper using `@arcward/address` `formatAddress` + `sectorOf` (round-trip verified against `parseAddress`, omitting `?s`/`?u`/`?h` while keeping safe fallback `RingSpec` handling for missing/partial specs).
   - Wired shared `../keyboard-guards.ts` (`shouldHandlePanelEscape` with own-dialog-excluding `escapeGuardDoc`, `isEditableKeyTarget`, `isCleanViewActive`) into capture-phase `onWindowKeyDown`, `onDialogKeyDown`, and `shouldToggleRingAtlas` so IME `229`/composition, editable inputs/textareas/ARIA textboxes, stacked foreign `<dialog open>` / `[aria-modal="true"]` overlays, and Clean View (`html.aw-clean` / `.aw-ui.aw-clean`) never close or steal `Escape` / trigger focus.
   - Added `getBoundingClientRect()` padding backdrop click guard in `onDialogClick`, Clean View `.aw-atlas-dialog` CSS hiding + visible-trigger focus guard across `setOpen(false)` / native `'close'`, and complete `@media (forced-colors: active)` styling (`Canvas`/`CanvasText`, `Field`/`FieldText`, `ButtonFace`/`ButtonText`, `Highlight`/`HighlightText`, `::backdrop`, `:focus-visible`).

4. **`fog-bow` (`#2858` regressions in `packages/render/src/fog-bow/{model.ts,pass.ts,pass.test.ts,pass.browser.test.ts}`):**
   - Pre-allocated `FogBowScratch.result` (`writePackResult`) so `packFogBowInto` mutates and returns the scratch slot with zero per-frame object allocations (`pass.test.ts` asserts identity `toBe(scratch.result)`).
   - Removed all raw `performance.now()` / `lastEncodeCpuMs` timing inside `FogBowPass.encode()`, and passed explicit `(encoder, targetW, targetH, ctx.width, ctx.height)` `applySharedColorViewport` on both shared coalesced and standalone render pass paths.
   - Migrated `pass.browser.test.ts` warm 1080p CPU frame budget check from unnormalized `lastEncodeCpuMs` to `@arcward/perfkit` `measureBudget`.

## Measurements & Checks

- `pnpm exec biome check` (17 files across all 4 modules): `0` errors.
- `pnpm --filter @arcward/render exec tsc --noEmit` & `pnpm --filter @arcward/web exec tsc --noEmit`: `0` errors.
- `pnpm --filter @arcward/render exec vitest run --project node src/kelp-forest/ src/fog-bow/`: `2/2` files (`11/11` tests) PASS.
  - `[kelp-forest] packKelpForestInto warm normalised=0.0165 ms (factor=1.00, real budget < 0.05 ms, Rule-9 10x cap 0.5 ms)`
  - `[fog-bow] packFogBowInto normalised=1834.6 ns/frame (0.00183 ms)`
- `pnpm --filter @arcward/web exec vitest run --project node src/sound-mixer/ src/ring-atlas/ src/keyboard-guards.test.ts`: `3/3` files (`18/18` tests) PASS.
- `CI=1 pnpm --filter @arcward/web exec vitest run src/sound-mixer/sound-mixer.browser.test.ts src/ring-atlas/ring-atlas.browser.test.ts`: `2/2` files (`2/2` tests) PASS.
- `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/kelp-forest/pass.browser.test.ts src/fog-bow/pass.browser.test.ts`: `2/2` files (`4/4` tests) PASS on Apple Metal 3.
  - `gpu.kelp-forest 1080p high (f16=true, sw=false, clusters=96, calls=1): p50 = 0.0540 ms, p95 = 0.0663 ms (n=6)`
  - `[fog-bow 1080p high] warm frame CPU=0.175 ms (f16=true, sw=false, cap=5 ms)`
- `node tools/check/src/cli.ts`: all `16` repo checks PASS.
- `pnpm --filter @arcward/web build`: `1,679` modules, built in `1.68s`.
