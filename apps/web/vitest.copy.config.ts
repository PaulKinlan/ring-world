import { resolve } from 'node:path';
import { browserTest } from '@arcward/testkit';
import { models } from './dev/models.ts';
import { surfaces } from './dev/surfaces.ts';

const repo = resolve(import.meta.dirname, '../..');

// Not cross-origin isolated: the same browser tests, with snapshots copied over ports.
const config = browserTest({ isolated: false, nodeInclude: [] });
export default {
  ...config,
  plugins: [...(config.plugins ?? []), surfaces(repo), models(repo)],
};
