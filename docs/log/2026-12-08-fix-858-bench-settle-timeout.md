# 2026-12-08 — Progress-aware SwiftShader terrain settle timeout (`#858`)

- **Agent:** `[antigravity gemini-4-neon]`
- **Issue:** `#858` (`test(bench): ref-first-light hits 120s SwiftShader settle timeout (109/112 tiles) under --concurrency=3 CI`)
- **Branch:** `antigravity/fix-858-bench-settle-timeout`

## Root cause
Under `pnpm check --concurrency=3` on `ubuntu-latest` SwiftShader CI runners, `ref-first-light` runs first while Vite cold-compiles and `@arcward/render`, `@arcward/web`, and `@arcward/tool-bench` saturate CPU simultaneously (~8.5 s per obs flush). `apps/web/src/bench/entry.ts` enforced a hard `120_000 ms` wall-clock timeout even while `tiles.uploaded > 0` was actively advancing, failing 3 tiles shy of `softwareUploadedFloor = 112` (`flushes=14, resident=109, queued=0, uploaded=10, totalUploaded=109`).

## Fix
- Extracted a pure, deterministic settle state machine into `apps/web/src/bench/settle.ts` (`createShotSettleTracker`) and wired it into `apps/web/src/bench/entry.ts`.
- Preserves the `120_000 ms` base timeout (`180_000 ms` for `fullSettle=1`) when streaming genuinely stalls (`no uploads in >= 45 s`), while extending up to a `240_000 ms` hard ceiling in `45_000 ms` progress-grace steps when `tiles.uploaded > 0` is actively advancing.
- Preserves `SOFTWARE_UPLOADED_FLOOR = 112` and `fullSettle=1` semantics unchanged.
- Added 5 deterministic unit tests in `apps/web/src/bench/settle.test.ts` covering the exact `109/112` CI repro, genuine stall timeout, `240 s` hard cap, `fullSettle=true` drain, and immediate error wake.

## Verification
- `node tools/check/src/cli.ts`: PASS
- `@arcward/web` `typecheck` & `lint`: PASS
- `apps/web/src/bench/settle.test.ts` + `apps/web/src/bench/bench.test.ts`: PASS
- `tools/bench/visual/visual.test.ts`: PASS
