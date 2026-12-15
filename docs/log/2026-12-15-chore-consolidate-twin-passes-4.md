# 2026-12-15 — Consolidate twin passes `shore-glow`, `rim-meteors` & `wingtip-trails` (`#6584`)

**Issue:** `#6584` (Refs `#5374`, `#6468`, `#6486`, `#6535`)
**Role:** `[antigravity worldgen-terrain]`
**Branch:** `antigravity/chore-consolidate-twin-passes-4`

## Summary

Removed three off-by-default lazy duplicate render passes (`16` files, `-5,852` LOC deleted) and mapped their legacy flags through `PASS_FLAG_ALIASES` to their canonical passes so existing `?flags=` bookmarks and `no-*`/`-*` opt-outs remain valid with zero loss of default features (`71` on-by-default flags unchanged; `README.md` `277 -> 274` flags):

1. `packages/render/src/shore-glow/**` (`6` files, `-1,933` LOC) -> aliased to `sea-phosphor` (already wired in `living-explore` and `world-lab`).
2. `packages/render/src/rim-meteors/**` (`5` files, `-1,830` LOC) -> aliased to `meteor-shower` (not promoted into zero-HUD `RINGWORLD_FLIGHT_FLAGS` because `apps/web/src/meteor-shower/boot.ts` mounts a visible `.aw-ms-hud` pill and `sky-delighters` is already in the bundle).
3. `packages/render/src/wingtip-trails/**` (`5` files, `-2,089` LOC; removed `wingtip-trails/pass.ts: 654` from `tools/check/src/ratchets/god-files-allowlist.json`) -> aliased to `sky-trails` (not promoted into zero-HUD `LIVING_EXPLORE_DEFAULT_SPECTACLES` / `RINGWORLD_FLIGHT_FLAGS` because `apps/web/src/sky-trails/boot.ts` mounts a visible `.aw-st-hud` pill and `sky-trails` is already listed in `RINGWORLD_FLIGHT_OPTIONAL_OVERLAY_FLAG_NAMES` / `tools-dock.ts`).

## Other Updates

- `packages/render/src/frame/pass-filter.ts`: added `'meteor-shower': 'rim-meteors'`, `'sea-phosphor': 'shore-glow'`, and `'sky-trails': 'wingtip-trails'` to `PASS_FLAG_ALIASES`.
- `packages/render/src/frame/passes-lazy.ts` & `apps/web/src/flag-hub/render-pass-flags.ts`: removed the three duplicate entries.
- `packages/render/src/frame/passes-lazy.test.ts`: lowered the bare-`/` dormant-pass floor `130 -> 127` matching the three removed lazy passes (`132 -> 129`).
- `packages/render/src/frame/passes.test.ts`: verified all three aliases activate their canonical pass, the removed pass ids are no longer discovered, and `no-*`/`-*` opt-outs (`no-sea-phosphor`, `-rim-meteors`, `-wingtip-trails`) disable them.
- `packages/render/src/{coastal-surf,habitat-lights,iceberg-drift,sea-traffic,sun-glitter}/placement.ts` & `packages/render/src/nacreous-clouds/types.ts`: replaced stale pass-name references in pass-order comments with slot numbers (`290`, `353`).
- `apps/web/src/living-explore/{compose,configure}.ts` & tests: deduplicated `shore-glow` onto `sea-phosphor` (replacing in presets/themes lacking it and removing duplicate rows/toggle, updating `Ocean & Coast: 13/13 ON` -> `12/12 ON` in `living-explore.browser.test.ts`) and removed `wingtip-trails` (`LIVING_EXPLORE_DEFAULT_SPECTACLES` `64 -> 62`, `LIVING_EXPLORE_FLAGS` `82 -> 80`).
- `apps/web/src/ringworld-flight/compose.ts` & test: removed `wingtip-trails` and `rim-meteors` (`RINGWORLD_FLIGHT_FLAGS` `24 -> 22`).
- `packages/ui/src/panels/world-lab/{types,panel.test}.ts`: removed duplicate `shore-glow` from `bioluminescent-fjords` `pairingFlags` (`sea-phosphor` remains), and updated the `sea-phosphor` filter test expectation to `['volcanic-archipelago', 'bioluminescent-fjords']` (both `oceans-ice` showcase cards carry `sea-phosphor`).
- `tools/check/src/pr-quality-guards.ts`: removed the three pass names from `LEGACY_MISSING_VIEWPORT_PASSES` and `packages/render/src/shore-glow/pass.ts` from `LEGACY_ENCODE_PERF_NOW_ALLOWLIST`.
- `README.md`: regenerated via `pnpm --filter @arcward/web flags:doc` (`277 -> 274` flags).

## Checks

- Stage 1 (`--browser=none`, `0` Chromium): pending on committed head.
- Stage 2 (`pnpm check --strict` + `17/17` `@arcward/tool-bench test:browser`): queued for `[chromium-slot]`.
