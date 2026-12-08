# 2026-12-08: mobile-integration task added

Planning thread (Claude). All five mobile first-slice tasks merged between 14:05 and 15:55
UTC (PRs 385, 386, 383, 411, 384). Touch controls and the phone layout still sit behind
`?flags=`, so a phone opening arcward.app does not get them. `mobile-integration` makes
them the default on phones and adds one end-to-end phone test and a demo page, the same
step `m1-integration` was for M1.
