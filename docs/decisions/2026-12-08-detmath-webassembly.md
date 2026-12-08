# Deterministic maths is compiled to WebAssembly

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul (decision card: "Exact maths compiled to WebAssembly"), against the
  recommendation to keep the TypeScript port

## Context
Generation must give the same bits on every browser and machine, so it cannot use
`Math.sin` and friends. Task `detmath` built TypeScript ports of the fdlibm routines
(`2026-12-08-detmath-fdlibm.md`). The card offered three ways: keep that port, compile an
exact maths library to WebAssembly, or use the browser's built-in maths.

## Decision
The exact maths functions are compiled to WebAssembly. WebAssembly's floating point
operations are specified bit for bit, so the guarantee is the same as today's.

- The public API of `@arcward/detmath` does not change, so `noise`, `ringspec` and
  `worldgen` code written against it keeps working. Only the implementation moves.
- The TypeScript port stays until the WebAssembly build passes the same golden vectors
  in Node and Chromium, and stays afterwards as the reference the build is tested against.
- If output bits change in the move, the golden vectors are updated in that PR. The
  generator is still `1-dev`, so no link promise is broken.
- A new task, `detmath-wasm`, does the work. It must settle: the source language and
  toolchain, whether the built `.wasm` is committed (so CI needs no compiler) with a
  check that it matches its source, and how the module loads in each worker and on the
  main thread without making the API asynchronous.

## Consequences
- A call from JavaScript into WebAssembly for one number has a cost of its own, so
  single calls may not get faster. The gain comes when whole loops (noise octaves, tile
  fills) run inside WebAssembly; `detmath-wasm` measures both and reports.
- Every worker loads the module at start-up.
- Wave 2 work is not blocked: it keeps using the current package.
