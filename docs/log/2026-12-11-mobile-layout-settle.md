# Mobile laptop layout test waits for the layout to settle

Tool: Claude (claude-sonnet-5-5), 2026-12-11.

`mobile/integration.browser.test.ts` ("a laptop is unchanged") measured the overlay layout two animation frames after the overlay appeared. A HUD control that mounts late (the mode pill) was sometimes in the first measurement and sometimes not, so two page loads differed (252 px against 348 px wide) and the test failed intermittently in whole-suite runs, including on plain upstream main. It now measures once two reads 100 ms apart agree, for at most five seconds; a layout that never settles still fails the comparison.
