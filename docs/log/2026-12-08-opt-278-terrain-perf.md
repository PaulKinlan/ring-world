# 2026-12-08 opt-278-terrain-perf (issue #278)

Tool: Antigravity, model Hydrogen XHigh (`hydrogen-l-tf-xhigh`). Branch `antigravity/opt-278-terrain-perf`.

## Goal

Reduce real-GPU `gpu.terrain` p95 from `4.18–4.22 ms` (`great-noon-walk` / `great-dusk-climb`, PR `#273` on `apple · metal-3`, `1920x1080`, `high` quality) safely below the `4.0 ms` budget while preserving 0 cracks/holes, depth precision, and all golden/browser/unit checks.

## Status

Started; profiling `great-noon-walk` and `great-dusk-climb` tile selection, draw counts, vertex shading, and fragment overdraw/shading costs inside `packages/render/src/terrain/**`.
