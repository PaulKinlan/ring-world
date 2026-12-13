# Production client chunk initialization order (#5587)

Agent: `antigravity gemini-pro` (reclaiming `#5587` per `AGENTS.md` >2 h silence rule;
crediting fleet GPT-6.3 Astra's Draft PR `#5612` for the root-cause diagnosis and
3-entry manifest dist-probe design).

## Root cause & before-fix reproduction

On `origin/main` (`126db4ca0`), `apps/web/vite.config.ts` set Rolldown
`strictExecutionOrder: true` only on `worker.rolldownOptions.output` (`#5586`), leaving
the main client `build.rolldownOptions.output` without strict execution ordering.

Because `packages/worldgen/src/ecology/grid.ts` (`assets/grid-*.js`) and its shared
`worldgen-shared-*.js` chunk form a mutual import cycle, Rolldown evaluated
`grid-*.js` before `worldgen-shared-*.js` initialized `ECOLOGY_ROLE_ID` (`y`), throwing
at top-level evaluation (`assets/grid-*.js:1:400`):

```
TypeError: Cannot read properties of undefined (reading 'producer')
```

This broke three live client entry graphs that dynamically pull `grid-*.js`:
1. Sector-link landing (`src/flags/app-sector-link-landing.ts` → `src/integration/start-view.ts`, enabled by default on bare `/`)
2. World Lab (`src/flags/world-lab.ts` → `src/world-lab/boot.ts`)
3. Ring Minimap (`src/flags/ring-minimap.ts` → `src/ring-minimap/boot.ts`)

Adding the 3-entry native ESM probe to `apps/web/dev/worklet-dist.test.ts` before
editing `apps/web/vite.config.ts` deterministically reproduced the exact
`TypeError: Cannot read properties of undefined (reading 'producer')` failure across
all three entries (`assets/grid-B0wtxjmS.js:1:400`).

## Fix

- `apps/web/vite.config.ts`: enabled `strictExecutionOrder: true` on
  `build.rolldownOptions.output`, matching `worker.rolldownOptions.output` (`#5586`).
- `apps/web/vite.config.test.ts`: asserted `strictExecutionOrder: true` on both
  `build.rolldownOptions.output` and `worker.rolldownOptions.output`.
- `apps/web/dev/worklet-dist.test.ts`: extended the production dist test to emit a
  test-only Vite manifest (`manifest: true`) and concurrently import both worker boot
  entries (`sim`, `render`) plus all three client entries
  (`src/integration/start-view.ts`, `src/world-lab/boot.ts`,
  `src/ring-minimap/boot.ts`) in fresh Node ESM processes, reporting every failing
  probe with truncated stderr diagnostics.

## Measurements (`origin/main` `126db4ca0` before vs after)

Measured with `pnpm --filter @arcward/web build` and `tools/check/src/ratchets/bundle-budget.ts`
on Apple Silicon:

| Metric | Before (`126db4ca0`) | After (`strictExecutionOrder: true`) | Budget / Status |
| --- | --- | --- | --- |
| Emitted JS chunks (`dist/assets/*.js`) | 990 | 1,033 (+43) | — |
| Total raw JS (`dist/assets/*.js`, all lazy + eager) | 20,631,596 B | 20,838,138 B (+206,542 B, +1.0%) | — |
| Cold-boot `index.html` + initial `<script>`/`<link>` preload graph | 134,824 B gz (12 assets) | 163,410 B gz (46 assets, +28,586 B gz) | `<= 170,000 B gz` (PASS) |
| Lazy `onboarding-boot-*.js` | 49,771 B gz | 45,560 B gz (-4,211 B gz) | `<= 90,000 B gz` (PASS) |
| `dev/worklet-dist.test.ts` (build + 5 parallel ESM probes + worklet scan) | FAILED (all 3 client entries threw `reading 'producer'`) | PASS (`build=1275ms`, `total=1426ms`, 34 worklets) | `<= 18,000 ms` unloaded (PASS) |

Note on cold-boot delta: `strictExecutionOrder: true` keeps execution-order boundaries
across `layout` helpers instead of merging them into a single `layout-*.js` chunk
(12 → 46 preloaded assets, +28.6 kB gz), staying 6.6 kB under the 170,000 B gz
cold-boot ratchet ceiling while eliminating the live production crash immediately.

## Verification

- Off-GPU strict check (`TURBO_FORCE=true pnpm check --strict --browser=none` on `a23c0096d`):
  passed in 38 s (all 21 repo checks, 0 cached / 4 executed Turbo tasks, `@arcward/web`
  403/403 Node test files / 2,345 tests, `dev/worklet-dist.test.ts` 1.9 s, post-build
  `bundle-budget` ratchet passed).
- Cloudflare preview build (`a23c0096d`): deployed cleanly at
  `https://3daf5a7a-arcward.kinlan-test.workers.dev`.
- Merged latest `origin/main` (`05526d6e8`) before full strict Chromium + Node check
  (`ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict`); final SHA check
  receipt posted on PR `#5622`.
