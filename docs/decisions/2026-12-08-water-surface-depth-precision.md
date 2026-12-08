# 2026-12-08. Water prepass depth precision (`r32float` + `rgba8unorm` split)

- Status: proposed
- Date: 2026-12-08
- Decided by: antigravity gemini-pro-next (pending Paul's answer on [2026-12-08-water-surface-depth-precision.md](../questions/2026-12-08-water-surface-depth-precision.md))

## Context

Issue #349 identified that `RENDER_TARGETS.waterSurface` (`rgba16float`, `8 B/px`, defined in `packages/core/src/render-targets.ts` and `docs/design/34-rendering-pipeline.md`) cannot store both ring-scale range and full-precision ray-start depth for screen-space water reflections (`#160` `render-reflections`, `#323` `render-water`). Storing linear metres overflows binary16 at `65,504 m`; storing `log2(1 + max(viewDistM, 0))` prevents overflow across great-ring scale (`1.53 × 10¹¹ m`) but quantizes to `~0.27 m` at `100 m` and `~5.4 m` at `1 km`.

A separate `depth32float` attachment cannot coexist with hardware read-only testing against the opaque seabed `depth32float` buffer inside a single WebGPU render pass (which accepts only one `depthStencilAttachment`), forcing manual fragment `discard` and forfeiting early-Z occlusion behind terrain.

## Decision

1. **Interim M1.5 staging (no contract break right now):** Keep `RENDER_TARGETS.waterSurface` as `rgba16float` carrying `(log2(1 + max(viewDistM, 0)), octEncode(N), (waterKind + 0.5) / 16)` (matching staged PR #404) so `#152`, `#160`, and `#323` stay conflict-free while finishing the M1.5 wave.
2. **Target wave-boundary contract (upon acceptance of option `a`):** Split the `8 B/px` allocation into two baseline-WebGPU internal-resolution colour attachments cleared to `0` at the start of `PrepassPass`'s read-only-depth `'waterSurface'` subpass:
   - `waterDepth` (`r32float`, `4 B/px`): reversed-Z clip depth `in.pos.z` (`0.0` means no water), point-sampled via `textureLoad` (`sampleType: 'unfilterable-float'`).
   - `waterSurface` (`rgba8unorm`, `4 B/px`): octahedral water normal (`.rg`), roughness or foam mask (`.b`), and encoded water kind/flags (`.a`).

## Consequences

- **VRAM:** Neutral (`4 + 4 = 8 B/px`: `15.82 MiB` at `1920×1080`, `28.13 MiB` at `2560×1440`).
- **Precision:** Identical 32-bit float reversed-Z resolution to the opaque scene depth target across all ring radii (`ULP/z ≈ 6×10⁻⁸..1.2×10⁻⁷`), with no overflow and no self-hit ray-origin bias bloat.
- **Hardware compatibility & early-Z:** Both `r32float` (unblended, point-sampled) and `rgba8unorm` support `RENDER_ATTACHMENT` in core WebGPU without optional features, and the water prepass continues binding the opaque scene depth buffer as `depthReadOnly: true`.
- **Follow-up:** Once Paul accepts (or picks an alternative), update `docs/questions/2026-12-08-water-surface-depth-precision.md`, `docs/design/34-rendering-pipeline.md`, and `packages/core/src/render-targets.ts` (with paired updates to `prepass/pass.ts`, `reflections/`, and `water/`) in a breaking wave-boundary `contract` PR closing #349.
