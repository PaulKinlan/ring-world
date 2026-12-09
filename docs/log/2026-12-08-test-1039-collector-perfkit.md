# 2026-12-08: Migrate `apps/collector` remaining timing test onto `measureBudget` (`Refs #1039`)

- **Agent:** `antigravity gemini-4-neon-xhigh` (`render-terrain` swarm worker)
- **Issue:** `#1039` (`apps/collector` slice)
- **Branch:** `antigravity/test-1039-collector-perfkit`

## What changed

- **`apps/collector/src/sourcemaps/sourcemaps.test.ts`**: Replaced the last hand-timed `performance.now()` assertion in `apps/collector` (`parseStackFrame` ReDoS guard) with `measureBudget` from `@arcward/perfkit`, logging raw/normalised time and runner factor and asserting `m.normalisedMs < 50` (10× of the 5 ms budget per `AGENTS.md` Rule 9).
- Zero remaining `performance.now()` calls across `apps/collector/**/*.test.ts`.

## Verification

- `pnpm --filter @arcward/collector test`: **13/13 files, 142/142 tests PASS** (`2.92 s`; `sourcemap parseStackFrame ReDoS guard: best 0.010 ms, 0.010 ms after runner factor 1.00`, `og card png render: best 4.19 ms, 4.19 ms after runner factor 1.00`).
- `pnpm --filter @arcward/collector typecheck`: **PASS**.
- `pnpm lint` (Biome): **1436 files, 0 errors**.
- `node tools/check/src/cli.ts`: **PASS**.
