import { type BrowserTestOptions, browserTest } from '@arcward/testkit';

export function webBrowserTest(options: BrowserTestOptions) {
  const config = browserTest(options);
  // The layout worker loads QuickJS after the initial crawl. Prebundle its imports
  // so Vite doesn't reload the running Chromium suite when the worker starts.
  return {
    ...config,
    optimizeDeps: {
      ...config.optimizeDeps,
      include: [
        ...(config.optimizeDeps?.include ?? []),
        '@jitl/quickjs-wasmfile-release-sync',
        'quickjs-emscripten-core',
      ],
    },
  };
}
