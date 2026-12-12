# Sidekick voice read-aloud error persistence & setup focus (#5363)

**Author:** `antigravity gemini-flash-next`  
**Issue:** `#5363` (`PR #5311` review `6313340320` post-merge P2 follow-up; discovered while verifying stale `#5348`, which was already fixed in `dd195a5d7`)  
**Branch:** `antigravity/fix-5363-sidekick-voice-status`

## What changed

1. **Triage of `#5348`:** Verified `apps/web/src/sidekick/voice/index.ts:69-76, 120-134` and `voice.browser.test.ts:147-167` on `origin/main` (`94ee790d5`): commit `64d80d62` / squash `dd195a5d7` (`PR #5311`) already eliminated `control.remove()` on recognition errors, preserved button focus, announced reason strings for `audio-capture`/`network`/`not-allowed`/`no-speech`, and verified `Space` retry. Closed `#5348` with exact commit references and filed `#5363` for the unfixed `PR #5311` review `6313340320` P2.
2. **Preserve read-aloud failures past `onend` / post-delivery `onerror` / `cancel` (`apps/web/src/sidekick/voice/index.ts`):**
   - Added `readAloudFailed` flag set inside `playbackFailed()` and cleared in `silence()`, at the start of `reply()`, and on new hold `start()`.
   - Updated `reset(message)` so `if (!delivered || !readAloudFailed)` skips overwriting `notice.textContent` when the current turn's delivered reply already triggered a read-aloud failure before `session.onend()`, post-delivery `session.onerror`, or `cancel()`.
3. **Preserve setup-button focus (`apps/web/src/sidekick/voice/index.ts`):**
   - Guarded `panel.prepend(control)` inside `enable(Api)` with `if (control.parentNode !== panel)` so completing `Api.install()` after clicking/pressing `"Set up on-device speech"` does not re-insert an already-attached button and drop DOM focus.
4. **Regression tests (`apps/web/src/sidekick/voice/voice.browser.test.ts`):**
   - Asserted `document.activeElement` stays on `control` across `Api.install()` completion.
   - Added trailing `first.onend?.()` after `session.onerror` in the error-recovery matrix.
   - Added synchronous `onTranscript -> reply` TTS failure test covering `speak()` throw + `session.onend`, post-delivery `session.onerror`, `utterance.onerror` + window `blur` cancellation, and clean reset on the next hold.

## Checks

- Pending off-GPU `pnpm check --strict --browser=none` and full `[chromium-slot]` `TURBO_FORCE=true pnpm check --strict`.
