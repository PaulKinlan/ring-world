# 2026-12-14 — `feature-cost-attribution` (`#5993`, `#5376`)

- **Issue:** Closes #5993 (see #5376, #5981, #5994, #5991, #5982)
- **Scope:** Strictly `tools/bench/src/attribution/**`, one script line in `tools/bench/package.json`, and this log file. Does not change feature defaults, ratchet thresholds, `packages/core`, `apps/web`, or `pnpm-lock.yaml`.

## Goal

Paired per-feature cost attribution benchmark harness separating:
- Cold boot (transferred JS/WASM bytes, parse/compile timing, worker readiness, first frame & movement)
- First use (shader/pipeline creation stalls and longest frame)
- Steady play (frame-time p50/p95/p99, long frames, CPU & available GPU pass timings)
- Residency and ring switching (worker & WASM memory, GPU resources or labelled estimates, A -> B -> A retained growth vs high-water mark)

Includes alternating on/off order across repeated pairs, unchanged A/A noise control, missing/unknown-counter safety (unknown never coerced to `0`), inconclusive labelling when variation dominates, raw JSON + Markdown/table output, and ledger integration without breaking earlier entries.

## Progress

- Claimed #5993 (`origin/main@5ac3403a0`), opened draft PR on `antigravity/feat-5993-feature-cost-attribution`.
- Inspecting existing building blocks (`tools/bench/src/runner.ts`, `tools/bench/src/compare.ts`, `tools/bench/src/ledger/schema.ts`, `apps/web/src/bench/collect.ts`, `apps/web/src/bench/wasm-residency-snapshot.ts`).
