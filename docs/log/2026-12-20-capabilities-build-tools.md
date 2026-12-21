# Build capabilities — contract integration

Fleet implementer, #7190 / #7220. Merged main after #7347. Two new catalogue cases failed against the old five-kind schema. Switched to core limits and `isBuildStep` for placements and modifications. Core exports `BuildingPartKind` as a type only, so the runtime schema checks its 20 keys exhaustively against that union.

Frozen install and Biome passed. #7219 still blocks validation: capabilities has no core workspace dependency (TS2307), no local effect for `build.save` (TS2322), and no public build export. Those files are outside `src/build/**`. Leave draft until the package surfaces land and the full check passes. Page wiring belongs to #7205.

2026-12-21 (finishing #7219 here so the task can land): added `@arcward/core` as a dependency
of `@arcward/capabilities` (lockfile updated) and exported `buildCapabilities` and
`BuildContext` from the package root for #7205 (the repo checks allow only `"."` in
`exports`, so not the `./build` subpath #7219 asked for; `build/index.ts` now imports
`registry.ts` and `validate.ts` directly to avoid an import cycle).
`build.save` uses the registry's existing `self` effect (owner-only, never the shared world)
instead of a new `local` value: design 77's table says "local", but the registry's vocabulary
from design 39 has no such value and widening it would ripple into the collector catalogue and
the brain policy. Fixing the effect cleared the TS2322 and the failing check.

2026-12-21, after independent review: `build.place_blueprint` no longer accepts `tags` (on a
placement they come from the caller, not the owner; a test refuses them). `cells` is bounded
1..32 (the 64 m footprint cap) and `mat` 0..2 (three material slots per kind).
Re-review follow-up: `validateArgs` clamps min/max, which silently remapped `mat: 7` to 2.
`mat` and `cells` are now enums (0-2, 1-32), so out-of-range values are refused; tests cover
`mat: 3`, `cells: 33` and a part with `mat: 9`.
