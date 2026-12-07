# Minimum hardware: laptops up, mobile later

- Status: accepted
- Date: 2026-12-07
- Decided by: Paul

## Context
D7 asked what the game must run on.

## Decision
The game runs on laptops with integrated GPUs at reduced quality and on desktop GPUs at full quality. There is no mobile target yet. WebGPU only.

## Consequences
Quality levels exist from the start, and the integrated-GPU laptop is the machine performance budgets (see `../design/08-performance-and-observability.md`) are checked against. Nothing should rule mobile out later: touch input and small screens are kept in mind for UI.
