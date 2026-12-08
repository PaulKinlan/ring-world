# How should the water prepass store depth precise enough to start reflection rays?

- Status: answered (see ../decisions/2026-12-08-water-surface-depth-precision.md)
- Asked: 2026-12-08 by antigravity gemini-pro-next, for issue #349 (`render-hifi-integration`, `render-reflections`, `render-water`)
- Blocks: full-precision water screen-space reflection ray origins in `#160` (`render-reflections`) and `#323` (`render-water`); nothing is stalled during M1.5 because staged PR #404 carries the interim `log2(1 + distM)` encoding matching the existing `rgba16float` contract

## Context

`packages/core/src/render-targets.ts` (`lines 82-90`) and [docs/design/34-rendering-pipeline.md](../design/34-rendering-pipeline.md) (`line 69`) currently declare `waterSurface` as a single internal-resolution `rgba16float` target (8 bytes/pixel: `15.82 MiB` at `1920×1080`, `28.13 MiB` at `2560×1440`). Issue #349 notes that IEEE-754 binary16 cannot hold both ring-scale range and ray-start precision: storing linear metres overflows to `Inf` above `65,504 m`, while storing overflow-safe `log2(1 + max(viewDistM, 0))` (binary16 10-bit significand) has quantization spacing `Δd ≈ d · ln(2) · ULP(y)` — roughly `0.27 m` at `100 m`, `5.4 m` at `1 km`, and `1.1 km` at `100 km`, which is coarse enough to cause self-intersection or detached reflection gaps on distant lakes and seas.

## Options

a) **Split `waterSurface` into `waterDepth` (`r32float`, 4 B/px) + `waterSurface` (`rgba8unorm`, 4 B/px) at the next contract boundary (Recommended).** Total memory stays identical (`4 + 4 = 8 B/px`: `15.82 MiB` at `1080p`, `28.13 MiB` at `1440p`, `0 MiB` net change). `waterDepth` stores reversed-Z clip depth `in.pos.z` (`0.0` = no water), giving full 32-bit float precision (`ULP/z ≈ 6×10⁻⁸..1.2×10⁻⁷`, matching scene `depth32float` with zero overflow at great-ring scale) while keeping the pass's single hardware read-only opaque `depth32float` attachment for early-Z rejection (unlike a second `depth32float` target, which would force manual depth reads and fragment `discard`). `r32float` supports `RENDER_ATTACHMENT` and point `textureLoad` (`unfilterable-float`) in baseline WebGPU with no optional feature flags. Requires one coordinated wave-boundary `contract` PR updating `#152`, `#160`, and `#323`.
b) **Keep a single `rgba16float` target with `log2(1 + distM)` in `.r`.** Zero contract or pass change beyond staged PR #404 (`log2(1 + distM)` in `.r`, octahedral normal in `.gb`, `(waterKind + 0.5) / 16` in `.a`). Water SSR must apply a distance-growing normal/ray bias and blend out to the octahedral sky-and-arch probe well before `1 km` to hide self-hit noise.
c) **Split coarse + remainder depth across `.rg` of the existing `rgba16float` target.** Keeps a single attachment at `8 B/px` with centimetre precision out to `65 km`, packing the octahedral normal into `.ba` and encoding "no water" as `0`, at the cost of losing the water flags/kind channel and clamping/falling back past `65 km`.
d) **Keep `waterSurface` coarse and reconstruct exact water heights from `GpuWaterTileCache` inside `ReflectionsPass`.** Avoids adding a second render target while yielding analytic tile heights, at the cost of coupling `packages/render/src/reflections/` directly to water's tile residency cache and Gerstner wave evaluation.

## Recommendation

Option **a)** — recorded as a reversible `proposed` decision in [2026-12-08-water-surface-depth-precision.md](../decisions/2026-12-08-water-surface-depth-precision.md). It fixes the precision and overflow limits permanently at **zero extra VRAM** (`8 B/px` unchanged) while preserving hardware read-only early-Z against the opaque seabed depth buffer and keeping `reflections/` decoupled from water tiles. Until the M1.5 wave-boundary `contract` PR lands (or if Paul picks another option), staged PR #404 continues using the existing `rgba16float` `log2(1 + distM)` encoding with no parallel churn.

## Answer

**a)**, Paul, 2026-12-08 15:39 UTC, on a decision card ("Split into two textures"). The
contract change (`waterDepth` `r32float` + `waterSurface` `rgba8unorm`) is a breaking change to
`RENDER_TARGETS`, so it goes in one `contract` pull request merged by the planning agent,
before `render-water` (#323) or `render-reflections` (#160) merges.
