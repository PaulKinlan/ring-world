# Default-on M1.5 visual stack and `render-hifi` umbrella preset

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul (Option 1 accepted after side-by-side Apple Metal 3 visual audit)

## Context

After landing M1.5 visual and living-world passes (`atmo-hifi`, `surfaces`, `render-shadows`, `render-water`, `render-reflections`, `render-trees`, `render-ground-cover`, `render-clouds`, `render-ambient`, `micro-life`, `render-waterfalls`, `overview-skirt`, `sky-delighters`, `taa`, `render-post`) and bringing full-stack Apple Metal 3 frame times well under budget (`4.35–6.89 ms` at `1920×1080 high` after `#1042`), `apps/web/src/skeleton/wire.ts` (`SKELETON_DEFAULT_FLAGS`) still enabled only the bare M1 trio (`render-sky`, `render-atmosphere`, `render-terrain`).

As a result, opening `arcward.app` with no query flags rendered bare M1 flat-shaded terrain, flat painted sea, and zero flora, shadows, clouds, or surface detail — and even passing `?flags=render-hifi` alone only turned on `prepass` + `scene-copy` without enabling the rest of the M1.5 visual passes.

## Decision

1. **Promote the verified 16-flag M1.5 visual stack to ON by default** in `SKELETON_DEFAULT_FLAGS` (`apps/web/src/skeleton/wire.ts`):
   `render-hifi`, `atmo-hifi`, `surfaces`, `render-shadows`, `render-water`, `render-reflections`, `render-trees`, `render-ground-cover`, `render-clouds`, `render-ambient`, `micro-life`, `render-waterfalls`, `overview-skirt`, `sky-delighters`, `taa`, `render-post`.
   - `atmo-hifi` automatically supersedes legacy M1 `render-sky` and `render-atmosphere` when active.
   - Desktop (`high` / hero tier) receives the full stack; mobile and `?q=low` (`laptop` tier) scale down gracefully through each pass's existing `low`-tier caps and `mobile-quality-tier`'s dynamic resolution governor.
   - Default flags stay out of shareable world URLs.
2. **Make `?flags=render-hifi` a true umbrella preset** expanding all 16 `M15_HIFI_VISUAL_FLAGS` (minus any individually disabled sub-flag).
3. **Preserve clean opt-outs** using either `no-<flag>` or `-<flag>`:
   - `?flags=no-render-hifi` (or `?flags=-render-hifi`) disables the entire M1.5 visual bundle at once and falls back cleanly to M1 `render-sky` + `render-atmosphere` + `render-terrain`.
   - `?flags=no-<flag>` (or `?flags=-<flag>`) disables any individual pass; disabling `no-atmo-hifi` restores M1 `render-sky` + `render-atmosphere` automatically.

## Consequences

- Every visitor to `arcward.app` sees the living M1.5 ringworld (Hillaire atmosphere, water, reflections, trees, groundcover, clouds, shadows, micro-life, surface textures, horizon skirt, sky delighters, TAA, and post-processing) immediately with no query flags.
- Debugging, software-WebGPU plumbing tests, and M1 A/B comparisons remain a single flag away via `?flags=no-render-hifi`.
- Visual reference baselines (`tools/bench/visual/`) will be updated separately once the in-flight terrain, water, groundcover, clouds, shadow, and palette realism PRs finish landing.
