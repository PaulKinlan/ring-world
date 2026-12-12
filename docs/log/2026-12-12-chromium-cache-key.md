# Cache browser tests by Chromium path (#5349)

`ARCWARD_CHROMIUM` selected a binary or wrapper without changing the Turbo cache key. Moved it from global pass-through into the `test:browser` and combined `test` task environments. The bench override extends the root list so it still hashes its software GPU selectors. This distinguishes paths, not binary replacements at the same path.

Before the change, switching from unset to `/usr/bin/google-chrome` left the bench browser hash at `d72d0619a6f1fe60`. Afterward, `pnpm exec turbo run test:browser test test:node lint build typecheck --dry=json` produced `d2cb63d6252c9f89` and `2892458452cbbaab` respectively. Both browser-capable task hashes changed for all 28 workspaces. Node, lint, build, transit and typecheck hashes stayed equal across the two runs. The focused infrastructure suite passed 10/10.
