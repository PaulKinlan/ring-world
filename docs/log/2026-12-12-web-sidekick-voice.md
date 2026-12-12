# Sidekick push to talk (#4874)

Fleet voice, GPT-6.3 Astra, 2026-12-12.

Before implementation I probed desktop Google Chrome 159.0.8154.58 headless on
localhost. `SpeechRecognition` exposed `processLocally` and static `install`;
`available({langs: ['en-US'], processLocally: true})` returned `downloadable`.
[MDN](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition/available_static)
notes this can also be a privacy-preserving answer before microphone access.
Do not infer readiness from the constructor or fall back to remote recognition.

Scope: a flag-gated component inside `apps/web/src/sidekick/voice/`. Game wiring
belongs to `web-sidekick-integration`, not this task.
