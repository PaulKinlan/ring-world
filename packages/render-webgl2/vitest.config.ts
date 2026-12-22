import { browserTest } from '@arcward/testkit';

// Node tests (*.test.ts) and Chromium WebGL2 tests (*.browser.test.ts).
export default browserTest({ nodeIsolate: false });
