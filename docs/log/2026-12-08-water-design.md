# 2026-12-08: water design (Claude, Opus 5.5)

- Paul asked how flowing water is handled. Wrote `docs/design/35-water.md` (section 35;
  33 and 34 are being used by the graphics work). Shortened the water part of 23 to a
  pointer.
- Key ideas: rivers and lakes are generated first and the terrain is carved to fit
  (a drainage tree per province, grown upstream from outlets, run once with blended
  margins); flow is a function of position served by a `waterAt` water service; the
  water cycle closes on its own through weather, but sediment does not, which motivates
  builders' return works and rim cascades; player-caused water changes use a
  deterministic fill resolver whose result is a saved water op, with splashing drawn by a
  cosmetic GPU shallow-water simulation.
- Open choices WA1 to WA5. WA1 to WA4 asked as cards and filed in `docs/questions/`.
- Renamed choice codes to avoid clashes with sections merged since: core loop C1 to C3
  became CL1 to CL3 (16 uses C1 to C4 for caves), telemetry P1 to P3 became TP1 to TP3
  (15 uses P1). The two accepted records that cite them were updated in their context
  line only; the decisions are unchanged.
- Not done: no tasks (water is after M1); render pass order and targets for water left
  to the rendering pipeline (34) as a contract change.
