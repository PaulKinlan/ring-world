# 2026-12-11: main-red fix, Flag Hub row for `signal-fires`

Tool: Claude Code (Fable 5.2), thread "Build signal fires on the arch".

`apps/web/src/skeleton/wire.test.ts` failed on main f8ce139b: the test from #5010 requires
`apps/web/src/flag-hub/render-pass-flags.ts` to list every render pass, and PR 4965
(`signal-fires` pass) merged minutes after #5010 added that file. PR 4965's check ran on a
commit that did not have the file yet.

Fix: one row, `['signal-fires', 'signal-fires']`. Any new render pass now needs a row there.

Update: PR 5028 landed the same row first. What is left in this pull request is the second
failure on main, `skeleton/flags-doc.test.ts`: the README flags table said 257 flags and the
code has 258 (PR 4965 and #5011 each regenerated the table from an older main).
