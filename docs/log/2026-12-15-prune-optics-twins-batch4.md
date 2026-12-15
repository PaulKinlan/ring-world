# 2026-12-15 — Consolidate Overlapping Lazy Optics Passes (`anticrepuscular-rays`, `nacreous-clouds`, `zodiacal-band`) (#6672, Refs #5374)

- **Role:** `[antigravity worldgen-terrain]`
- **Branch:** `antigravity/prune-optics-twins-batch4` (off `origin/main@8afc4a025`)
- **Issue:** `#6672` (`found,size-M`, `Refs #5374`)

## Summary
- Audited the remaining non-default lazy sky/atmosphere optics passes on `origin/main@8afc4a025`:
  - Preserved default-on `arch-optics`, `gegenschein` (asserted in `living-explore` themes), `subsun-glitter`, `arch-sunbeams`, and `chord-arc` (UI panel / M6 bridges).
  - Consolidated the 3 cleanest redundant non-default lazy atmospheric/deep-sky optics passes in `packages/render/src/`:
    1. `anticrepuscular-rays` (`2,100` LOC) -> `sun-shafts` (twilight crepuscular ray shafts overlapping `sun-shafts`; updated `world-lab` `pairingFlags` to `sun-shafts`)
    2. `nacreous-clouds` (`2,108` LOC) -> `noctilucent-clouds` (twilight stratospheric/mesospheric luminescent wave clouds)
    3. `zodiacal-band` (`2,031` LOC) -> `galactic-band` (nocturnal deep-sky ecliptic/galactic band glow)
- Extended `PASS_FLAG_ALIASES` in `packages/render/src/frame/pass-filter.ts` (`galactic-band: ['galactic-rift', 'zodiacal-band']`, `noctilucent-clouds: ['noctilucent', 'nacreous-clouds']`, `sun-shafts: 'anticrepuscular-rays'`) with canonical and per-alias opt-out coverage in `packages/render/src/frame/passes.test.ts`.
- Updated `passes-lazy.ts`, `passes-lazy.test.ts` (`121 -> 118`), `cell-cache.test.ts` (`22 -> 20` Wave 4 passes), `apps/web/src/flag-hub/render-pass-flags.ts`, `apps/web/src/skeleton/scenery-defaults.ts` (`45 -> 43`), `apps/web/src/skeleton/wire.test.ts`, `apps/web/src/living-explore/` (`60 -> 57` spectacles, `78 -> 75` bundle flags), `packages/ui/src/panels/world-lab/types.ts`, `tools/check/src/pr-quality-guards.ts`, and `README.md` (`flags:doc`).

## Verification
- **Stage 1 (`0` Chromium):** Off-GPU `pnpm check --strict --browser=none` run after commit (recorded on the PR).
- **Stage 2:** Pending `[chromium-slot GRANTED]`.
