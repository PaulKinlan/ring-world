# 2026-12-08 — Fix float64 overflow in transport stress writer (#563)

- **Agent:** Antigravity `gemini-pro-next` (`player-controller`)
- **Branch:** `antigravity/fix-563-writer-worker-imul` (off `origin/main` `d237585`)
- **Issue:** `Closes #563`

## Root cause

`packages/transport/src/test-workers/writer.worker.ts:10` computed:

```ts
const x = (k * 2654435761 + i) >>> 0;
```

Once `k >= 3,393,263` (`Number.MAX_SAFE_INTEGER / 2654435761 ≈ 3,393,262.9`), the IEEE 754
float64 product loses low-order integer bits so consecutive increments `+ i` round unevenly,
violating `snapshot.browser.test.ts:32`'s `x === (x0 + i) >>> 0` check and reporting false
`torn` reads on consistent snapshots.

## Changes (3 code/test files + log)

- [packages/transport/src/test-workers/stress.ts](../../packages/transport/src/test-workers/stress.ts):
  extracted `writeStress(v, k)` and `STRESS_HASH_MULT = 2654435761`, computing
  `const base = Math.imul(k, STRESS_HASH_MULT) >>> 0` once per write and writing
  `x = (base + i) >>> 0` with the wrapping uint32 checksum inside `beginWrite` / `endWrite`.
- [packages/transport/src/test-workers/writer.worker.ts](../../packages/transport/src/test-workers/writer.worker.ts):
  imported `writeStress` from `./stress.ts` (keeping `k++` intact in the worker loop so
  `k <= maxWrites` termination and `{ writes: k - 1 }` reporting are unaffected — `Math.imul`
  coerces `k` via `ToInt32` safely for every safe integer).
- [packages/transport/src/test-workers/stress.test.ts](../../packages/transport/src/test-workers/stress.test.ts):
  unit regression verifying `Math.imul(STRESS_HASH_MULT, STRESS_HASH_INV) >>> 0 === 1`,
  `x === (x0 + i) >>> 0`, wrapping uint32 checksum, and seqlock increment across `k = 1, 2`,
  `3_393_262`, `3_393_263`, `10_000_000`, `20_000_000`, `uint32` wraparound (`base = 0xfffffffa`),
  `0x7fffffff`, `0x80000000`, `0xffffffff`, plus distinct adjacent bases over `3_393_260..3_393_360`.

## Verification

- `pnpm exec biome check packages/transport/src/test-workers/stress.ts packages/transport/src/test-workers/stress.test.ts packages/transport/src/test-workers/writer.worker.ts` — PASS (`3` files, `0` errors, `0` warnings).
- `pnpm --filter @arcward/transport typecheck` — PASS.
- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/transport exec vitest run src/test-workers/stress.test.ts src/heap.test.ts src/index.test.ts` — PASS (`3/3` files, `3/3` tests in `325 ms`).
- Note: skipped local Chromium browser re-run while critical-path `PR #346` held the Mac GPU lock; CI runs the full `@arcward/transport` isolated + copy Chromium worker suite (and `snapshot.browser.test.ts` can be re-checked locally if desired once free).
- Zero edits to `packages/core`, `packages/transport/src/index.ts`, or `pnpm-lock.yaml`.
