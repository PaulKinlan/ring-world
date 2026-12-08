# 2026-12-08: fix #50 bishop ring rotation period and spin speed (Antigravity, Gemini 4 Neon High)

- Verified the Bishop ring figures in `docs/design/01-physics-and-scale.md` against the formulas in that document (`r = 1,000 km = 1,000,000 m`, `g = 9.80665 m/s^2`):
  - Spin speed: `v = sqrt(g * r) = 3,131.56 m/s ≈ 3.13 km/s` (was `3.1 km/s`).
  - Rotation period: `T = 2 * pi * r / v = 2,006.41 s ≈ 33.4 minutes` (was `34 minutes`).
- Updated both cells in the "Four reference sizes" table in `docs/design/01-physics-and-scale.md` per `AGENTS.md` rule 7, matching the `33.4` minutes value already used in `@arcward/content` tests.
- Docs-only change; no code or lockfile touched.
