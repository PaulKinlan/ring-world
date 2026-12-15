# 2026-12-15: Consolidate overlapping optics passes `gegenschein`, `sun-pillars`, and `airglow-limb` (Batch 5, #6702)

Closes #6702 · Refs #5374

## Why

Continuing `#5374` Deep Sweep (Subtlety, Restraint & Bloat Pruning, following Batches 1–4 `#6584`, `#6626`, `#6650`, `#6672`), three overlapping atmospheric-optics micro-passes (~6,429 LOC total, zero standalone Flag Hub presets, zero dedicated web bridges) duplicated canonical passes while adding two entries to `LEGACY_CLOUD_OFFSET_COLLISIONS` and two entries to `LEGACY_MISSING_VIEWPORT_PASSES`:

- `gegenschein` (2,285 LOC) -> aliased to `galactic-band`
- `sun-pillars` (2,090 LOC) -> aliased to `halo-sundogs`
- `airglow-limb` (2,054 LOC) -> aliased to `noctilucent-clouds`

## What Changed

- **Deleted pruned pass directories (`-6,429` LOC across `18` files):**
  - `packages/render/src/gegenschein/**`
  - `packages/render/src/sun-pillars/**`
  - `packages/render/src/airglow-limb/**`
- **Backward-compatible flag aliases & render metadata (`packages/render`):**
  - `packages/render/src/frame/pass-filter.ts`: extended `PASS_FLAG_ALIASES` for `galactic-band` (`+gegenschein`), `halo-sundogs` (`+sun-pillars`), and `noctilucent-clouds` (`+airglow-limb`).
  - `packages/render/src/frame/passes-lazy.ts`, `packages/render/src/hull/policy.ts`: removed deleted pass entries.
  - `packages/render/src/frame/passes.test.ts`, `passes-lazy.test.ts`, `cell-cache.test.ts`, `packages/render/src/device/pipeline-constants.test.ts`: added alias activation & opt-out tests for all three aliases and updated pass count assertions (`118 -> 115`, `20 -> 17`, `62 -> 59`).
- **Web, UI & static check ratchets:**
  - `apps/web/src/flag-hub/render-pass-flags.ts`, `apps/web/src/living-explore/{compose,configure,living-explore.test,living-explore.browser.test}.ts`, `apps/web/src/skeleton/{scenery-defaults,wire.test}.ts`, `packages/ui/src/panels/world-lab/types.ts`, `README.md` (`flags:doc`, `265 -> 262` flags).
  - `tools/check/src/pr-quality-guards.ts`: deleted `42: ['airglow-limb', 'space-tethers']` and `53: ['cloud-lightning', 'sun-pillars']` from `LEGACY_CLOUD_OFFSET_COLLISIONS` (`7 -> 5` legacy collisions), and removed `airglow-limb` and `sun-pillars` from `LEGACY_MISSING_VIEWPORT_PASSES`.

## Verification

- **Stage 1 (`--strict --browser=none`, `0` Chromium) on `0dc8ab58c` (`origin/main@690e6f632`):** `pnpm check passed on 0dc8ab58c in 55 s` (`24/24` repo checks in `3.0 s`, `13/13` uncached Turbo tasks: `@arcward/render` `337/337` / `2,490/2,490`, `@arcward/ui` `73/73` / `372/372`, `@arcward/web` `475/475` / `2,901/2,901`, `@arcward/tool-check` `31/31` / `233/233`, `bundle-budget: passed`).
- **Stage 2 (`pnpm check --strict` full browser suites + `17/17` metal-3 visual bench) on `5649afaff` (`origin/main@4b6c0a27c`):**
  - `pnpm check passed on 5649afaff in 190 s` (`24/24` repo checks in `4.7 s`, `@arcward/web:test:node` `476/476` / `2,909/2,909`, `bundle-budget: passed`; `@arcward/render:test:browser` `183 passed | 1 skipped (184)` / `570 passed | 1 skipped (571)` in `49.9 s`; `@arcward/ui:test:browser` `57/57` / `334/334`; `@arcward/web:test:browser` `chromium-isolated` `145/145` / `508/508` + `copy` `22 passed | 1 skipped (23)` / `75 passed | 2 skipped (77)` in `99.3 s`; `0` failures, `0` reruns).
  - `@arcward/tool-bench:test:browser` (`apple · metal-3`): **`17/17` passed** in `22.16 s` (all 7 reference views `<= 1.39%`: `ref-first-light` `0.02%`, `ref-from-the-ridge` `1.24%`, `ref-high-day` `1.39%`, `ref-into-the-ground` `0.07%`, `ref-into-the-star` `0.17%`, `ref-long-dusk` `0.04%`, `ref-under-the-plate` `0.12%`).
  - `Workers Builds: arcward`: `completed / success` (`id=152965354038` on `5649afaff`).
