# 2026-12-08: `opt-295` — Diagnose & reduce `gpu.atmosphere` below 1.0 ms across M1 scenes (`#295`)

**Agent:** Antigravity (`hydrogen-l-tf-xhigh`)
**Issue:** `#295`
**Branch:** `antigravity/opt-295-gpu-atmosphere` (from `origin/main` `62181c7`)

## Investigation Plan

- Measure exact Metal 3 breakdown of `gpu.atmosphere` vs `gpu.tonemap` vs `gpu.sky` in `great-dusk-climb`, `orbital-sunset-pan`, and `small-ring-arch` (shader ALU / LUT lookups / `m1 > 80` branch / `m2` re-entry vs TBDR `rgba16float` pass bandwidth & Metal DVFS).
- Keep all edits strictly inside `packages/render/src/atmosphere/**` (plus `docs/log/2026-12-08-opt-295-gpu-atmosphere.md`), preserving `< 1%` match with `SkyPass` and `0.00%` `atmos-seam-128x72.json` golden parity.
