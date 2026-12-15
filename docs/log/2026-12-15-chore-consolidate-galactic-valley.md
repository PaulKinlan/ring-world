# 2026-12-15 chore-6535: consolidate galactic-rift and valley-inversion

Who: [antigravity render-taa]. Issue #6535 (Refs #5374, #6468, #6486). This is proposal #3 from the 2026-12-15 post-diet read-only audit, and it follows the same pattern as #6486 / PR #6489.

## What changed

- Deleted two duplicate lazy render passes:
  - `packages/render/src/galactic-rift/**` (6 files, 2,171 LOC). The kept pass is `galactic-band`; both draw the night-sky galactic dust lane and star-cloud band.
  - `packages/render/src/valley-inversion/**` (5 files, 2,360 LOC). The kept pass is `valley-mist`; both draw dawn/dusk valley radiation fog.
- `packages/render/src/frame/pass-filter.ts`: `PASS_FLAG_ALIASES` gains `'galactic-band': 'galactic-rift'` and `'valley-mist': 'valley-inversion'`. Old `?flags=galactic-rift` / `?flags=valley-inversion` links now turn on the kept pass. An opt-out under either name (`no-` or `-`) wins.
- `packages/render/src/frame/passes-lazy.ts`: removed both `PASS_METADATA` entries.
- `packages/render/src/frame/passes.test.ts`: the alias test now also covers the two new aliases. It checks that the deleted ids are no longer discovered, and it checks opt-outs under both the legacy name and the canonical name.
- `apps/web/src/flag-hub/render-pass-flags.ts`: removed both catalog rows. The README flags table was regenerated with `pnpm --filter @arcward/web flags:doc` and drops from 279 to 277 flags.
- `tools/check/src/pr-quality-guards.ts` (viewport, perf-now and ring-gen legacy allowlists) and `tools/check/src/ratchets/god-files-allowlist.json` (`valley-inversion/pass.ts`): removed the entries for the deleted files.
- `packages/render/src/green-flash/types.ts` and `packages/render/src/meadow-butterflies/placement.ts`: two pass-order comments named the deleted passes. They now name the slot number instead.

## Why it is safe

- Neither pass is on by default, neither has a page flag file under `apps/web/src/flags/`, and neither is used by living-explore, Flag Hub presets or World Lab pairings.
- Both were split into lazy chunks, so players download nothing different. The saving is repo size and maintenance only.
- `docs/tasks/cylinder-light-sources-shader.md` still lists `galactic-rift` / `valley-inversion` files under `owns`. That is a historical, already-completed task spec, and it is left alone, as was done for `eclipse-corona` in #6489.

## Checks

- Stage 1 (no Chromium): `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none`. The result is recorded on the pull request.
