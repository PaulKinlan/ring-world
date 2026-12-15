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

## Verification
- **Stage 1 (`0` Chromium, `081909604`):**
  - Targeted Node suites: `@arcward/render` frame `5/5` (`29/29`), `@arcward/web` Node `4/4` (`37/37`), `@arcward/tool-check` `31/31` (`232/232`).
  - `pnpm check --strict --browser=none` passed on `081909604` in `58 s` (`24/24` repo checks, `10/10` Turbo tasks, `@arcward/web` `472/472` / `2,873/2,873`, post-build `bundle-budget: passed`).
- **Stage 2 (merged onto `origin/main@5388743aa` at `245b20d7f`, default `maxWorkersCap: 1`, `0` cached, `0` reruns):**
  - `pnpm check passed on 245b20d7f in 187 s`:
    - `repo checks` (`24/24`): `4.7 s`
    - `typecheck, lint, Node tests, and build (affected)` (`10/10`): `35.5 s` (`@arcward/render` `343/343` / `2,542/2,542`; `@arcward/web` `474/474` / `2,893/2,893`; `bundle-budget: passed`)
    - `browser tests (full: @arcward/render)`: `190 passed | 1 skipped (191)` files / `585 passed | 1 skipped (586)` tests in `50.7 s`
    - `browser tests (full: @arcward/collector, @arcward/web)`: `3/3` tasks in `95.7 s` (`@arcward/web` `chromium-isolated` `145/145` / `506/506`, `chromium` `22 passed | 1 skipped (23)` / `75 passed | 2 skipped (77)`)
  - `@arcward/tool-bench test:browser` (`apple · metal-3`, `245b20d7f`): `17/17` passed in `21.21 s` (`ref-first-light` `0.02%`, `ref-from-the-ridge` `1.24%`, `ref-high-day` `0.80%`, `ref-into-the-ground` `0.07%`, `ref-into-the-star` `0.17%`, `ref-long-dusk` `0.04%`, `ref-under-the-plate` `0.28%`).
