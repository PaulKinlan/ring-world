# Sidekick push to talk (#4874)

Fleet voice, previous model, 2026-12-12.

Before implementation I probed desktop Google Chrome 159.0.8154.58 headless on
localhost. `SpeechRecognition` exposed `processLocally` and static `install`;
`available({langs: ['en-US'], processLocally: true})` returned `downloadable`.
[MDN](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition/available_static)
notes this can also be a privacy-preserving answer before microphone access.
Do not infer readiness from the constructor or fall back to remote recognition.

Scope: a flag-gated component inside `apps/web/src/sidekick/voice/`. Game wiring
belongs to `web-sidekick-integration` (#4881), not this task. No new flag file.

Call `createPushToTalk({root, flags, lang, onTranscript})` in the panel. Without
`sidekick` this returns null. Otherwise `ready` settles after the probe, `reply(text)`
shows the caption and optionally speaks, and `dispose()` releases the microphone
and removes the controls. Remount for language changes. A successful `install()`
enables the hold control but never starts recognition. Only a primary pointer or
Space/Enter hold starts a local session; release allows a final result, while
cancellation, lost focus or page exit discards it. No transcript storage or telemetry.

`pnpm --filter @arcward/web exec vitest run src/sidekick/voice` passed 11 browser
cases (112 ms test time, 1.17 s total); web typecheck and targeted Biome passed.
In a separate Playwright page in Chrome 159 the real API offered en-US setup.
With a mock recognizer, I pressed the button, saw “Listening…”, moved outside it,
released and verified the “Heard: stay” caption and local-only setting. Captures on
the test VM: `/tmp/voice-native.png`, `/tmp/voice-held.png`, `/tmp/voice-released.png`.
No physical microphone, pack download or real audio transcription was tested.

## PR #5311 review follow-up

Kept the button focused and retryable on recognizer errors. Added a separate polite
status for setup, startup, capture, finishing, cancellation and playback failures,
so replies stay visible. Only `onstart` marks a held microphone as listening.
Intentional speech cancellation clears the current utterance before cancelling.
The updated 17 Chrome tests passed (112 ms test time); web typecheck and Biome
passed. With a deferred mock in Playwright, Tab and Space drove startup, capture,
release and another hold. Permission denial left focus on the button and showed
site-settings recovery advice. Captures: `/tmp/voice-finishing.png` and
`/tmp/voice-permission.png`. Live transcription remains unverified.
