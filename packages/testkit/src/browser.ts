// The one way to run tests in a real browser (Chromium), so every package does it the same.
//
//   // packages/<name>/vitest.config.ts
//   import { browserTest } from '@arcward/testkit';
//   export default browserTest({ include: ['src/**/*.browser.test.ts'] });
//
// Tests that need no browser stay as *.test.ts and run in Node from the default config.
import { playwright } from '@vitest/browser-playwright';
import { defineConfig, type ViteUserConfig } from 'vitest/config';

export interface BrowserTestOptions {
  /** Test files that need a browser. Default: src/**\/*.browser.test.ts */
  include?: string[];
  /** Node test files in the same package. Default: every other src test file. */
  nodeInclude?: string[];
  /**
   * Send the cross-origin isolation headers, so SharedArrayBuffer works as it does in the
   * game (docs/design/14). Default true. Set false to test the copy fallback.
   */
  isolated?: boolean;
}

/** Headers the game is served with; the collector sends the same ones. */
export const ISOLATION_HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
} as const;

/** Vitest's default is 5 s; see the note in `browserTest`. */
export const TEST_TIMEOUT_MS = 60_000;

export function browserTest(options: BrowserTestOptions = {}): ViteUserConfig {
  const include = options.include ?? ['src/**/*.browser.test.ts'];
  const isolated = options.isolated ?? true;
  // ARCWARD_CHROMIUM points at a Chromium binary when Playwright's own download is not there.
  const executablePath = process.env.ARCWARD_CHROMIUM;
  return defineConfig({
    server: isolated ? { headers: { ...ISOLATION_HEADERS } } : {},
    test: {
      // Whole-workspace CI runs many packages at once on two cores, where a 1 s test has
      // taken over 5 s. Time limits fail only at about ten times the normal (AGENTS.md
      // rule 9), so a slow machine never turns `main` red; speed is held by `pnpm bench`.
      testTimeout: TEST_TIMEOUT_MS,
      hookTimeout: TEST_TIMEOUT_MS,
      projects: [
        {
          extends: true,
          test: {
            name: 'node',
            include: options.nodeInclude ?? ['src/**/*.test.ts'],
            exclude: include,
          },
        },
        {
          extends: true,
          test: {
            name: isolated ? 'chromium-isolated' : 'chromium',
            include,
            browser: {
              enabled: true,
              headless: true,
              screenshotFailures: false,
              provider: playwright({
                launchOptions: {
                  ...(executablePath ? { executablePath } : {}),
                  // ANGLE on Vulkan: without it, headless Chromium has a WebGPU device but
                  // loses it ("A valid external Instance reference no longer exists") the
                  // first time a frame is presented to a canvas. With no GPU, Vulkan is
                  // SwiftShader. Checked by render-core (issue #24).
                  args: [
                    '--enable-unsafe-webgpu',
                    '--enable-features=Vulkan',
                    '--use-angle=vulkan',
                  ],
                },
              }),
              instances: [{ browser: 'chromium' }],
            },
          },
        },
      ],
    },
  });
}
