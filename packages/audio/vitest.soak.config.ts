import { browserTest } from '@arcward/testkit';

// `pnpm soak`: five minutes of wind, counting underruns. Not part of `pnpm test`.
export default browserTest({ include: ['src/**/*.soak.browser.ts'], nodeInclude: [] });
