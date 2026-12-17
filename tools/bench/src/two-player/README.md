# Two-player smoke on SwiftShader

The [HTTP smoke](../../../../docs/ops/two-player-smoke.md) uses `q=low`,
`no-render-hifi` and half device scale when headless Chromium launches with
`--use-vulkan=swiftshader`. Both players keep the 1280×800 CSS layout and
Playwright's normal click checks. Pass an explicit quality (e.g. `?q=high`)
or `?flags=render-hifi` to retain the original display settings. This does not
change the separate UI trial below.

# Two-player UI trial

Run separately from the [HTTP smoke](../../../../docs/ops/two-player-smoke.md).
Start `pnpm dev`, then from the repository root:

```sh
node tools/bench/src/two-player/ui-cli.ts \
  'http://localhost:5173/w/delvor-furraszen/ba-bil/-2.5,1?look=0,-38' \
  --write --timeout-ms 120000 --poll-timeout-ms 50000 --out /tmp/ui-trial.json
```

**This leaves a wall and a carve.** Choose an unused, level spot outside protected
zones with nearby ground in view. Change the site or heading for a repeat run.
Use a disposable local database. For an HTTPS `<version>-arcward.kinlan-test.workers.dev`
URL, also pass `--isolated-preview` only after verifying the database is isolated
from production and the site is reserved for testing. Branches normally share
preview D1. The trial requires matching `dev` or `preview` health, not just a URL.

Two fresh Chromium contexts open the same site with `building,digging,shared-edits`.
A opens the builder with Shift+B and places the default wall with B, then opens
the dig HUD with Shift+Q and carves with Q. The probe only listens. Each step
requires A's gameplay operation, its matching confirmed remote delta on B and a
one-item increase in B's building render snapshot or digging HUD state during
that delta. No reload, HTTP read-back or synthetic game operation can substitute.

Read `build` and `dig` independently: `no-input-op` means check A's feedback and
aim; `no-peer-delta` means check server acceptance and delivery; `no-peer-ui-change`
means B received the operation but the tool did not reflect it. `control-error`
includes the failed stage. Exit 0 requires both passes; 1 means a failed step and
2 means setup or invocation failed. Times include setup of each control, not just
network latency. This checks client state, not pixels or visible lag: keep the
[physical-device trial](../../../../docs/reviews/2026-12-13-m4-shared-worlds-exit-gate.md).
