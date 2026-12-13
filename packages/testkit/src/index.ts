// @arcward/testkit: shared test set-up. Imported only from vitest.config.ts files and tests.

export {
  BROWSER_CONNECT_TIMEOUT_MS,
  BROWSER_MAX_WORKERS,
  BROWSER_WS_ENDPOINT_ENV,
  type BrowserTestOptions,
  browserTest,
  CI_BROWSER_MAX_WORKERS,
  defaultBrowserMaxWorkers,
  ISOLATION_HEADERS,
  type NodeTestOptions,
  nodeTest,
  patchVitestBrowserClientConnectTimeout,
  resolveBrowserWsEndpoint,
  TEST_TIMEOUT_MS,
  webgpuLaunchArgs,
  webgpuLaunchOptions,
} from './browser.ts';
export {
  BROWSER_WORKERS_ENV,
  type BrowserParallelism,
  type BrowserParallelismOptions,
  type BrowserParallelismReason,
  detectLinuxHardwareRenderDevice,
  resolveBrowserParallelism,
} from './browser-parallelism.ts';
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
  ARCWARD_CACHE_DIR_ENV,
  ARCWARD_EPHEMERAL_CACHE_ENV,
  ARCWARD_VITEST_FS_CACHE_ENV,
  resolveArcwardCacheRoot,
  resolveVitestCacheConfig,
} from './cache-dir.ts';
export {
  CI_NODE_MAX_WORKERS,
  DEFAULT_NODE_MAX_WORKERS,
  NODE_WORKERS_ENV,
  type NodeParallelism,
  type NodeParallelismOptions,
  type NodeParallelismReason,
  resolveNodeParallelism,
} from './node-parallelism.ts';
export {
  acquireProcessBrowserSlot,
  BROWSER_CONNECT_ENDPOINT_TIMEOUT_MS,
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
  type SharedBrowserServer,
  type SharedBrowserServerOptions,
  startSharedBrowserServer,
} from './provider.ts';
