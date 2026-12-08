# 2026-12-08: open ring and star classes

Tool: Claude Code, Claude Opus 5.5. Follow-up to content-ring-classes (#14, PR 51).

## Done
- Paul chose to make the ring class list open (decision `2026-12-08-open-ring-classes`).
- Contract PR #69: `RingClass` and `StarClass` in core become open string types;
  `KnownRingClass` and `KnownStarClass` keep the shipped names.
- Content: schema `id` is a kebab-case name pattern instead of a fixed list; new
  required field `starInside` on ring classes replaces the `great`-only rules in
  validation; tests load a fixture ring class (`spindle`) and star class (`blue`) and
  validate them with no code change. 21 tests pass.
- Issue #71 for `address`, which still keeps a fixed list for `?class=` and `?star=`.

## Left
- `ringspec` must read `starInside` and light weights from data, never class names.
