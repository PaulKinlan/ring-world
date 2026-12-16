# Security headers

What the Worker (`apps/collector/src/headers.ts`) sends on each response, and why. The
unit tests in `apps/collector/src/headers.test.ts` and `headers-launch.test.ts` pin these
values: change the code, the tests and this page together.

Task `launch-security-headers` (#5897, PR #5912) finished the set for the public launch
checklist (`docs/ops/public-launch-checklist.md`).

## HTTPS transport

On `https://arcward.app` in `ENV=prod`, the Worker sends
`Strict-Transport-Security: max-age=31536000; includeSubDomains` on HTTP responses,
including HTML and APIs. Browsers that receive it require HTTPS for the domain and
all subdomains for one year. Keep valid TLS on every subdomain. The Worker does not
set HSTS on previews, `workers.dev` or local development, and does not request `preload`.

## Documents (HTML pages)

| Header | Value | Why |
| --- | --- | --- |
| `Content-Security-Policy` | `default-src 'self'; script-src 'self' 'wasm-unsafe-eval' 'sha256-…' 'nonce-…'; worker-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types arcward; report-to default` | Enforced in production and on previews (including when telemetry is opted out, omitting only `report-to default`). Scripts only from this origin, WebAssembly allowed, hashed inline speculation-rules (plus the `/help/webgpu.html` copy script hash on `/help/*`), and a per-request nonce only for trusted templates. Trusted Types (`arcward` policy only; no `default` policy) blocks untrusted DOM script/HTML/worker/worklet sinks. No third-party anything. Styles are inline because the HUD and admin set them. In `ENV=dev` the entire document policy is sent as `Content-Security-Policy-Report-Only` (Vite dev HMR spawns a `blob:` `SharedWorker` and injects inline module scripts; workbenches also use inline scripts). |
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

## Trusted Types: enforced in production and previews (#5918, #6628)

Trusted Types (`require-trusted-types-for 'script'; trusted-types arcward`) is now
**enforced** inside `Content-Security-Policy` on production and preview HTML documents
(with no separate `Content-Security-Policy-Report-Only` header and no `'default'` policy
allowlist entry):

1. Every production script/Worker/ServiceWorker/Speculation-Rules sink (`apps/web/src/skeleton/trusted-types.ts`, `apps/web/src/sw-register.ts`, `apps/web/src/skeleton/speculation-rules.ts`) and every AudioWorklet `addModule` sink (`packages/audio/src/trusted-worklet.ts`, PR `#6610`) routes through the single shared `'arcward'` `TrustedTypePolicy` stored on `globalThis[Symbol.for('__arcwardTrustedTypesPolicy')]`.
2. Production & preview `/_/reports` telemetry (`72h` window audited 2026-12-15) recorded `0` Trusted Types violations; scanning all `678` built files in `apps/web/dist/` and every collector HTML route (`/admin*`, `/day/today`, `/help/webgpu.html`, `/changelog`, `/benchmarks`, `/bench/phone/`, `/legal/*`) confirmed zero unwrapped sinks.
3. Enforced Trusted Types stays active even when telemetry is opted out (`arcward_telemetry=off` or `Sec-GPC: 1`), omitting only `report-to default`.
4. `apps/collector/scripts/csp.browser.mjs` verifies zero violations across production routes (`/`, `/day/today`, `/changelog`, `/benchmarks`, `/help/webgpu.html`) and proves real Chromium `TypeError` enforcement on unguarded `innerHTML`, raw `new Worker(...)`, unauthorized policy creation (`'evil'`, `'default'`), and duplicate `'arcward'` creation.

## Dev server

`pnpm dev` (`apps/web/dev/collector-proxy.ts`) sends the identical full `Permissions-Policy` and report-only document CSP (including `TRUSTED_TYPES_DIRECTIVES`) on HTML documents, pinned byte-for-byte against `apps/collector/src/headers.ts` in `apps/web/dev/collector-proxy.test.ts` (#5919, #6628). Dev remains `Content-Security-Policy-Report-Only` because Vite's dev HMR client (`@vite/client`) passes a `blob:` string URL into `new SharedWorker(objURL)` and `/wb/**` workbenches contain inline scripts.

## How to check the deployed headers

```
curl -sI https://<preview-or-arcward.app>/ | grep -iE 'permissions-policy|content-security-policy'
```
