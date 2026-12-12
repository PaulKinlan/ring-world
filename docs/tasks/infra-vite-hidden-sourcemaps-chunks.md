---
id: infra-vite-hidden-sourcemaps-chunks
title: "Vite sourcemap:'hidden' and Rolldown advancedChunks worker deduplication"
milestone: M4
wave: 33
package: apps/web
owns:
  - apps/web/vite.config.ts
  - apps/web/vite.config.test.ts
depends_on: []
critical_path: false
size: S
design: [05-architecture.md, 08-performance-and-observability.md, 14-threads-and-workers.md]
---

## Goal

Eliminate ~990 redundant post-build JS file rewrites and shrink cold-boot/worker bundle fragmentation (umbrella `#5419`, Wave A). Switch `apps/web/vite.config.ts` from `build.sourcemap: true` to `build.sourcemap: 'hidden'` (including the standalone Service Worker sub-build) so Vite emits `.map` files without writing trailing `//# sourceMappingURL=` comments into JS bundles, and configure Rolldown `output.advancedChunks` (or `codeSplitting` matching the pinned Vite/Rolldown version) to deduplicate the 3 duplicated `layers-*.js` worker chunks and consolidate tiny `< 4 kB` sibling chunks.

## Consumes

- `apps/web/vite.config.ts` (`defineConfig`, `serviceWorker` plugin, `build.rolldownOptions`)
- `apps/collector/scripts/build-for-deploy.mjs` (`relocateSourceMaps` — still moves `.map` files to `dist/__sourcemaps__/` and becomes a no-op on JS comment stripping when no `//# sourceMappingURL=` comment is present)
- Pinned Vite / Rolldown version in `apps/web/package.json`

## Produces

- `apps/web/vite.config.ts`:
  - `build.sourcemap: 'hidden'` on both the main/phone build and the `serviceWorker` `viteBuild` call
  - Exported pure helper `createRolldownChunkConfig()` (or `WEB_ADVANCED_CHUNKS`) configured in `build.rolldownOptions.output` (and `worker.rolldownOptions.output` where applicable) deduplicating shared worker `layers-*` chunks and merging tiny `< 4 kB` utility fragments (`minSize: 4096`) while preserving lazy dynamic-import boundaries (`flags/*`, `bench/phone`, optional UI drawers)
- `apps/web/vite.config.test.ts`:
  - Unit tests verifying `sourcemap === 'hidden'` on resolved build config and `serviceWorker` build config, chunk-grouping rules (`layers` shared worker chunk, `minSize >= 4096`), and that no lazy feature chunk is accidentally hoisted into the cold-boot entry chunk

## Steps

1. Inspect the current `apps/web/dist/assets/` output from `pnpm --filter @arcward/web build` and record baseline metrics: total chunk count, count of duplicated `layers-*.js` chunks, count of `< 4 kB` JS chunks, main entry + `onboarding-boot` gzip sizes, and build duration.
2. Write unit tests first in `apps/web/vite.config.test.ts` validating:
   - `build.sourcemap` is `'hidden'` (never `true` or `'inline'`).
   - Chunk-splitting helper assigns shared layer/core modules cleanly without pulling lazy UI or world-feature modules into the initial boot graph.
   - `cloudflareDevOptions(true)` behavior remains unchanged (`persistState: false`, `inspectorPort: false`).
3. Update `apps/web/vite.config.ts`:
   - Set `build.sourcemap: 'hidden'` in the main config and inside `serviceWorker()`'s `closeBundle` `viteBuild`.
   - Add Rolldown `advancedChunks` grouping in `rolldownOptions.output` (and worker output if needed by Vite 8 / Rolldown) to deduplicate `layers-*.js` across workers and enforce `minSize: 4096` for tiny shared chunks without breaking circular-chunk safety or dynamic `import()` code-splitting.
4. Run `pnpm --filter @arcward/web build`, verify:
   - `.map` files are still emitted for every JS bundle (so collector symbolication continues working).
   - Zero emitted `.js` files contain `//# sourceMappingURL=`.
   - Duplicated `layers-*.js` worker chunks are consolidated and cold-boot gzip bytes do not regress (strictly `<=` baseline).
5. Run `pnpm --filter @arcward/web test:node` and `pnpm check --strict`; record before/after chunk count, gzip sizes, and build timings in `docs/log/YYYY-MM-DD-infra-vite-hidden-sourcemaps-chunks.md`.

## Definition of done

- `apps/web/vite.config.ts` uses `sourcemap: 'hidden'` for both main and Service Worker builds.
- Emitted `apps/web/dist/assets/*.js` and `dist/sw.js` contain `0` `//# sourceMappingURL=` comments while matching `.map` files remain present for `relocateSourceMaps()`.
- Duplicated `layers-*.js` worker chunks are deduplicated and tiny `< 4 kB` chunks are reduced with zero cold-boot gzip regression.
- `apps/web/vite.config.test.ts`, `pnpm --filter @arcward/web build`, and `pnpm check --strict` pass.
- Before/after metrics logged in `docs/log/`.

## Out of scope

- Changing `apps/collector/scripts/build-for-deploy.mjs` (`infra-hosting-static-headers`).
- Moving `.map` files to R2 (`infra-r2-media-and-sourcemaps-offload`).
- Enforcing cold-boot bundle budgets in `tools/check` (`infra-check-anti-bloat-ratchets`).
