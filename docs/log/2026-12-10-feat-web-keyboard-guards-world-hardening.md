# 2026-12-10 — Core Web `world.ts` Shared-World Preservation & `keyboard-guards.ts` Hardening (Milestone `#135`)

- **Tool / model:** `[antigravity gemini-4-neon]` (swarm worker `contracts`)
- **Branch:** `antigravity/feat-web-keyboard-guards-world-hardening`
- **Owned files touched:**
  - `apps/web/src/world.ts`
  - `apps/web/src/world.test.ts`
  - `apps/web/src/keyboard-guards.ts`
  - `apps/web/src/keyboard-guards.test.ts`
  - `docs/log/2026-12-10-feat-web-keyboard-guards-world-hardening.md`

## What changed & bugs fixed

1. **`apps/web/src/world.ts`:**
   - **Fixed `/w/` shared-world downgrade bug in `addressFromView()`:** Preserved `base.shared === true` on returned `WorldAddress` objects so URL syncing on canonical `/w/<ring>/...` shared worlds no longer silently drops `shared` and rewrites the address to `/r/<ring>/...`.
   - **Malformed-input & `-0` hardening:** Added `isPlainRecord()` and `normalizeZero()` helpers across `buildRing`, `safeSectorSize`, `safeAbsSOnRing`, `placeFromAddress`, `sectorOf`, `timeForT`, `tAt`, and `addressFromView` so nullish/array `spec`/`a`/`pos`/`base`/`view`, non-string `a.sector`, negative/non-finite decoded sector indices, overflowing `dyM` offsets, and negative-zero coordinates/angles stay finite and clean without throwing.
2. **`apps/web/src/keyboard-guards.ts`:**
   - **Expanded Clean View detection (`isCleanViewActive`):** Added `body.classList.contains('aw-clean')` and a separate `querySelector('.aw-clean')` fallback (preserving exact-string `.aw-ui.aw-clean` stub compatibility) plus `KeyboardGuardDocumentLike.body` typing.
   - **Expanded editable control detection:** Added `'spinbutton'` to `EDITABLE_ARIA_ROLES`, added `getAttribute('contenteditable')` and `getAttribute('type')` fallbacks for stub/DOM elements, and walked open `shadowRoot.activeElement` chains (bounded to `MAX_SHADOW_ACTIVE_DEPTH = 8` with cycle protection) inside `isEditableKeyTarget`.
   - **Defensive input guards:** Rejected arrays across `isEditableElement`, `isEditableKeyTarget`, `hasOpenModalDialog`, `isCleanViewActive`, and `shouldHandlePanelEscape`, and wrapped `shouldHandlePanelEscape` event getter reads in `try/catch`.
3. **Tests (`apps/web/src/world.test.ts`, `apps/web/src/keyboard-guards.test.ts`):**
   - Added regression tests covering `/w/` shared-world preservation vs `/r/` default, `-0` normalization, nullish/array/non-string inputs in `world.ts`, `'spinbutton'` role, `getAttribute('contenteditable')`/`getAttribute('type')`, open `shadowRoot.activeElement` walk & cycle guard, `body.aw-clean`/`.aw-clean` Clean View checks, and array/throwing event stubs.

## Verification

- `pnpm exec biome check apps/web/src/world.ts apps/web/src/world.test.ts apps/web/src/keyboard-guards.ts apps/web/src/keyboard-guards.test.ts`: **4 files, 0 issues**
- `pnpm exec tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `pnpm --filter @arcward/web exec vitest run --project node src/world.test.ts src/keyboard-guards.test.ts src/skeleton/bundle-diet.test.ts`: **3/3 files, 21/21 PASS (`1.12 s`)**
- `pnpm --filter @arcward/web build`: **PASS (`2,180` modules, `1.32 s`)**
