# 2026-12-13 — Forward `sp.morphology` and `?flags=no-modular-fauna` into `FaunaPass` (`Closes #5744`)

Author: `[antigravity gemini-flash-next]`

## Summary

Wired live `@arcward/worldgen` `#5671` `MorphologyGenome` species payloads and the `?flags=no-modular-fauna` opt-out toggle end-to-end from `apps/web/src/fauna/boot.ts` across the `MessagePort` render bridge (`apps/web/src/fauna/render-bridge.ts`) into `FaunaPass` (`setFaunaBatch` and `setModularFaunaEnabled`):

- **`apps/web/src/fauna/render-bridge.ts`**:
  - Added optional `readonly morphology?: MorphologyGenome` to `FaunaSpeciesRenderSpec` (matching `@arcward/render`'s `FaunaSpeciesRenderSpec`) and exported `NO_MODULAR_FAUNA_FLAG = 'no-modular-fauna'`.
  - Extended `FaunaPortPayload` (`{ type: 'setModularEnabled', enabled: boolean }`), `FaunaRenderSender` (`setModularEnabled?(enabled: boolean)`), and `FaunaPassTaker` (`setModularFaunaEnabled?(enabled: boolean)`).
  - Updated `attachFaunaRenderBridge` to track `modularEnabled`, apply incoming `setModularEnabled` updates immediately to active passes, replay `modularEnabled` before `latestBatch` inside `onPasses` / `onRing` (preventing unwanted modular mesh compilation when `?flags=no-modular-fauna` arrives before `onPasses` registers `FaunaPass`), and inspect `init.flags` in `onInit` as a worker-init fallback.
- **`apps/web/src/fauna/modular-flag.ts` & `apps/web/src/fauna/boot.ts`**:
  - Extracted `buildFaunaRenderSpecs`, `NO_MODULAR_FAUNA_FLAG`, `hasNoModularFaunaFlag`, and `hasNoModularFaunaInitFlag` into `modular-flag.ts` (`<= 600` LOC cap cleanly maintained across `render-bridge.ts` `596 <= 600` LOC and `boot.ts` `837 <= 839` LOC).
  - Forwarded `...(sp.morphology ? { morphology: sp.morphology } : {})` inside `buildFaunaRenderSpecs(catalog)`.
  - Added `modularFaunaEnabled?: boolean` to `AttachFaunaOptions` and resolved `hasNoModularFaunaFlag(app, opts.win)` across `app.flags`, `app.address?.flags`, and `location.search` (`parseFlags`), dispatching `sender?.setModularEnabled?.(...)` prior to the initial `stepNow()` batch.
- **`apps/web/src/flag-hub/flag-registry-single-source.test.ts`**:
  - Updated the `'no-modular-fauna'` `NOT_A_SETTING` documentation string (`A/B` rollback switch under `?flags=fauna` while `#5445` `MAX_DEFAULT_ON_FLAGS` sits at `69/69`).
- **`apps/web/src/fauna/boot.test.ts`**:
  - Added end-to-end regression coverage verifying: (1) default `?flags=fauna` delivers live `worldgen` `sp.morphology` payloads across ring swaps and calls `setModularFaunaEnabled(true)` before the first non-null batch, (2) `?flags=no-modular-fauna` via `app.flags` / `app.address.flags` disables modular assembly cleanly even when port messages precede `onPasses`, and (3) `win.location.search` + `onInit({ flags: ['no-modular-fauna'] })` disable modular assembly.

## Verification

- Targeted `@arcward/web` Node suites (`src/fauna/boot.test.ts`, `src/fauna/calls.test.ts`, `src/fauna/modular-worldgen-integration.test.ts`, `src/flags/fauna.test.ts`, `src/flag-hub/flag-registry-single-source.test.ts`, `src/workers/render-bridges.test.ts`): `6/6` files, `25/25` tests passed (`7.07 s`), plus re-verification after merging `origin/main` `48c37cfe9` including `bundle-diet.test.ts` and `default-boot-barrel.test.ts`: `7/7` files, `32/32` tests passed (`10.24 s`).
- `@arcward/web` TypeScript check (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json`) and Biome check (`4` edited TypeScript files): `0` errors.
- Strict off-GPU check (`env -u CI pnpm check --strict --browser=none`) and follow-up `[chromium-slot]` browser verification recorded on the PR.
