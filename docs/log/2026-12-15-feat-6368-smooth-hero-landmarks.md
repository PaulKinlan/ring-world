# 2026-12-15 — Smooth Hero Landmarks curved collars/domes/towers and double Transit Portal Arch tessellation (`Closes #6368`)

- **Branch:** `antigravity/feat-6368-smooth-hero-landmarks` (base: `origin/main` `ea305eb8d`)
- **Author:** `[antigravity render-post]`
- **Files owned:** `packages/render/src/hero-landmarks/**`, `docs/log/2026-12-15-feat-6368-smooth-hero-landmarks.md`

## Plan

- Increase curved monument profile tessellation in `packages/render/src/hero-landmarks/meshes.ts` (curved collars/domes/towers `sides: 16 -> 36`, Bezier `steps: 4..7`, `Transit Portal Arch` `segs: 24 -> 48`) while staying within `u16` / buffer index bounds and `< 0.01 ms` Metal 3 cost.
- Add geometry/index-bound/tessellation unit tests in `packages/render/src/hero-landmarks/pass.test.ts`.
