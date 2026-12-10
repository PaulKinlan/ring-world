import { browserTest } from '@arcward/testkit';

// Node tests (*.test.ts) and Chromium tests (*.browser.test.ts, software WebGPU when there is no GPU).
const base = browserTest({ nodeIsolate: false });
const projects = base.test?.projects?.map((proj) => {
  if (
    proj &&
    typeof proj === 'object' &&
    'test' in proj &&
    proj.test &&
    typeof proj.test === 'object' &&
    'name' in proj.test &&
    proj.test.name === 'node'
  ) {
    return {
      ...proj,
      test: {
        ...proj.test,
        setupFiles: ['./src/test-setup.node.ts'],
      },
    };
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
