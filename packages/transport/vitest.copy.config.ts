import { browserTest } from '@arcward/testkit';

// Not cross-origin isolated: the same browser tests, with snapshots copied over ports.
export default browserTest({ isolated: false, nodeInclude: [] });
