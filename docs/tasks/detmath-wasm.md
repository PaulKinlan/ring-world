---
id: detmath-wasm
title: "Deterministic maths compiled to WebAssembly"
milestone: M1.5
wave: 6
package: packages/detmath
owns:
  - packages/detmath/**
depends_on: [detmath, noise]
critical_path: false
size: L
design: [03-procedural-generation.md]
---

## Goal

Carry out decision `2026-12-08-detmath-webassembly`: the exact maths behind generation
runs as WebAssembly, with the same bits on every machine and no change to the package's
public API.

## Consumes

The current `@arcward/detmath` (TypeScript fdlibm ports), its golden vectors
(`packages/detmath/golden/`), and the benches of `noise`.

## Produces

- A WebAssembly build of `dsin`, `dcos`, `dtan`, `datan`, `datan2`, `dexp`, `dlog`,
  `dpow`, `dhypot` behind the existing exports. The API stays synchronous.
- The source it is built from, and a proposed decision record for the choices this task
  must make: source language and toolchain; whether the built `.wasm` is committed (so CI
  needs no compiler) with a check that it matches its source; how the module is loaded
  in each worker and on the main thread before first use.
- The TypeScript port kept as the reference: a test runs every golden vector through
  both and compares bits.
- Bulk entry points where they pay (for example filling an array of sines), found by
  measuring, not guessed.

## Steps

1. Measure first: single-call cost of JavaScript to WebAssembly against the current
   port, and a whole 8-octave noise fill done both ways, in Chromium. Write the numbers
   in the log.
2. Build, load and golden tests in Node and Chromium.
3. Switch the exports; update golden vectors only if bits change, with the reason.

## Definition of done

All golden vectors pass through the WebAssembly build in Node and Chromium; `noise` and
`ringspec` goldens are unchanged or updated with a stated reason; `pnpm check` needs no
tool that CI does not already have (or the decision record says what was added and what
it costs in CI time); the log gives before and after timings.

## Out of scope

Moving noise or terrain loops themselves into WebAssembly (a later task, if step 1
shows it pays).
