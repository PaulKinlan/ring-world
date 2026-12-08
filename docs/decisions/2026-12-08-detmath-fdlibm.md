# Deterministic maths from fdlibm algorithms, pinned by golden vectors

- Status: superseded by `2026-12-08-detmath-webassembly.md` (Paul chose WebAssembly on a decision card, 2026-12-08). The TypeScript port stays in use until the WebAssembly build replaces it.
- Date: 2026-12-08
- Decided by: (proposed by Claude in task `detmath`, issue #15; Paul to accept)

## Context
Plan section 3 bans `Math.sin`, `exp`, `log`, `pow` and friends in generation code, because
ECMAScript does not specify their results exactly and engines differ. Generation needs
those functions, built only from operations IEEE 754 does specify (`+ - * /`, `sqrt`,
`floor`, integer and bit operations), so that every browser and machine gets the same bits
and shared world links keep pointing at the same terrain.

## Decision
- `@arcward/detmath` ports the fdlibm algorithms (FreeBSD msun: sin, cos, tan with
  Cody-Waite and Payne-Hanek reduction, atan, atan2, exp, log, pow) and musl's hypot. These
  are the algorithms V8 itself uses for most of `Math.*`, have a long correctness record
  and are under 1 ulp. Coefficients are fdlibm's, written as round-trip decimal literals
  with their bits beside them.
- Changes from fdlibm, all checked against an mpmath reference: the medium range
  reduction uses 31-bit pieces of pi/2 so the fast path covers `|x| < 2^21 * pi` (the task
  needs `2^20 * pi`); `pow` and `log` normalise with a power-of-two table and split with
  Veltkamp multiplication instead of rewriting float bits, which is much slower in
  JavaScript; `pow` and `atan2` follow ECMAScript's special cases rather than C's.
- Golden vectors (`packages/detmath/golden/vectors.json`) pin the output bits for 3,700
  inputs, checked in Node and Chromium. Changing any of those bits changes worlds, so it
  needs `pnpm golden:update` in the same PR and a stated reason (plan section 3 rule 5).
- Helper semantics: `lerp` is exact at both ends and monotonic; `fract` returns values in
  `[0, 1)` (never 1); `floorMod` returns `[0, n)` with 0 for a result that would round to
  `n`, which is the same point after wrapping.

## Consequences
- Generation code imports these instead of `Math.*`; `tools/check` already bans the rest.
- `dpow` for `|y| > 2^31` with `x` within `2^-20` of 1 is accurate only to a few hundred
  ulp (fdlibm's shortcut; V8's `Math.pow` is the same). Deterministic all the same.
- Speed in Chromium 158: every function within 3x of `Math.*` (pow 2.9x, the rest 1.7x or
  better; sin at large arguments is faster than `Math.sin`).
