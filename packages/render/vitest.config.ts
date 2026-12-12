import { browserTest } from '@arcward/testkit';
import { resolveRenderBrowserParallelism } from './src/testing/browser-host.ts';

// Node tests (*.test.ts) and Chromium tests (*.browser.test.ts, software WebGPU when there is no GPU).
const base = browserTest({ nodeIsolate: false });
const projects = base.test?.projects?.map((proj) => {
  if (
    proj &&
    typeof proj === 'object' &&
    'test' in proj &&
    proj.test &&
    typeof proj.test === 'object'
  ) {
    if ('name' in proj.test && proj.test.name === 'node') {
      return {
        ...proj,
        test: {
          ...proj.test,
          setupFiles: ['./src/test-setup.node.ts'],
        },
      };
    }
    if ('name' in proj.test && proj.test.name === 'chromium-isolated') {
      const currentWorkers =
        'maxWorkers' in proj.test && typeof proj.test.maxWorkers === 'number'
          ? proj.test.maxWorkers
          : 4;
      const { maxWorkers, fileParallelism } = resolveRenderBrowserParallelism({
        defaultMaxWorkers: currentWorkers,
      });
      return {
        ...proj,
        test: {
          ...proj.test,
          maxWorkers,
          fileParallelism,
        },
      };
    }
  }
  return proj;
});

export default {
  ...base,
  test: {
    ...base.test,
    ...(projects ? { projects } : {}),
  },
};
