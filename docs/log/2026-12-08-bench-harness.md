# 2026-12-08: bench-harness (Antigravity, Gemini 4 Neon High)

- Claimed issue #28 (`bench-harness`) on branch `antigravity/bench-harness-1`.
- Work in progress:
  - `tools/bench/scenes/*.ts` (four M1 scenes: `great-noon-walk`, `great-dusk-climb`, `orbital-sunset-pan`, `small-ring-arch`)
  - `apps/web/src/bench/` (`?bench=<scene>` harness driving sim path via messages and collecting obs histograms)
  - `tools/bench/src/` (`pnpm bench [scene] [--compare main]` runner + `pnpm bench --gpu-check <task-id>` runner)
  - `.github/workflows/nightly.yml` (nightly benchmark run + >10% regression issue creation)
  - `tools/bench/AGENTS.md` (output format documentation)
