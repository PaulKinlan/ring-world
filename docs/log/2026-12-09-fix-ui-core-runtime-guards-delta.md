# 2026-12-09 — `@arcward/ui` Core Runtime Guards Delta (Post-`#2151`)

- **Agent:** `render-taa` (`hydrogen-l-tf-high`)
- **Branch:** `antigravity/fix-ui-core-runtime-guards-delta`
- **Scope:** Clean `origin/main`-based delta carrying only unique guards from `origin/antigravity/fix-ui-core-runtime-guards` (`2eb79e13`) not already in merged `#2151`, preserving `#2151`'s `obs.error({ where, panel })` logging, backward-clock `schedule()`/`Math.max(0, performance.now() - t0)` guards, and `#5106` `[aria-modal="true"]:not([hidden])` discipline.

## What was done

1. **`packages/ui/src/dom.ts`:** Guarded nullish/non-object `attrs` in `h()`, nullish/non-DOM `el` in `setText()` / `setAttr()`, and coerced primitive non-string values before equality/mutation.
2. **`packages/ui/src/format.ts` & `format.test.ts`:** Eliminated `-0` and sub-ULP `-0.00` / `-0` formatting across `groupInt`, `sig`, `formatLength`, `formatDuration`, `formatGravity`, `formatScale`, `formatMs`, and added `>= 1e15`/`>= 1e21`/`>= 1e9` `sig()` routing to avoid scientific notation artifacts while keeping all `#2151` tests green.
3. **`packages/ui/src/scrim.ts` & `scrim.test.ts`:** Enforced `typeof sceneLuminance === 'number'`, clamped quantized alpha to `[SCRIM_ALPHA_MIN, SCRIM_ALPHA_MAX]`, and normalized `-0 -> +0` in `parseDatasetLuminance`.
4. **`packages/ui/src/mobile-layout.ts` & `mobile-layout.test.ts`:** Enforced `typeof === 'number'` and `typeof === 'object'` checks across `safePositiveDim`, `isFiniteBox`, `isPortrait`, and `phoneLayoutApplies` while keeping `#2151`'s `matchMedia` `try/catch`.
5. **`packages/ui/src/mount.ts` & `mount-guards.test.ts`:**
   - Added `isComposing`, Shadow DOM `composedPath()[0]` alongside `e.target` + `doc.activeElement`, ARIA `role` (`textbox`/`searchbox`/`combobox`) + `contenteditable` checks in `isTypingTarget`, and `[aria-modal="true"]:not([hidden])` (separated from `dialog[open]`, preserving `.aw-sheet`).
   - Added `root`/`ownerDocument` validation, `Array.isArray(options.panels)` valid-mount filtering, `if (destroyed) return;` in `invalidate`/`onOverlayKey`/`onSceneLuminance`, and isolated `removeEventListener`/`host.remove` cleanup in `destroy()`.

## Checks

- `biome check` (`9` touched files): PASS
- `@arcward/ui typecheck`: PASS
- `@arcward/ui` Node Vitest: `51/51` files (`177/177` tests) PASS
- `@arcward/ui` `chromium-isolated` (`mount.browser.test.ts`, `mount-lifecycle.browser.test.ts`, `mobile-layout.browser.test.ts`): `3/3` files (`47/47` tests) PASS
- `node tools/check/src/cli.ts`: PASS
