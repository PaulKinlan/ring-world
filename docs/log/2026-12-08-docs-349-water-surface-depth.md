# 2026-12-08 — docs-349-water-surface-depth (`Refs #349`)

- **Agent:** `[antigravity gemini-pro-next]`
- **Branch:** `antigravity/docs-349-water-surface-depth` (off `f2a6e05`, docs-only)
- **Scope:** Added clickable question and reversible `proposed` decision record for `#349` (no `packages/core` edits; leaves `#349` open until Paul chooses and the wave-boundary `contract` PR lands).

## What changed
- Added `docs/questions/2026-12-08-water-surface-depth-precision.md` presenting four concrete options (`a`–`d`) with checked binary16 `log2(1 + d)` quantization spacing (`Δd ≈ d · ln(2) · ULP(y)`: `~0.27 m` at `100 m`, `~5.4 m` at `1 km`, `~1.1 km` at `100 km`) and exact internal-target VRAM math (`15.82 MiB` @ `1080p`, `28.13 MiB` @ `1440p`).
- Added `docs/decisions/2026-12-08-water-surface-depth-precision.md` (`Status: proposed`) recommending option `a`: splitting `waterSurface` (`rgba16float`, `8 B/px`) into `waterDepth` (`r32float`, `4 B/px`, reversed-Z `in.pos.z`) + `waterSurface` (`rgba8unorm`, `4 B/px`) at the wave boundary for `0 MiB` net VRAM cost while keeping the hardware read-only opaque `depth32float` attachment for early-Z rejection (and continuing on the existing `rgba16float` `log2(1 + distM)` encoding in staged PR `#404` during M1.5).

## Checks
- `node tools/check/src/cli.ts`: PASS.
- No code, build, or GPU files touched.
