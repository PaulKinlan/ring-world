# Full look on gaming GPUs, the same art scaled on laptops

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul (decision card in the "Raise the graphics to a stunning standard" thread)

## Context
A No Man's Sky-class look costs GPU time. The minimum hardware (decision
`2026-12-07-minimum-hardware`) is a laptop with an integrated GPU. The options were: the
full look on gaming GPUs with laptops scaled down; one look everywhere with laptops at
30 fps; or discrete GPUs only.

## Decision
The full ("hero") look is designed for a mid-range gaming GPU at 1440p and 60 frames per
second. Integrated-GPU laptops get the same art at lower settings and a lower internal
resolution with upscaling, still at 60 frames per second.

## Consequences
Every visual feature has a hero and a laptop setting, or an off switch (34, "Quality
tiers"). The laptop budgets in `core/budgets.ts` stay; the hero tier gets its own GPU
budget (decision `2026-12-08-hero-gpu-budget`). Temporal upscaling and dynamic resolution
are required (task `render-taa`).
