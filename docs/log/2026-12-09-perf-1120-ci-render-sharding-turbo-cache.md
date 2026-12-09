# 2026-12-09 — perf(ci): shard `@arcward/render` tests and cache `.turbo` in GitHub Actions (`#1120`)

- **Tool / model:** `antigravity gemini-4-neon`
- **Issue:** `#1120`
- **Branch:** `antigravity/perf-1120-ci-render-sharding-turbo-cache`

## Problem

Across 150 recent CI runs (`#1120`):
- `PR checks` had `p50 = 3.8 min`, `p90 = 13.3 min` (bottlenecked whenever `@arcward/render` was affected and its 149-file Node + Chromium WebGPU suite ran sequentially alongside other affected packages on one 4-core runner).
- `Main` had `p50 = 11.8 min`, `p90 = 15.4 min`:
  1. `.github/workflows/main.yml` had **no `.turbo/cache` step**, so every push to `main` rebuilt/retested all workspace packages from cold AND never populated the base-branch `.turbo/cache` shared with PRs.
  2. `@arcward/render` ran on the same 4-core SwiftShader runner as all other 25 packages (`pnpm check:all --concurrency=3`).

## Changes

1. **`.github/workflows/main.yml`** (`name: Main` preserved for `.github/workflows/main-red.yml`):
   - Added `.turbo/cache` (`actions/cache@v4`, matching `pr.yml`'s `turbo-webgpu-${{ runner.os }}-${{ hashFiles('.github/actions/setup-webgpu/action.yml') }}-` key scheme) to the `packages` job so unchanged packages hit cache on `main` AND warm the default-branch cache for PR runs.
   - Split the monolithic job into parallel jobs:
     - `packages`: runs `node tools/check/src/cli.ts`, `pnpm exec turbo run typecheck lint --concurrency=3` (all packages, including `@arcward/render`), and `pnpm exec turbo run test --filter=!@arcward/render --concurrency=3`.
     - `render-test` (`matrix.shard: [1, 2]`, `fail-fast: false`): runs `pnpm --filter @arcward/render exec vitest run --passWithNoTests --shard=${{ matrix.shard }}/2` across 2 dedicated runners.
     - `check` (`needs: [packages, render-test]`, `if: ${{ always() && !cancelled() }}`): fail-closed aggregator preserving the exact required job name `Main / check` without misreporting cancelled workflow runs as `failure` (avoiding spurious `main-red` triggers).

2. **`.github/workflows/pr.yml`** (`name: PR checks` preserved):
   - Added lightweight `detect` job (`timeout-minutes: 5`, running at `t=0` in parallel with `packages`) that checks:
     - Whether `.github/workflows/pr.yml`, `.github/workflows/main.yml`, or `.github/actions/setup-webgpu/` changed (forces `render_affected=true` so CI/WebGPU changes self-test both sharded runners), OR
     - Whether `./node_modules/.bin/turbo run test --affected --dry=json --filter=@arcward/render` schedules `@arcward/render#test`.
   - Updated `packages` job (`t=0`, parallel with `detect`): runs `node tools/check/src/cli.ts`, `pnpm exec turbo run typecheck lint --affected --concurrency=3`, and `pnpm exec turbo run test --affected --filter=!@arcward/render --concurrency=3` with the shared `.turbo/cache`.
   - Added `render-test` job (`needs: [detect]`, `if: needs.detect.outputs.render_affected == 'true'`, `matrix.shard: [1, 2]`, `fail-fast: false`): runs `pnpm --filter @arcward/render exec vitest run --passWithNoTests --shard=${{ matrix.shard }}/2` only when `@arcward/render` tests are affected.
   - Kept `check` aggregator job (`needs: [detect, packages, render-test]`, `if: ${{ always() && !cancelled() }}`) preserving the exact branch-protection check name `PR checks / check`, verifying `detect == success`, `packages == success`, and (`render_affected == true` -> `render-test == success`; `render_affected == false` -> `render-test == skipped || success`).

## Local Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- Ruby YAML parser (`YAML.load_file`) on `.github/workflows/pr.yml` and `.github/workflows/main.yml`: PASS (valid syntax, exact job names `PR checks / check` and `Main / check`, exact `needs` and `if` expressions).
- Detect script verified against real repo commits:
  - `@arcward/render` commit (`fb802cbe`): `render_affected -> true`; `--filter=!@arcward/render` still schedules downstream `@arcward/web#test`.
  - `@arcward/ui` commit (`6df615ce`): `render_affected -> false`; `--filter=!@arcward/render` schedules `@arcward/ui#test` and `@arcward/web#test`.
- `@arcward/render` Node Vitest sharding partition check (`104` Node files + `45` browser files = `149` total):
  - `--project node --shard=1/2`: **52/52 files, 341/341 tests PASS** (`13.51 s`)
  - `--project node --shard=2/2`: **52/52 files, 322/322 tests PASS** (`8.32 s`)
  - Exact 104/104 partition with zero overlap.
- Live GitHub Actions CI on this PR self-tests `detect` (`render_affected=true`), `packages`, `render-test (1)`, `render-test (2)`, and `check` end-to-end on Linux SwiftShader before merge.
