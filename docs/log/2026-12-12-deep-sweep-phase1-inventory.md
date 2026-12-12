# 2026-12-12: Deep Sweep Phase 1 Inventory & Accepted Decision Records (Refs #5374)

- Tracks: [#5374](https://github.com/PaulKinlan/ring-world/issues/5374), [#4765](https://github.com/PaulKinlan/ring-world/issues/4765), [#5375](https://github.com/PaulKinlan/ring-world/issues/5375), [#5378](https://github.com/PaulKinlan/ring-world/issues/5378)
- Baseline: `origin/main` @ `94ee790d5`
- Branch: `antigravity/docs-5374-deep-sweep-inventory`

## What was recorded

1. Recorded Paul's three accepted strategic decisions (`2026-12-12 11:07 PST`):
   - `docs/decisions/2026-12-12-deep-sweep-serene-core-and-pruning.md`
   - `docs/decisions/2026-12-12-html-in-canvas-glass-hud-and-world-screens.md`
   - `docs/decisions/2026-12-12-quiet-wonder-discovery-loop.md`
2. Generated the exhaustive Phase 1 Deep Sweep inventory (`docs/reviews/2026-12-12-deep-sweep-inventory.md`):
   - Classified all **279** feature flags (`134` ON, `145` OFF) into `Keep Default-On` (`41`), `Consolidate` (`23`), `Demote to Opt-In` (`76`), `Candidate Delete` (`33`), `Graduate Next (#5375/#5378)` (`11`), and `Keep Opt-In` (`95`), reconciling `279 / 279`.
   - Measured production `@arcward/web` bundle (`vite build`) across `dist/index.html` (`13` initial chunks = `448.4 kB` raw / `149.2 kB` gz), `onboarding-boot` (`389.9 kB` raw / `100.8 kB` gz), workers (`render-boot` `201.6 kB` gz + `94` default `pass-*.js` chunks `1,138.8 kB` gz, `sim-boot` `298.6 kB` gz, `worldgen-boot` `206.6 kB` gz), and overlapping/god modules, yielding a ranked Top 10 cold-boot & dead-weight removal list.

## Verification

- `pnpm --filter @arcward/web build`: `2,836` modules built cleanly (`dist/`).
- `node --experimental-strip-types tools/check/src/cli.ts`: all `19/19` repo checks passed cleanly (including `decisions`, `ip-hygiene`, `test-hygiene`, `pr-quality-guards`).
- `TURBO_FORCE=true pnpm check --strict` run on final commit before marking Ready.
