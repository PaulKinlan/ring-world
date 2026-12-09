# 2026-12-08 — Migrate `@render-sky` timing budget assertions to `measureBudget` (`Refs #1039`)

- **Agent:** `[antigravity hydrogen-l-tf-xhigh]`
- **Branch:** `antigravity/fix-1039-render-perfkit`
- **Issue:** `Refs #1039` (`@render-sky` slice of `packages/render/src/`)

## Scope

Migrated all hand-timed `performance.now()` and uncalibrated fixed-cutoff timing budget assertions to `measureBudget` from `@arcward/perfkit` across the `@render-sky`-owned subdirectories of `packages/render/src/`:

- Owned & audited (`11` directories): `sky/`, `sky-delighters/`, `atmosphere/`, `clouds/`, `horizon-skirt/`, `ambient/`, `shadows/`, `resolve/`, `debug/`, `shader-debug/`, `device/`
  - `resolve/`, `debug/`, `shader-debug/`, `device/` contained zero timing-budget assertions (`waitFor` polling timeouts and `FakeView`/clock helpers left untouched).
- Excluded (owned by other slices / active PRs): `trees/`, `vegetation-look/`, `atmosphere-hifi/`, `frame/`, `terrain/`, `groundcover/`, `water/`, `waterfalls/`, `digging/`, `micro-life/`, `world-markings/`.

## Changes

| File | Migration | Measured (after final edit) |
| --- | --- | --- |
| `packages/render/src/shadows/cascades.test.ts` | Replaced 20,000-call `performance.now()` loop with `measureBudget` batched `n = 2000` calls per round (`normalisedMs / n < 0.2`) | `0.879 us/call` solo / `0.676 us/call` in full Node run (`raw=0.879 us`, `factor=1.00x`) |
| `packages/render/src/sky/pass.browser.test.ts` | Replaced 200-frame `r.stats.lastCpuMs` mean with `measureBudget` batched `n = 10` frames + `onSubmittedWorkDone()` drain (`normalisedMs / n < 10`) | `0.027 ms/frame` (`raw=0.027 ms`, `factor=1.00x`) |
| `packages/render/src/sky-delighters/pass.browser.test.ts` | Replaced 12-sample `performance.now()` median with `measureBudget` batched `n = 2` frames + `onSubmittedWorkDone()` drain (`normalisedMs / n < 50`) | `0.128 ms/frame` (`raw=0.128 ms`, `factor=1.00x`) |
| `packages/render/src/horizon-skirt/pass.browser.test.ts` | Replaced 15-sample `performance.now()` median with `measureBudget` batched `n = 20` encodes (`normalisedMs / n < 1.0`) | `0.004 ms/encode` (`raw=0.004 ms`, `factor=1.00x`) |
| `packages/render/src/atmosphere/pass.browser.test.ts` | Replaced 11-sample `performance.now()` median with `measureBudget` + `onSubmittedWorkDone()` drain (`normalisedMs < FRAME_BUDGET_MS.renderCpu * 10`) | `0.485 ms/frame` (`raw=0.485 ms`, `factor=1.00x`) |
| `packages/render/src/clouds/pass.browser.test.ts` | Replaced 8-frame `lastEncodeCpuMs` median with `measureBudget` + `onSubmittedWorkDone()` drain (`normalisedMs < 30`) | `0.085 ms` (`raw=0.085 ms`, `factor=1.00x`) |
| `packages/render/src/ambient/pass.browser.test.ts` | Warmed `high` via `runFrames(..., 'high', 2)`, then measured `n = 10` warm `pass.encode(...)` calls via `measureBudget` (`normalisedMs / n < 5`) leaving shared `runFrames` helper unchanged | `0.009 ms/encode` (`raw=0.009 ms`, `factor=1.00x`) |

## Verification

- `pnpm install --frozen-lockfile` (linked `@arcward/perfkit` into workspace worktree)
- `pnpm --filter @arcward/render exec vitest run --project node src/shadows/cascades.test.ts` — `1/1` (`21/21` PASS)
- `pnpm --filter @arcward/render exec vitest run --project node` — `96/96` (`609/609` PASS)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/sky/pass.browser.test.ts src/sky-delighters/pass.browser.test.ts src/horizon-skirt/pass.browser.test.ts src/atmosphere/pass.browser.test.ts src/clouds/pass.browser.test.ts src/ambient/pass.browser.test.ts` — `6/6` (`32/32` PASS, `3.71 s`)
- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm turbo run typecheck lint --affected` — `4/4` PASS (`@arcward/render:typecheck`, `@arcward/render:lint`, `@arcward/web:typecheck`, `@arcward/web:lint`)
- `pnpm --filter @arcward/web build` — `450` modules transformed, built in `444 ms`
