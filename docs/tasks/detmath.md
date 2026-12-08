---
id: detmath
title: "Deterministic maths functions"
milestone: M1
wave: 1
package: packages/detmath
owns:
  - packages/detmath/**
depends_on: [repo-scaffold]
critical_path: false
size: S
design: [03-procedural-generation.md]
---

## Goal

Provide the transcendental functions that generation needs, built only from exactly
specified operations (`+ - * /`, `Math.sqrt`, `floor`, `fround`, integer ops), so every
engine and machine returns the same bits (plan section 3, rule 1).

## Consumes

Nothing.

## Produces

`dsin, dcos, dtan, datan, datan2, dexp, dlog, dpow, dsqrt (alias of Math.sqrt), dhypot,
smoothstep, lerp, clamp, fract, floorMod(a, n)` in `@arcward/detmath`. Range reduction
for `dsin`/`dcos` must stay exact enough for arguments up to `2^20 * PI`.

## Steps

1. Tests first: golden vectors (input, expected bits as hex) for each function, at least
   200 inputs each including edge cases (0, -0, tiny, huge, multiples of PI/2). Expected
   values come from a high-precision reference (state the source in the test file) and
   are stored, not computed at test time.
2. Error tests: max error against `Math.*` under 2 ulp over a dense sweep (this compares
   accuracy only; the golden vectors are what pin determinism).
3. Implement with fixed polynomial or rational approximations (minimax). JavaScript has
   no hexadecimal float literals, so write each coefficient as a decimal literal that
   round-trips exactly, with its IEEE 754 bit pattern in hex beside it in a comment, and
   a test that checks every coefficient's bits.
4. Benchmark (Vitest bench): each function within 3× of `Math.*`.

## Definition of done

- Golden and accuracy tests pass in Node and in Chromium (Vitest browser project).
- Bench results in the log file.

## Out of scope

Vector and matrix types (not needed by M1 generation).
