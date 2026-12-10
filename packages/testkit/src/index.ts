// @arcward/testkit: shared test set-up. Imported only from vitest.config.ts files and tests.
export {
  BROWSER_CONNECT_TIMEOUT_MS,
  BROWSER_MAX_WORKERS,
  type BrowserTestOptions,
  browserTest,
  CI_BROWSER_MAX_WORKERS,
  defaultBrowserMaxWorkers,
  ISOLATION_HEADERS,
  TEST_TIMEOUT_MS,
  webgpuLaunchArgs,
  webgpuLaunchOptions,
} from './browser.ts';
export {
  type AcquireSlotOptions,
  acquireBrowserSlot,
  CI_BROWSER_SLOTS,
  DEFAULT_BROWSER_SLOTS,
  defaultBrowserSlots,
  defaultSlotDir,
  isCiEnv,
  isPidAlive,
  MAX_BROWSER_SLOTS,
  type SlotLease,
} from './browser-slots.ts';
export {
  acquireProcessBrowserSlot,
  BROWSER_LAUNCH_MAX_ATTEMPTS,
  BROWSER_LAUNCH_TIMEOUT_MS,
  BROWSER_OPEN_PAGE_TIMEOUT_MS,
  BROWSER_PROBE_TIMEOUT_MS,
  isRetryableLaunchError,
  type LaunchWithRetryOptions,
  launchChromiumWithRetry,
  probeBrowserReady,
  type ResilientPlaywrightOptions,
  resilientPlaywright,
} from './provider.ts';
