# Weather GPU check (#5321)

The documented CLI loads the declarative weather spec, but only the direct script calls the weather validator. The GPU runner now calls the spec's validation hook before publishing artifacts. Weather shares the direct script’s measurement mapping and flash settings. It samples both rain and high-fidelity lightning in the same verified browser, without adding the standalone timing flags to the flash scenes.

With controlled Playwright reports, the CLI previously printed a successful summary for zero rain work and excessive fast-skip work. The new CLI tests reject both and a failed high-fidelity flash analysis. Together with the runner and weather tests, 18 tests passed. The headless hardware attempt timed out on this VM; real GPU timings and flash capture remain unverified.
