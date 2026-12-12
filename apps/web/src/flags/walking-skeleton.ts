// ?flags=copy-snapshots: the copy fallback on a page that could share memory. Snapshots
// are copied over message ports instead of living in SharedArrayBuffers, as on a page
// that is not cross-origin isolated, so the fallback can be checked on any deploy.
import type { FeatureFlag } from '../skeleton/flags.ts';

const flag: FeatureFlag = {
  name: 'copy-snapshots',
  task: 'walking-skeleton',
  hub: {
    label: 'Copy Snapshots',
    milestone: 'm6-beyond-ring',
    description: 'Debug transport mode copying sim snapshots over MessagePort instead of SAB.',
  },
  turnsOn: 'snapshots copied over message ports instead of shared memory',
  configure(opts) {
    opts.sharedMemory = false;
  },
};

export default flag;
