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

export function browserTest(options: BrowserTestOptions = {}): ViteUserConfig {
  const include = options.include ?? ['src/**/*.browser.test.ts'];
  const isolated = options.isolated ?? true;
  // ARCWARD_CHROMIUM points at a Chromium binary when Playwright's own download is not there.
  const executablePath = process.env.ARCWARD_CHROMIUM;
  return defineConfig({
    server: isolated ? { headers: { ...ISOLATION_HEADERS } } : {},
    test: {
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
                  args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan'],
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
