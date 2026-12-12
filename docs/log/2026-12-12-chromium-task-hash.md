# Chromium selector cache keys (#5349)

[fleet visual-red gpt-6.3-astra]

Turbo passed `ARCWARD_CHROMIUM` through without hashing it. Before the fix, toggling it from unset to `/usr/bin/google-chrome` changed zero hashes in `pnpm exec turbo run test:browser test:node --dry=json`.

Hash the selector in `test:browser` and combined `test`, not `globalEnv`: Node-only tests and builds should retain their caches. Keep pass-through for other commands. The bench override uses `$TURBO_EXTENDS$` because its own `env` array otherwise replaces the root array. This keys the selected path, not upgrades or edits in place.

Ran the focused `tools/check/src/infra.test.ts` assertion and compared Turbo dry-run JSON for unset, plain Chrome and a SwiftShader wrapper path. All 28 browser and 28 combined test task hashes varied across the three runs; all 28 each of Node-only, build, lint, typecheck and transit stayed fixed. The bench browser hashes were `0013f2b17618ee3e`, `e721886e3ae652b3` and `ed0d119c6c0fe022` respectively.

The first strict check hit the web worklet build timeout (#5473) before the session restart. After merging `835ba9835`, confirmed the two unrelated max-LOC violations in #5474. After #5474 closed, repo checks passed and worklet-dist passed in 38.5 s. The dev-server setup then stalled under concurrent web build and typecheck load (#5502). Stopped that obsolete-head run and selected `ARCWARD_CHECK_CONCURRENCY=1` for the next full gate to avoid overlapping those processes without changing test coverage.
