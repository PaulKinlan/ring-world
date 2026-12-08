# Seed, hash and stream algorithms in @arcward/rng

- Status: proposed
- Date: 2026-12-08
- Decided by: Claude (Opus 5.5), implementing task `rng` (issue #18). Paul to accept.

## Context

Every world is reproduced from a shared link, so the bits these functions return are part
of the generator's output. Task `rng` named the shapes (FNV-1a 64 plus splitmix64 for
names, splitmix64 mixing for paths, a `Math.imul` lattice hash, PCG32) but not the exact
constants and encodings. Changing any of them later changes every world, which before
release only means a golden update, and after release a new `GEN_VERSION`.

## Decision

- `seedFromName(s)` = splitmix64 finaliser (`mix64`) of FNV-1a 64 over the UTF-8 bytes.
- `deriveSeed(p, ...path)`: `s = p`, then for each element `s = mix64(s + 0x9e3779b97f4a7c15 + key)`,
  where `key = mix64(fnv1a64(utf8(str)) ^ TAG_STR)` for a string and
  `key = mix64(asUintN(64, n) ^ TAG_INT)` for a number. Numbers must be safe integers;
  anything else throws. So `deriveSeed(p, a, b) = deriveSeed(deriveSeed(p, a), b)`,
  and `5` and `"5"` differ.
- `seed32(seed)` = low 32 bits of `hi ^ lo`.
- `hash2` / `hash3` = xxHash32 of the little-endian int32 coordinates with `seed32` as
  the xxHash seed. Tests check it against a byte-level xxHash32.
- `Pcg32(seed)` = PCG32 XSH RR with `initstate = seed`, `initseq = mix64(seed ^ 0xda942042e4dd58b5)`,
  state kept in uint32 halves. `nextFloat` = `nextU32 / 2^32`; `range` is a float in `[lo, hi)`;
  `pick` = `xs[floor(u32 * n / 2^32)]`.
- `fingerprint64(bytes)` = `mix64(fnv1a64(bytes))` as 16 hex characters. It is the one
  digest golden tests use in every package.

## Consequences

- Constants and encodings are fixed by golden vectors in `packages/rng/golden/rng.json`,
  checked in Node and Chromium. Changing them needs `pnpm golden:update rng` and a reason.
- Name normalisation (task `address`) must happen before `seedFromName`.
- `fingerprint64` is not cryptographic; nothing may rely on it for security.
