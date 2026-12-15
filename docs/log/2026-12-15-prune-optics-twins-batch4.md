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
- **Stage 1 (`0` Chromium, `faa6d4365`):**
  - `pnpm check passed on faa6d4365 in 41 s` (`24/24` repo checks in `4.5 s`, `13/13` Turbo tasks incl. `@arcward/render` `337/337` / `2,499/2,499`, `@arcward/ui` `73/73` / `372/372`, `@arcward/web` `474/474` / `2,897/2,897`, `@arcward/tool-check` `31/31` / `232/232`, post-build `bundle-budget: passed`).
- **Stage 2 (merged onto `origin/main@4d27663dd` at `a3f470965`, default `maxWorkersCap: 1`, `0` reruns):**
  - `pnpm check passed on a3f470965 in 172 s` (`24/24` repo checks in `5.4 s`, `13/13` Node/lint/typecheck/build tasks + `bundle-budget: passed`; `@arcward/render:test:browser` `184 passed | 1 skipped (185)` files / `572 passed | 1 skipped (573)` tests in `52.9 s`; `@arcward/collector`, `@arcward/ui` `57/57` / `334/334`, and `@arcward/web` `chromium-isolated` `145/145` / `506/506` + `chromium` `22 passed | 1 skipped (23)` / `75 passed | 2 skipped (77)` in `106.2 s`).
  - `@arcward/tool-bench test:browser` (`apple · metal-3`, `a3f470965`): `17/17` passed in `24.86 s` (`ref-first-light` `0.02%`, `ref-from-the-ridge` `1.24%`, `ref-high-day` `0.52%`, `ref-into-the-ground` `0.07%`, `ref-into-the-star` `0.17%`, `ref-long-dusk` `0.04%`, `ref-under-the-plate` `0.31%`).
- **Stage 2 refresh (merged onto `origin/main@664f0bf86` at `2e53aa2c3`, `Workers Builds: arcward` `completed / success`):**
  - `pnpm check passed on 2e53aa2c3 in 102 s` (`24/24` repo checks in `4.5 s`, `13/13` Node/build tasks + `bundle-budget: passed`, `@arcward/render:test:browser` cache hit; `@arcward/collector`, `@arcward/ui`, `@arcward/web` browser `4/4` in `92.9 s`: `@arcward/web` `chromium-isolated` `145/145` / `506/506`, `chromium` `22 passed | 1 skipped (23)` / `75 passed | 2 skipped (77)`).
  - `@arcward/tool-bench test:browser` (`apple · metal-3`, `2e53aa2c3`): `17/17` passed in `21.45 s` (`ref-first-light` `0.02%`, `ref-from-the-ridge` `1.24%`, `ref-high-day` `0.52%`, `ref-into-the-ground` `0.06%`, `ref-into-the-star` `0.17%`, `ref-long-dusk` `0.04%`, `ref-under-the-plate` `0.28%`).
