# Releasing generator version 1 keeps today's worlds

- Status: accepted
- Date: 2026-12-13
- Decided by: Paul (decision card in the "Prepare the generator freeze" thread, task launch-generator-freeze-prep #5900)

## Context
The release dry run showed that `GEN_VERSION` is mixed into worldgen's seeds, so bumping
`1-dev` to `1` moved every world (all 696 golden samples, every ring key, 12 golden files).
See `docs/ops/generator-release.md` ("What the dry run found") and
`docs/questions/2026-12-13-launch-reshuffle.md`.

## Decision
Launch does not reshuffle worlds. Worldgen stops seeding from the version label (issue
#5923), so release 1 builds exactly what 1-dev builds and the launch change is the one
`GEN_VERSION` line plus the frozen golden links.

## Consequences
- #5923 must land before launch: seeds come from a fixed per-lineage salt, not `spec.gen`.
- After it lands, a release dry run must show every golden sample unchanged across the bump
  (only `ringKey`, which names the generator, may change).
- Beta links, screenshots and hand-picked rings (daily pool, reference views) stay true.
