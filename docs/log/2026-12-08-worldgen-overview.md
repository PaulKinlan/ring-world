# 2026-12-08 worldgen-overview (task `worldgen-overview`, issue #39)

Tool: Antigravity (Gemini 4 Neon XHigh). Branch: `antigravity/worldgen-overview-1`. Pull request #197.

## What I did

- `packages/worldgen/src/overview/overview.ts`:
  - `generateOverview(ctx, width, height, rows?: readonly [number, number]): OverviewData`: evaluates `sampleCoarse(ctx, (x + 0.5) / width, ((y + 0.5) / height) * 2 - 1)` for every texel in `[r0, r1)`, producing linear-RGB RGBA8 `albedo` (`A = 255` water / `0` land, aligned with `@arcward/render`'s `SkyPass` `rgba8unorm` texture) and `Float32Array` `heights` in metres above datum. Row `y = 0` maps to `uNorm = -1` (`-W/2`) and row `height - 1` maps to `uNorm = +1` (`+W/2`).
  - `overviewSize(spec, maxWidth = 16384)`: geometry-derived default dimensions (never switching on `ringClass` names, per decision `2026-12-08-open-ring-classes`): `great` `16384 × 32`, `orbital` `8192 × 32`, `small` `4096 × 64`, `tuned` `8192 × 64`, `bishop` `4096 × 64`, with optional power-of-two `maxWidth` clamping for GPU texture limits.
  - `overviewTexelCoords(x, y, width, height)` and `splitOverviewRows(height, bands)` for clean `JobPool` row-band splitting.
- `packages/worldgen/src/overview/job.ts`:
  - Exports `jobHandler` for `GenJob` kind `'genOverview'` returning `{ result: { kind: 'overview', data }, transfer: [data.albedo.buffer, data.heights.buffer] }`. Auto-discovered by `packages/worldgen/src/worker.ts`'s `import.meta.glob('./**/job.ts', { eager: true })` with zero edits to `worker.ts`.
- Golden fingerprints (`packages/worldgen/golden/1-dev/overview.json`):
  - Initial `1-dev` overview fingerprints (`fingerprint64` over `albedo` and `heights` bytes) for all 5 presets (`bishop`, `great`, `orbital`, `small`, `tuned`) at `1024 × 32`, verified bit-for-bit in Node and Chromium.
- Package-level entries (coordinator-approved in #93; zero dependency, lockfile, or `core` edits):
  - Exported `generateOverview`, `overviewSize`, `overviewTexelCoords`, and `splitOverviewRows` from `packages/worldgen/src/index.ts`.
  - Stored `packages/worldgen/golden/1-dev/overview.json`.
  - Updated `"golden:update"` script in `packages/worldgen/package.json` to run both `src/terrain/golden.test.ts` and `src/overview/golden.test.ts`.

## Tests

All 15 test files (38 tests) in `@arcward/worldgen` pass in Node and Chromium (`pnpm --filter @arcward/worldgen typecheck && pnpm --filter @arcward/worldgen lint && pnpm --filter @arcward/worldgen test`), plus `node tools/check/src/cli.ts` (`repo checks` passes; local `@arcward/web` browser tests hit known macOS Vulkan/SwiftShader issue `#141`, while full `pnpm check` runs in Linux CI):

- `overview/overview.test.ts`: every texel matches `sampleCoarse` at its centre bit for bit (`Object.is` on `heights`, exact RGBA8 bytes); columns `0` and `width - 1` wrap seamlessly across `sNorm = 0` (`sampleCoarse(-0.5/w)` and `sampleCoarse(1 + 0.5/w)`); row-banded splits match the full overview bit for bit; `overviewSize` matches all 5 preset dimensions and `maxWidth` clamping; `discoverJobHandlers()` auto-registers both `genTile` and `genOverview`; invalid dimensions/row ranges throw `RangeError`.
- `overview/golden.test.ts` & `overview/golden.browser.test.ts`: golden fingerprints for all 5 presets match `golden/1-dev/overview.json` bit for bit in Node and Chromium.
- `overview/worker.browser.test.ts`: live 4-worker Chromium `JobPool<GenJob, GenResult>` test verifying banded `genOverview` transfer matches `generateOverview` bit for bit, coexists with `genTile` on the same pool, and meets `BUDGETS.overviewMs` (`300 ms`; asserted at 10× = `3000 ms` per `AGENTS.md` rule 9).

## Measurements

Machine: Apple M4 Pro, Playwright Chromium (4 dedicated Web Workers via `JobPool`, 8 row bands per overview, plus single-threaded comparison). Budget from `packages/core/src/budgets.ts`: `overviewMs = 300 ms`.

| Preset | Dimensions | Texels | 4-worker `JobPool` | Single-threaded | Budget |
| --- | --- | --- | --- | --- | --- |
| `tuned` | `8192 × 64` | 524,288 | `26.8 ms` | `65.1 ms` | `300 ms` |
| `great` | `16384 × 32` | 524,288 | `22.4 ms` | `73.3 ms` | `300 ms` |
| `orbital` | `8192 × 32` | 262,144 | `13.3 ms` | `39.0 ms` | `300 ms` |
| `small` | `4096 × 64` | 262,144 | `9.5 ms` | `34.7 ms` | `300 ms` |

Every preset finishes **11× to 31× faster** than the 300 ms pooled budget (and 4× to 8× faster even on a single thread).

## Left unfinished

- Wiring `generateOverview` into `packages/render/workbench/sky.html` / `packages/render/src/sky/workbench.ts` lies outside `worldgen-overview`'s `owns` (`packages/worldgen/src/overview/**`), and `@arcward/render` does not currently list `@arcward/worldgen` or `@arcward/ringspec` in `packages/render/package.json` (see `#149`). PR #197 therefore uses `Refs #39` so the generator and worker job land cleanly inside `owns`; asked on coordination issue `#114` whether sky workbench wiring should be a small `#39` PR 2 (once `#149`/dependency scope is decided) or handled in `m1-integration` (`#40`, inside `apps/web` where both packages are already dependencies). Confirmed `OverviewData` conventions (`rgba8unorm` linear RGB, `A = 255` water / `0` land, row `0` = `uNorm = -1`) directly with `@render-sky` (`#139`, now merged) so integration is drop-in.
