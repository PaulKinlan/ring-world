# Extend building placement and removal audio cues and captions beyond five kinds (#7301)

[antigravity] Extended `@arcward/audio` building audio kinds, human-readable directional
captions, and procedural voice material mappings to cover all 20 catalogue parts from `#7188`,
and guarded `apps/web/src/building/audio.ts` with `isBuildingPartAudioKind`.

## Changes

- **`packages/audio/src/building/types.ts`**:
  - Extended `BUILDING_PART_AUDIO_KINDS` from the original 5 kinds (indices 0–4 preserved
    unchanged) to all 20 building catalogue kinds matching `#7188`:
    `timber-beam`, `stone-wall`, `roof-slate`, `alloy-strut`, `shelter-beacon`, `floor`,
    `stair`, `door-frame`, `window-wall`, `arch`, `post`, `fence`, `railing`, `bridge-deck`,
    `lamp`, `roof-ridge`, `ramp`, `column`, `platform`, `canopy`.
  - Extended `PART_LABELS` with sentence-case labels for all 20 kinds so `formatBuildingCue`
    and `isBuildingPartAudioKind` emit part-specific directional placement/removal captions
    (for example, `Arch placed (ahead)` / `Arch removed (right)`).
- **`packages/audio/src/building/public.ts`**:
  - Exported `isBuildingPartAudioKind` through the `@arcward/audio` public barrel.
- **`packages/audio/src/building/voice.ts`**:
  - Extended `KIND_CODE` for all 20 `BuildingPartAudioKind` values, mapping each part to its
    physical material-family acoustic profile (`0` timber/planked, `1` stone/masonry, `2`
    slate/roof/canopy, `3` alloy/metal, `4` luminous beacon/lamp). Keeping codes in `0..4`
    preserves exact bounds for the 5-profile WASM `profileTable` in `building-kernel.wat`
    and maintains bit-accurate (`<= 1e-6`) TS/WASM parity without growing the WASM kernel.
- **`packages/audio/workbench/index.html`**:
  - Added the 15 expanded part options to `#bld-part` for interactive auditioning.
- **`apps/web/src/building/audio.ts`**:
  - Guarded `onPlace` and `onRemove` with `isBuildingPartAudioKind(kind)` so all 20 valid
    parts emit accurate audio cues and WCAG captions while unknown/prototype keys are
    ignored cleanly.
- **Note on `apps/web/src/building/boot/mutations.ts`**:
  - PR `#7300` (`#7188`) has not yet merged to `main`, so `hasAudioCue` does not exist on
    `main` yet. Once `#7300` merges, a tiny follow-up (or rebase of `#7300`) can drop
    `hasAudioCue` cleanly with zero audio-type gaps.

## Verification

- `pnpm --filter @arcward/audio exec vitest run --project node src/building/building.test.ts src/building/wasm.test.ts`
- `pnpm --filter @arcward/web exec vitest run --project node src/building/boot.test.ts`
- Full `CI=true pnpm check` on the PR head commit (recorded on the PR).
