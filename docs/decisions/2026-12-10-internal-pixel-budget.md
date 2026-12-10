# Big screens keep a native output; the internal drawing size is held to a pixel budget

- Status: accepted
- Date: 2026-12-10
- Decided by: Paul (decision card, project thread "Make the game run smoothly on M1 Macs", 12:13 UTC)

## Context

The drawing buffer is capped by device pixel ratio only, so Retina, 4K and 5K screens draw
1.4 to 4 times the pixels a quality tier is budgeted for (issue #4572): a MacBook Air draws
2880x1800 on `high` against the hero tier's 2560x1440 design, a 5K screen 5120x2880. The
dynamic resolution floor is a fraction of the output, so it could not make up for it. Paul
was offered: cap the canvas size per tier; keep the output native and cap the internal
size; leave it; or see screenshots first.

## Decision

Keep the output at the screen's size and cap the internal drawing size.

- Each tier's internal pixel budget is its designed 16:9 output at its highest internal
  scale: hero 2560x1440 (3.69 MP), laptop 1440x810 (1.17 MP).
- On a larger output the internal scale is multiplied by `sqrt(budget / pixels at the
  tier's highest scale)`, so the highest scale lands on the budget and dynamic resolution
  keeps its range below it. The temporal resolve upscales the rest of the way.
- Never below 0.5 of the output per axis.
- Outputs at or under the designed size are unchanged, so the benchmark scenes and the
  reference views at 1080p and 1440p are unchanged.
- `?flags=no-internal-pixel-cap` turns it off for comparisons.

## Consequences

- MacBook Air on `high`: internal 5.18 MP to 2.92 MP becomes 3.69 MP to 2.07 MP. 5K on
  `high`: 14.7 MP to 8.29 MP becomes 3.69 MP.
- `gpu.resolve` and `gpu.post` still run at the full output size; those costs remain.
- Edges come from a larger upscale on big screens. Before/after pictures on a real Retina
  screen are still owed (`needs-gpu-check`): software rendering here cannot show them.
