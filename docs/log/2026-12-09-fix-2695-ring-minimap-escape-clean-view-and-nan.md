# 2026-12-09 — Fix #2695: Harden `ring-minimap` Escape, Clean View, DOM stubs, and non-finite `pos`

- **Agent:** `[antigravity auto]` (`render-terrain`)
- **Branch:** `antigravity/fix-2695-ring-minimap-escape-clean-view-and-nan`
- **Issue:** Closes `#2695` (follow-up hardening for merged `#2641` / `?flags=ring-minimap`)

## Changes

1. **`apps/web/src/ring-minimap/diagram.ts`**
   - Guarded `computeMinimapSnapshot` and `computeOrbitalTerminatorSegments` against missing or non-finite `pos.ts0`, `pos.s`, `pos.u`, `pos.h`, `absS(pos)` overflow, and `timeS`, and added finite fallbacks in `createMinimapDiagram.update` so `NaN` / `Infinity` never propagate into `azimuthFraction`, `azimuthDeg`, `dotX`/`dotY`, `bandIdx`, `stripLabel`, or SVG attributes.
   - Extracted `try/catch`-hardened shared guards (`isRingMinimapCleanViewActive`, `hasRingMinimapOpenModal`, `shouldHandleRingMinimapEscape`) and reused them in `shouldIgnoreRingMinimapHotkey`, safely wrapping `composedPath()`, `e.target`, `doc.activeElement`, `doc.documentElement?.classList?.contains('aw-clean')`, and `doc.querySelector(...)`, and checking ARIA editable roles (`textbox`, `searchbox`, `combobox`) as well as text-node `parentElement`.
2. **`apps/web/src/ring-minimap/boot.ts`**
   - Updated capture-phase `onKeyDown` `Escape` handling to call `shouldHandleRingMinimapEscape(ev, doc)` (blocking `defaultPrevented`, `repeat`, modifiers, IME `isComposing`/`keyCode === 229`, editable/ARIA/Shadow DOM targets, `dialog[open]` + `[aria-modal="true"]:not([hidden])`, and Clean View) and guarded `dom?.trigger.focus?.()` with `!isRingMinimapCleanViewActive(doc)` so hidden triggers are never focused.
   - Allowed plain unmodified `KeyH` (Clean View toggle) to bubble out of `.aw-rm-root` in `onKeyStop`.
   - Added explicit `html.aw-clean .aw-rm-root` selector alongside `body:has(.aw-ui.aw-clean) .aw-rm-root` and `.aw-clean .aw-rm-root` in `RING_MINIMAP_CSS` (keeping zero `!important`, zero `.aw-ui[hidden]`, and zero `innerHTML`).
3. **`apps/web/src/ring-minimap/ring-minimap.test.ts`**
   - Added unit regression tests covering `[aria-modal="true"]:not([hidden])`, IME (`isComposing` & `keyCode === 229`), `repeat`, modifiers, editable targets (`target`, `composedPath()`, `doc.activeElement`, ARIA `textbox`/`searchbox`/`combobox`, text-node `parentElement`), Clean View (`html.aw-clean` & `.aw-ui.aw-clean`, never focusing hidden `trigger`), plain `KeyH` bubbling in `onKeyStop`, explicit `html.aw-clean .aw-rm-root` CSS rule, throwing DOM stubs, and non-finite `pos`/`timeS` yielding zero `NaN`/`Infinity` in snapshots and SVG attributes.

## Verification

- `pnpm exec biome check apps/web/src/ring-minimap/` — PASS (`4/4` files, `0` issues)
- `pnpm --filter @arcward/web exec tsc --noEmit` — PASS (`0` errors)
- `pnpm --filter @arcward/web exec vitest run --project node src/ring-minimap/` — PASS (`1/1` file, `8/8` tests)
- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest`)
- `pnpm --filter @arcward/web build` — PASS (`1516` modules transformed)
