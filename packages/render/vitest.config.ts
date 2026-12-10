import { browserTest } from '@arcward/testkit';

// Node tests (*.test.ts) and Chromium tests (*.browser.test.ts, software WebGPU when there is no GPU).
export default browserTest({ nodeIsolate: false });
