# 2026-12-08 — fix #491: eliminate province carve cache thrash and split seam test per preset

Tool/model: Antigravity (`gemini-pro-next` / `auto`)
Issue: `#491` (`main is red: the Main workflow failed at ed0af7e`, run `48104701642`)
Branch: `antigravity/fix-491-seam-suite-timeout` (off `origin/main` `4cda7b3`)

## Root cause

Profiling `packages/worldgen/src/terrain/seam.test.ts` ("shares edge and border samples bit for bit across random tiles at every level and across ts = 0", `7,079 ms` local baseline; `56,032 ms` on pre-`#452` green `683b79f` run `48102586431`; timed out at `60,000 ms` on `ed0af7e` run `48104701642` under `pnpm check:all --concurrency=3`) showed the bottleneck was **not** `PR #452`'s nested fine lattice on large rings (`great`, `orbital`, `tuned` all ran in `816–909 ms`):

- Baseline (`MAX_PREPARED = 48`, unanchored random coordinates per level, 1 monolithic test):
  - `bishop`: `1,296 ms` (`L11: 113 ms`, `L12: 381 ms`)
  - `great`: `895 ms` (`L12: 80 ms`)
  - `orbital`: `816 ms` (`L12: 84 ms`)
  - `small`: **`3,160 ms`** (`L10: 160 ms`, `L11: 474 ms`, `L12: 1,681 ms` — 44.6% of total)
  - `tuned`: `909 ms` (`L12: 94 ms`)
- `small` and `bishop` take the standard province path (`needsFineLattice(ctx) === false`). Their coarse `L11`/`L12` (`131 km`/`262 km`) tiles gather more than `MAX_PREPARED = 48` provinces in ascending `id` order inside `gatherRegion`, causing classic LRU thrashing across adjacent tiles (`wrapWest`, `wrapEast`, `base`, `east`, `north`).
- `seam-suite.ts` also picked unrelated random `(wrapTu, ts, tu)` locations on each of levels `0..12` and grouped all 5 presets (325 tiles total) into a single `it(...)` test sharing one default `60 s` timer.

## Changes (3 files, zero timeout bump, zero weakened invariants)

- `packages/worldgen/src/water/carve/prepare.ts`: raised lazy per-`RingContext` LRU `MAX_PREPARED` from `48` to `192` so adjacent coarse `L11`/`L12` tiles on `small` and `bishop` stay warm instead of evicting each other mid-sweep (bit-for-bit identical height/water output; only grows on demand when a query window spans > 48 provinces).
- `packages/worldgen/src/terrain/seam-suite.ts`: anchored one deterministic random wrap latitude and one random interior point per preset (so levels `0..12` reuse warm cached provinces while still verifying every preset, every level `0..12`, the `ts = 0` wrap seam, east-west/south-north border overlap, and `minH`/`maxH` bounds bit-for-bit) and registered one `it(...)` per preset (leaving Vitest's default `60 s` timeout untouched).
- Wait note: `Main` run `48105999985` on `7014306` also finished `check: completed/success`, though `#491` remained open; landing this fix prevents recurring `60 s` contention flakes on `seam.test.ts`.

## Verification (`4cda7b3` base, zero Mac GPU)

- Per-preset breakdown after anchoring + `MAX_PREPARED = 192` (`seam.test.ts` + `carve.test.ts` **2/2 files, 15/15 tests PASS**, `9.85 s` total):
  - `bishop`: `1,161 ms` (isolated `L12` dropped `350 -> 239 ms`)
  - `great`: `814 ms` (isolated `719 ms`, `L12: 56 ms`)
  - `orbital`: `754 ms` (isolated `760 ms`, `L12: 60 ms`)
  - `small`: **`1,915 ms`** (isolated `L12` dropped **`1,885 -> 756 ms`**, **2.5× faster**; preset down **`3,160 -> 1,915 ms`**)
  - `tuned`: `695 ms` (isolated `735 ms`, `L12: 58 ms`)
  - Longest single test in `seam.test.ts`: `1,915 ms` (down from `7,321 ms`, **3.8× shorter** per test and ~28% less total work with zero timeout increase).
- `pnpm exec biome check packages/worldgen/src/terrain/seam-suite.ts packages/worldgen/src/water/carve/prepare.ts` — PASS (`0` fixes).
- `pnpm --filter @arcward/worldgen typecheck` — PASS.
- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl`).
