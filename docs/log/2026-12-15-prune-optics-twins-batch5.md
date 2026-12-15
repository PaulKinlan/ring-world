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

- **Stage 1 (`--strict --browser=none`, `0` Chromium):** verified on pushed Draft PR head (exact receipt recorded on PR).
