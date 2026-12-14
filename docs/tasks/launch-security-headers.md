---
id: launch-security-headers
title: "Launch security headers: Trusted Types and a full Permissions-Policy"
milestone: launch
wave: 31
package: apps/collector
owns:
  - apps/collector/src/headers.ts
  - apps/collector/src/headers.test.ts
  - apps/collector/src/headers-launch.test.ts
  - docs/ops/security-headers.md
depends_on: []
critical_path: false
size: M
design: [38-chrome-capabilities.md, 40-security-and-agent-threat-model.md]
---

## Goal

The launch checklist (`docs/ops/public-launch-checklist.md`) asks for CSP, Trusted
Types and the rest of Permissions-Policy to be reviewed, recorded and tested. Today
the Worker already enforces a CSP in production (`documentPolicy` in `headers.ts`:
self-only scripts with a nonce, `wasm-unsafe-eval`, `frame-ancestors 'none'`), but
there is no Trusted Types policy and Permissions-Policy only grants
`compute-pressure=(self)`. Finish the set and write down what is enforced and why.

## Steps

1. **Permissions-Policy.** List every powerful feature the game uses (grep `apps/` and
   `packages/`): for example gamepad, fullscreen, MIDI, HID (flight stick),
   accelerometer and gyroscope (magic window), screen-wake-lock, clipboard-write,
   xr-spatial-tracking, autoplay, compute-pressure. Grant `(self)` to those; deny
   (`=()`) camera, microphone, geolocation, payment, usb, serial, bluetooth,
   display-capture, browsing-topics, and anything else unused. Test the header value.
2. **Trusted Types, report-only first.** Add
   `require-trusted-types-for 'script'; trusted-types arcward default` to a
   `Content-Security-Policy-Report-Only` header (production too), so violations
   arrive in `arcward_obs` through the existing `report-to default`. There are about
   90 `innerHTML` uses in `apps/web/src` and `packages/ui/src`: do not change them
   here. File one issue listing the sinks that report, grouped by owner folder.
3. **Record** in `docs/ops/security-headers.md`: every header, its value, which
   features are granted and why, and the plan to move Trusted Types to enforce once
   the reports are clean (a follow-up task, not this one).
4. **Test the deployed headers** on the branch preview with `curl -sI` and load the
   game there with the default flags; record both in the log.

## Definition of done

- Unit tests pin the Permissions-Policy and the report-only Trusted Types header.
- The game boots on the branch preview with no new console errors.
- `pnpm check` passes.
- The checklist item can be ticked with a link to `docs/ops/security-headers.md`.

## Out of scope

- Rewriting `innerHTML` sinks (follow-up issues per owner).
