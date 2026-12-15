# 2026-12-15 — Consolidate Overlapping Lazy Optics Passes (`fog-bow`, `tangent-halo`, `parhelic-circle`) (#6626, Refs #5374)

- **Role:** `[antigravity worldgen-terrain]`
- **Branch:** `antigravity/prune-optics-twins-batch2` (off `origin/main@e37f7a85a`)
- **Issue:** `#6626` (`found,size-M`, `Refs #5374`)

## Summary
- Audited the 3 pairs initially queried (`cloud-glory`/`cloud-glories`, `noctilucent`/`noctilucent-clouds`, `subsun-glint`/`subsun-glitter`) on `origin/main@e37f7a85a` and confirmed all 3 were already consolidated and deleted in `#6469` and `#6489`.
- Executed Bloat Pruning Batch 2 (`Refs #5374`) across the next 3 redundant non-default lazy atmospheric optics passes in `packages/render/src/`:
  1. `fog-bow` (`1,802` LOC) -> `cloud-glories` (antisolar water-droplet cloudbow/fogbow; preserves Flag Hub preset, M3 render-bridge, and `world-lab` pairing)
  2. `tangent-halo` (`2,270` LOC) -> `halo-sundogs` (solar 22-deg halo + upper tangent arc)
  3. `parhelic-circle` (`2,203` LOC) -> `halo-sundogs` (horizontal parhelia / solar ice-crystal halo overlap)
- Extended `PASS_FLAG_ALIASES` in `packages/render/src/frame/pass-filter.ts` to support `string | readonly string[]` so `cloud-glories` aliases `['cloud-glory', 'fog-bow']` and `halo-sundogs` aliases `['ice-halo', 'parhelic-circle', 'tangent-halo']` while preserving both canonical and per-alias `no-<flag>` / `-<flag>` opt-out semantics.
- Updated `passes-lazy.ts`, `passes-lazy.test.ts` (`127 -> 124`), `passes.test.ts`, `cell-cache.test.ts` (`24 -> 23`), `apps/web/src/flag-hub/render-pass-flags.ts`, `apps/web/src/skeleton/scenery-defaults.ts` (`50 -> 47`), `apps/web/src/skeleton/wire.test.ts`, `apps/web/src/living-explore/` (`62 -> 61` spectacles, `80 -> 79` bundle flags), `tools/check/src/pr-quality-guards.ts`, and `README.md` (`flags:doc`).

## Verification (Stage 1 — `0` Chromium)
- Targeted Node suites:
  - `@arcward/render` Node frame suite: `5/5` files, `29/29` tests PASS
  - `@arcward/web` Node targeted suite (`catalog.test.ts`, `living-explore.test.ts`, `flags-doc.test.ts`, `wire.test.ts`): `4/4` files, `37/37` tests PASS
  - `@arcward/tool-check`: full suite PASS
- Stage 1 full off-GPU `pnpm check --strict --browser=none` run after commit (recorded on the PR).
