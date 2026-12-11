import { resolve } from 'node:path';
import { browserTest } from '@arcward/testkit';
import { throttleBrowserProjects } from './dev/browser-parallelism.ts';
import { models } from './dev/models.ts';
import { surfaces } from './dev/surfaces.ts';

const repo = resolve(import.meta.dirname, '../..');

/**
 * Browser tests that exercise cross-origin isolation (`SharedArrayBuffer`) vs the
 * `MessagePort` copy fallback (workers, app boot, bench harnesses, and render bridges).
 * Pure DOM/CSS/overlay browser tests do not depend on `crossOriginIsolated` and run once
 * under `vitest.config.ts`, avoiding 67 redundant Chromium executions per run.
 */
const COPY_FALLBACK_BROWSER_TESTS = [
  'src/app.browser.test.ts',
  'src/audio/world-probe-worker.browser.test.ts',
  'src/sw.browser.test.ts',
  'src/skeleton/skeleton*.browser.test.ts',
  'src/bench/bench.browser.test.ts',
  'src/bench/phone/phone.browser.test.ts',
  'src/building/render-bridge.browser.test.ts',
  'src/flags/audio-soundscape.browser.test.ts',
  'src/flags/craft.browser.test.ts',
  'src/flags/instant-class-switch.browser.test.ts',
  'src/flags/models.browser.test.ts',
  'src/flags/quad-render-bridges.browser.test.ts',
  'src/flags/transit.browser.test.ts',
  'src/flags/trio-render-bridges.browser.test.ts',
  'src/flags/ui-adaptive-scrim.browser.test.ts',
  'src/flags/ui-onboarding-and-privacy.browser.test.ts',
  'src/flags/world-markings.browser.test.ts',
  'src/flags/worldgen-notable-features.browser.test.ts',
  'src/live-presence/net-worker.browser.test.ts',
  'src/mobile/integration.browser.test.ts',
  'src/mobile/quality/tier.browser.test.ts',
];

// Not cross-origin isolated: the SAB/Worker browser tests, with snapshots copied over ports.
// Serial on software-GPU hosts, like vitest.config.ts (#5131).
const config = browserTest({
  isolated: false,
  include: COPY_FALLBACK_BROWSER_TESTS,
  nodeInclude: [],
});
const projects = throttleBrowserProjects(config.test?.projects);
export default {
  ...config,
  plugins: [...(config.plugins ?? []), surfaces(repo), models(repo)],
  ...(projects ? { test: { ...config.test, projects } } : {}),
};
