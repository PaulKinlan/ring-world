import { browserTest } from '@arcward/testkit';

// Cross-origin isolated: snapshots use SharedArrayBuffer. See vitest.copy.config.ts for the fallback.
export default browserTest({ nodeIsolate: false });
