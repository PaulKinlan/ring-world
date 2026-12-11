# Core contract for cylinder light sources

Tool: Claude (claude-sonnet-5-5), 2026-12-11.

Adds the source types (`SunThroughWindows`, `AxialLine`, `CylinderLightSource`) and an `isCylinderLightSource` guard to `@arcward/core`, plus an optional `lightSources` field on `RingSpec`. Strictly additive. The light package keeps modelling them; its own copies of the types move to this contract in the feature change, which also adds the source list to the cylinder presets and the shader.

Not checked here: a full workspace `pnpm check` (run before the pull request is marked ready).
