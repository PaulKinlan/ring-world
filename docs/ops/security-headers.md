# Security headers

What the Worker (`apps/collector/src/headers.ts`) sends on each response, and why. The
unit tests in `apps/collector/src/headers.test.ts` and `headers-launch.test.ts` pin these
values: change the code, the tests and this page together.

Task `launch-security-headers` (#5897, PR #5912) finished the set for the public launch
checklist (`docs/ops/public-launch-checklist.md`).

## Documents (HTML pages)

| Header | Value | Why |
| --- | --- | --- |
| `Content-Security-Policy` | `default-src 'self'; script-src 'self' 'wasm-unsafe-eval' 'sha256-…' 'nonce-…'; worker-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; report-to default` | Enforced in production and on previews. Scripts only from this origin, WebAssembly allowed, one hashed inline speculation-rules block, and a per-request nonce only for trusted templates. No third-party anything. Styles are inline because the HUD and admin set them. In `ENV=dev` it is sent as `-Report-Only` (Vite injects inline scripts). |
| `Content-Security-Policy-Report-Only` | `require-trusted-types-for 'script'; trusted-types arcward default; report-to default` | Trusted Types, report-only. Every DOM sink that takes a string (HTML, script, script URL) reports to `/_/reports` without being blocked. Left out when telemetry is off: with nowhere to report it would only add console lines. |
| `Permissions-Policy` | see below | Grants the powerful features the game uses to this origin only, and denies the rest to every frame. |
| `Cross-Origin-Opener-Policy` | `same-origin; report-to="default"` | Cross-origin isolation, needed for `SharedArrayBuffer` between workers. |
| `Cross-Origin-Embedder-Policy` | `require-corp; report-to="default"` | As above. `ISOLATION_MODE=report-only` sends both as `-Report-Only`. |
| `Cross-Origin-Resource-Policy` | `same-origin` | Other sites cannot embed our responses. |
| `Reporting-Endpoints` | `default="<origin>/_/reports"` | Where browser reports go. Left out when telemetry is off. |
| `Document-Policy` | `include-js-call-stacks-in-crash-reports` | Call stacks in crash reports from hung pages. Left out when telemetry is off. |
| `X-Content-Type-Options` | `nosniff` | No MIME sniffing. |
| `Vary` | `Cookie, Sec-GPC` | The headers depend on the telemetry opt-out, so caches must key on it. |
| `Cache-Control` | `no-cache` (unless set) | Documents always revalidate. |

"Telemetry off" means the `arcward_telemetry=off` cookie or `Sec-GPC: 1`
(docs/design/32).

Static assets (`/assets/*`, `/sw.js`, icons) get only `Cross-Origin-Embedder-Policy`,
`Cross-Origin-Resource-Policy: same-origin` and `nosniff`, so the CDN caches them once
for everyone. Public social images and feeds get `Cross-Origin-Resource-Policy:
cross-origin` so other sites can unfurl them.

## Permissions-Policy

Granted to this origin (`=(self)`):

| Feature | Used by |
| --- | --- |
| `accelerometer`, `gyroscope` | Magic window: look around by moving the phone (`apps/web/src/magic-window/`) |
| `autoplay` | Ambient audio and the postcard capture video |
| `clipboard-write` | Copy links, coordinates and field notes |
| `compute-pressure` | Automatic quality governor (#5316, `apps/web/src/pressure/`) |
| `cross-origin-isolated` | `SharedArrayBuffer` between the sim, render and worldgen workers |
| `fullscreen` | Mobile shell and the phone benchmark |
| `gamepad` | Controllers, and flight sticks (which use the Gamepad API, not WebHID) |
| `keyboard-map` | Key labels on non-QWERTY layouts (`packages/ui/src/key-labels.ts`) |
| `language-model`, `summarizer`, `translator`, `language-detector` | Chrome built-in AI: the on-device sidekick brain, expedition journal, field guide |
| `microphone`, `on-device-speech-recognition` | Sidekick push-to-talk, on-device speech packs only (`apps/web/src/sidekick/voice/`) |
| `midi` | MIDI instruments (`?flags=midi-instruments`) |
| `picture-in-picture` | Document picture-in-picture panels |
| `screen-wake-lock` | Keep the screen on while playing |
| `speaker-selection` | Audio output device picker (`AudioContext.setSinkId`) |

Denied to everyone (`=()`): `browsing-topics`, `camera`, `captured-surface-control`,
`clipboard-read`, `digital-credentials-create`, `digital-credentials-get`,
`display-capture`, `encrypted-media`, `geolocation`, `hid`, `identity-credentials-get`,
`idle-detection`, `interest-cohort`, `local-fonts`, `local-network-access`,
`magnetometer`, `otp-credentials`, `payment`, `private-state-token-issuance`,
`private-state-token-redemption`, `publickey-credentials-create`,
`publickey-credentials-get`, `serial`, `storage-access`, `usb`, `window-management`,
`xr-spatial-tracking`.

Rules for this list:

- **Only names Chromium recognizes.** An unknown name logs "Unrecognized feature" on every
  navigation, and an origin-trial one logs "Origin trial controlled feature not enabled".
  So `web-share`, `bluetooth`, `ambient-light-sensor` and the ad features are not listed,
  and neither are `writer` and `rewriter` (origin trial in Chromium 158). Their default
  allowlist is already `self`, so leaving them out denies nothing to us. The test keeps a
  snapshot of recognized names; check a new one with
  `document.featurePolicy.features()` in Chrome before adding it.
- **Grant `self`, never `*`.** Same-origin frames inherit; no other origin gets anything.
- **Departure from the task spec:** the spec listed `microphone` to deny, but the sidekick
  voice input needs it, so it is granted. `xr-spatial-tracking` is denied because WebXR is
  only a study (design 41); grant it in the same pull request that adds a WebXR session.
  `hid` is denied because flight sticks go through the Gamepad API.
- **Not touched:** `sync-xhr`, `unload`, `deferred-fetch`, `focus-without-user-activation`
  and `media-playback-while-not-visible` keep browser defaults, so behaviour the game may
  rely on doesn't change silently.
- A `Permissions-Policy` the origin response already carries wins per feature (the Worker
  only adds features it does not name).

## Trusted Types: moving to enforce

Today the policy is report-only. Measured on 2026-12-13 (log
`docs/log/2026-12-13-launch-security-headers.md`), the production bundle reports 9
violations per page load on `/` and `/day/today`, all at boot and none per frame:
`new Worker(url)` (7), `serviceWorker.register` (1) and the speculation-rules script text
(1). `/changelog` and `/benchmarks` report none. No `innerHTML` sink reports with default
flags: the HTML sinks were removed by #5106. The full list of sinks, by owner, is #5918.

To enforce:

1. Fix #5918: one `arcward` policy in `apps/web/src` that allows same-origin script URLs
   under `/assets/` and `/sw.js`, and the speculation-rules JSON; every sink uses it.
2. Watch `report.csp-violation` events and `/_/reports` rows in `/admin` for a week with
   flags on by default. They should be zero.
3. A follow-up task moves `require-trusted-types-for 'script'; trusted-types arcward
   default` into the enforced `Content-Security-Policy` and drops the report-only header.
   Keep `default` in the allowlist only if a default policy is actually created.

## Dev server

`pnpm dev` (`apps/web/dev/collector-proxy.ts`) sends the identical full `Permissions-Policy` and report-only Trusted Types policy on HTML documents (omitting Trusted Types when telemetry is opted out), pinned against `apps/collector/src/headers.ts` in `apps/web/dev/collector-proxy.test.ts` (#5919).

## How to check the deployed headers

```
curl -sI https://<preview-or-arcward.app>/ | grep -iE 'permissions-policy|content-security-policy'
```
