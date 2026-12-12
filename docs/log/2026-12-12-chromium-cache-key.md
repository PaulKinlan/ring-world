# Chromium selector in Turbo test keys (#5349)

Switching `ARCWARD_CHROMIUM` from unset to `/usr/bin/google-chrome` left the bench browser task hash at `d72d0619a6f1fe60` on `146c7633a`. The variable was passed through, but not hashed.

Added it to `test:browser` and combined `test` task inputs, including bench’s replacement browser `env` list. Kept global pass-through so unrelated tasks retain their environment and the global cache key does not change. This hashes the selected path, not the contents of a binary replaced in place.

Compared `pnpm exec turbo run test test:browser test:node --dry=json` with and without that path. All 28 browser hashes and 28 combined hashes changed; all 28 Node-only hashes stayed equal. Bench browser changed from `20dd12ad34682924` to `d916030f843058cd`. The infra regression failed before the change; all 10 infra tests passed after it.
