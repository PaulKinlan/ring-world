---
id: web-sidekick-voice
title: "Push-to-talk on-device voice and captions"
milestone: sidekick
wave: 19
package: apps/web
owns:
  - apps/web/src/sidekick/voice/**
depends_on: []
critical_path: false
size: S
design: [39-ai-sidekicks.md]
---

## Goal

Talk to the sidekick (39 section 6): push to talk, on-device recognition only, captions, optional speech out.

All sidekick work stays behind `?flags=sidekick` and must not displace M3.

## Produces

`createPushToTalk()` emitting transcripts; `SpeechRecognition` with `processLocally = true`, per-language availability and install prompt; voice hidden when on-device is unavailable (no silent cloud fallback); captions; `speechSynthesis` behind a setting.

## Steps

1. Re-check on-device speech status first; record it in the log.
2. Tests with a mocked recognizer.

## Definition of done

Works in desktop Chrome; hidden elsewhere.

## Out of scope

Interpreting the words.
