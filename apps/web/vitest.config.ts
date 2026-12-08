import { browserTest } from '@arcward/testkit';

// Cross-origin isolated: snapshots use SharedArrayBuffer. vitest.copy.config.ts runs the
// browser tests again without isolation (the copy fallback).
const config = browserTest({ nodeInclude: ['src/**/*.test.ts', 'dev/**/*.test.ts'] });
export default { ...config, test: { ...config.test, testTimeout: 30_000, hookTimeout: 60_000 } };
