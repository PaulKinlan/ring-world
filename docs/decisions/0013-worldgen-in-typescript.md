# 0013. World generation is written in TypeScript first

- Status: accepted
- Date: 2026-12-07
- Decided by: Paul

## Context
D6 asked whether world generation should be TypeScript, or Rust compiled to WebAssembly. Paul accepted the recommendation.

## Decision
World generation is TypeScript, kept pure (no graphics, no browser or Node APIs, no hidden state), so it can be ported to WebAssembly later if profiling shows the need.

## Consequences
One language across the project and no build toolchain beyond the web stack. Because links must keep working (0008), any later port must reproduce the TypeScript output bit for bit, so generation should avoid operations whose results differ between engines or languages (for example `Math.sin`; use our own implementations or integer maths where output must be exact).
