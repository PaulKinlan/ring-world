# Ring and star classes are open sets

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul (decision card in the "Define the ring class presets" thread)

## Context
Paul asked whether the ring class "presets" could be expanded later, noting that No
Man's Sky has no presets, and did not want anything locked in. Each class is already a
set of ranges that rings are drawn from, but the five class names were fixed in
`@arcward/core` and in the content schema, so a new class needed a code change.

## Decision
`RingClass` and `StarClass` are open string types (known names kept as
`KnownRingClass` and `KnownStarClass`). A new class is a new JSON file in
`@arcward/content`. Code must not switch on class names: what a class does comes from
its data. The one rule that used the name `great` now reads the data field
`starInside` (02: only a ring with its star inside uses shadow squares, and it has no
other way to have night).

## Consequences
Contract PR #69 and the content follow-up. `address` still accepts only the five known
names in `?class=`; issue #71 asks it to accept any well-formed name and leave unknown
ones to `ringspec` to correct. `ringspec` draws classes by weight over whatever files
exist.
