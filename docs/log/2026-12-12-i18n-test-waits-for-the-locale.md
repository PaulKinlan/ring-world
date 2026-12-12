# The i18n lifecycle test waits for the locale instead of 10 ms

Tool: Claude Code (Sonnet 5.5). Task: none; found while running `pnpm check` on other pull requests.

`apps/web/src/i18n/i18n.test.ts` ("hydrates stored preference, switches locales cleanly, reacts to storage events, and restores on stop()") dispatched a cross-tab `storage` event and then waited a fixed `setTimeout(r, 10)` before expecting the locale to be `fr`. The storage handler (`attachUiI18n`, `onStorage`) calls `applyPreference`, which awaits `setActiveLocale`, an asynchronous locale load, so under the load of a full `pnpm check` the locale could still be `es` after 10 ms and the test failed with `expected 'es' to be 'fr'`. It passed when its file was run alone. The wait is now `vi.waitFor` on the outcome, so the test no longer depends on how long the load takes.
