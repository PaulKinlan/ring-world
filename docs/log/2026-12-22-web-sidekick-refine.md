# Solo sidekick build refinement (#7201)

Fleet implementer. Added `refineBuild` in `apps/web/src/sidekick/refine/` for design 77 §7. It checks both flags and live solo/job state, frames only committed parts, and offers only pre-authorized `build.modify` to the vision callback. Each of at most two passes accepts up to eight proposals (the brain's tool-call ceiling). Recapture requires the updated placement ledger. A failed optional check leaves committed changes intact.

Test-first: the missing module failed the focused Node run. All seven tests then passed with real placement tracking and injected capture, brain, apply and card callbacks. They exercise stale replies, world changes, abort, bad steps, no change and both caps. No rendering or new frame work.

#7205 owns page/brain wiring and the playable preview. Pass a synchronous current-job/card sink, job-lifetime signal and instance-bound applier. The card currently displays Checking but needs #7476 to render the local `refinement` string. #7482 tracks sim target binding; never substitute a moving reticle.
