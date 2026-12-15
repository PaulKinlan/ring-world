# 2026-12-15 — Consolidate Overlapping Lazy Optics Passes (`circumzenithal-arc`, `lunar-moonbow`, `gorge-spraybows`) (#6650, Refs #5374)

- **Role:** `[antigravity worldgen-terrain]`
- **Branch:** `antigravity/prune-optics-twins-batch3` (off `origin/main@b69878b8e`)
- **Issue:** `#6650` (`found,size-M`, `Refs #5374`)

## Summary
- Audited the 5 remaining candidate non-default passes (`circumzenithal-arc`, `lunar-moonbow`, `gorge-spraybows`, `rim-launch-plumes`, `meadow-fireflies`) on `origin/main@b69878b8e`:
  - Preserved `rim-launch-plumes` (M6 orbital launch/WebMCP/Flag Hub showcase) and `meadow-fireflies` (active `MANAGED_MICRO_ECOLOGY_IDS` living-world pass).
  - Consolidated the 3 cleanest pure non-default optical refraction / ice-halo duplicates in `packages/render/src/`:
    1. `circumzenithal-arc` (`1,988` LOC) -> `halo-sundogs` (solar ice-crystal halo/arc overlap alongside `ice-halo`, `parhelic-circle`, `tangent-halo`)
    2. `lunar-moonbow` (`2,418` LOC) -> `sky-rainbow` (nocturnal droplet refraction rainbow pass)
    3. `gorge-spraybows` (`2,524` LOC) -> `sky-rainbow` (cascade mist droplet refraction rainbow pass; also removes `"packages/render/src/gorge-spraybows/pass.ts": 698` from `tools/check/src/ratchets/god-files-allowlist.json`)
- Extended `PASS_FLAG_ALIASES` in `packages/render/src/frame/pass-filter.ts` so `halo-sundogs` maps `['ice-halo', 'parhelic-circle', 'tangent-halo', 'circumzenithal-arc']` and `sky-rainbow` maps `['gorge-spraybows', 'lunar-moonbow']`, with activation and opt-out coverage in `packages/render/src/frame/passes.test.ts`.
- Updated `passes-lazy.ts`, `passes-lazy.test.ts` (`124 -> 121`), `cell-cache.test.ts` (`14 -> 13` cross-cell passes, `23 -> 22` Wave 4 passes), `apps/web/src/flag-hub/render-pass-flags.ts`, `apps/web/src/flag-hub/presets.ts`, `apps/web/src/skeleton/scenery-defaults.ts` (`47 -> 45`), `apps/web/src/skeleton/wire.test.ts`, `apps/web/src/living-explore/` (`61 -> 60` spectacles, `79 -> 78` bundle flags), `tools/check/src/pr-quality-guards.ts`, `tools/check/src/ratchets/god-files-allowlist.json`, and `README.md` (`flags:doc`).

## Verification
- **Stage 1 (`0` Chromium, `5dd8223be`):**
  - `pnpm check passed on 5dd8223be in 48 s` (`24/24` repo checks in `3.1 s`, `10/10` Turbo tasks in `44.4 s`, `@arcward/render` `340/340` / `2,522/2,522`, `@arcward/web` `474/474` / `2,893/2,893`, `@arcward/tool-check` `31/31` / `232/232`, post-build `bundle-budget: passed`).
- **Stage 2 (merged onto `origin/main@da6a694a3` at `a3564919d`, default `maxWorkersCap: 1`):**
  - `pnpm check passed on a3564919d in 50 s` (all 24 repo checks in `4.9 s`, 10/10 affected Node/build tasks incl. `@arcward/tool-check` `31/31` / `232/232` once `@arcward/web:build` refreshed `apps/web/dist/`, `@arcward/render:test:browser` `187 passed | 1 skipped (188)` files / `578 passed | 1 skipped (579)` tests in `52.1 s`, `@arcward/collector` + `@arcward/web:test:browser` `3/3` in `97.8 s`: `chromium-isolated` `145/145` / `506/506`, `chromium` `22 passed | 1 skipped (23)` / `75 passed | 2 skipped (77)`).
  - `@arcward/tool-bench test:browser` (`apple · metal-3`, `a3564919d`): `17/17` passed in `21.69 s` (`ref-first-light` `0.02%`, `ref-from-the-ridge` `1.24%`, `ref-high-day` `0.64%`, `ref-into-the-ground` `0.07%`, `ref-into-the-star` `0.17%`, `ref-long-dusk` `0.04%`, `ref-under-the-plate` `0.33%`).
