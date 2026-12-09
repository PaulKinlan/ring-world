# 2026-12-08: Physical World Artifacts PR 2/2 — Dormant UI, Private OPFS Store, Chime Audio Bridge & `?flags=physical-artifacts` (#194)

- **Tool / Model:** Antigravity (`hydrogen-l-tf-xhigh`)
- **Issue:** `#194` (`Closes #194`, completes `docs/tasks/physical-artifacts.md` after PR 1/2 `#962`)
- **Branch:** `antigravity/feat-194-physical-artifacts-ui`

## What changed

1. **`packages/ui/src/panels/artifacts/**`, `packages/ui/src/index.ts`, & `packages/ui/src/mount.browser.test.ts`**:
   - Added dormant panel `artifacts` (`area: 'bottom-left'`, `order: 55`): starts `el.hidden = true` with zero DOM nodes and zero rAF loop until `PHYSICAL_ARTIFACTS_EVENT` activates it (`0.0001 ms/frame` dormant).
   - Mounts `.aw-artifact-markers-layer` directly onto `.aw-ui` (outside `[data-panel="artifacts"]`'s `backdrop-filter` containing block so `position: fixed; inset: 0` spans the full viewport instead of being clipped to the `bottom-left` card).
   - Emits `PHYSICAL_ARTIFACTS_READY_EVENT` synchronously on `document` after attaching its listener so `mountUi()` resolving after `flag.apply(app)` never drops initial hydration.
   - Renders up to `12` projected markers (`projectRingPosInto`) with distinct river-bottle vs wind-chime styling, weathered patina opacity (`>= 0.68`/`0.72`), audible chime pulse cue (honoring `prefers-reduced-motion` and `forced-colors`), compact detail card (**Track as Waypoint**, **Copy Permalink**, **Remove**), read-only `?artifact=` arrival banner, and accessible `<dialog>` composer (`showModal()`, zero free-text inputs, WCAG 2.2 AA contrast `>= 4.5:1`, `Escape` focus restore).
   - Additive exports in `packages/ui/src/index.ts` and alphabetical `'artifacts'` entry in `packages/ui/src/mount.browser.test.ts`.
2. **`apps/web/src/artifacts/{permalink,store,boot}.ts` & `apps/web/src/flags/physical-artifacts.ts`**:
   - `store.ts`: private per-`RingKey` OPFS store (`arcward-artifacts/<fnv1a-hex>.json`) with automatic IndexedDB -> memory fallback, `5 s` debounce + `pagehide` flush, and atomic `RingArtifactLog.importSnapshot` validation.
   - `permalink.ts`: exact `@arcward/address` links with strictly validated `?artifact=bottle.<code>` or `?artifact=chime.<scale>.<material>` tokens.
   - `boot.ts`: wires `RingArtifactLog`, lazy `createWater(ringContext(spec))` only on first bottle drop or active loaded bottles (`0` water setup cost on chime-only sessions), `startChimeAudio()` + `windStrength()` spatial audio bridge + `AUDIO_SOUNDSCAPE_CUE_EVENT` directional captions, `app.onRingChange` hot-swap isolation, and `KeyY` hotkey guarded against `defaultPrevented`, modifiers, `repeat`, editable targets, `dialog[open]`, and `.aw-clean`.
   - `physical-artifacts.ts`: lazy flag module capturing `initialSearch` in `configure(opts)` before `app.ts` `replaceState` strips `?artifact=` tokens.
3. **Tests**:
   - `packages/ui/src/panels/artifacts/artifacts.test.ts` (`3/3` Node), `packages/ui/src/panels/artifacts/artifacts.browser.test.ts` (`4/4` Chromium)
   - `apps/web/src/artifacts/store.test.ts` (`4/4` Node), `apps/web/src/flags/physical-artifacts.test.ts` (`3/3` Node), `apps/web/src/flags/physical-artifacts.browser.test.ts` (`2/2` Chromium)

## Measurements & verification

- Merged `origin/main@442202b8` (picking up `#992` `'presence'` exports/`mount.browser.test.ts` entry and `#955` HUD `style.ts`/`layout-overlap.browser.test.ts`).
- `pnpm exec biome check --write packages/ui/ apps/web/`: `287` files checked, `0` errors (`108 ms`).
- `pnpm --filter @arcward/ui typecheck` & `pnpm --filter @arcward/web typecheck`: PASS.
- `pnpm --filter @arcward/ui exec vitest run --project node`: `19/19` files, `83/83` tests PASS (`345 ms`, incl. `artifacts/artifacts.test.ts` `3/3`).
- `pnpm --filter @arcward/web exec vitest run --project node`: `45/45` files, `251/251` tests PASS (incl. `artifacts/store.test.ts` `4/4` & `flags/physical-artifacts.test.ts` `3/3`).
- `pnpm --filter @arcward/ui exec vitest run --project chromium-isolated src/panels/artifacts/artifacts.browser.test.ts src/mount.browser.test.ts src/layout-overlap.browser.test.ts`: `3/3` files, `27/27` tests PASS (`4.52 s`), active 12-marker panel update **`0.0009 ms`** (budget `< 0.200 ms`), dormant `ui panel artifacts: 0.0001 ms/frame` (budget `< 0.002 ms`).
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/flags/physical-artifacts.browser.test.ts`: `1/1` file, `2/2` tests PASS (`1.74 s`).
- `pnpm --filter @arcward/web build`: PASS (`440` modules transformed, `338 ms`).
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`).
- Live Cloudflare Preview `?flags=physical-artifacts&artifact=chime.lydian.glass` verification posted on the PR once Workers Preview finishes deploying.
