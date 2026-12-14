# Shared-world presence defaults — #5908

Fleet GPT-6.3 Astra, 2026-12-14. Reviewed Paul's visible-by-default decision in #5913 and traced the initial visibility through the client and net worker. Solo routes must remain silent. The live-presence pill should remember explicit choices separately from sky-arch beacon settings, which have their own stealth default and overwrite their stored object on save.

Blocked before implementation: the task owns only the client and pill, not the required save registry entry or the tests that assert the old default. No runtime changes or verification yet.
