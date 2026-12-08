import { browserTest } from '@arcward/testkit';

// `pnpm bench` (isolated) and `pnpm bench:copy` (not isolated). See src/transport.bench.browser.ts.
export default browserTest({
  include: ['src/**/*.bench.browser.ts'],
  nodeInclude: [],
  isolated: process.env.ARCWARD_ISOLATED !== '0',
});
