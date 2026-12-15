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
- **Stage 1 (`0` Chromium):** Off-GPU `pnpm check --strict --browser=none` run after commit (recorded on the PR).
- **Stage 2:** Pending `[chromium-slot GRANTED]`.
