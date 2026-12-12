// ?flags=overview-plants (follow-up integration for `worldgen-overview-plants`, #593 / #1181):
// Enables living-world forest & biosphere colour cover on the sky arch by signalling the
// render worker to tint overview bands using the ring's deterministic Tree of Life and
// Ecology Grid. Zero main-thread `@arcward/worldgen` import and zero default overhead.
import { defaultWorkers } from '../app.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

/** Canonical flag name matching `OVERVIEW_PLANTS_FLAG` in `@arcward/worldgen`. */
export const OVERVIEW_PLANTS_FLAG = 'overview-plants';

interface RenderWorkerEntry {
  workers: Worker[];
  claimed: boolean;
}

const pendingEntries: RenderWorkerEntry[] = [];

function postToggle(worker: Worker, enabled: boolean): void {
  try {
    worker.postMessage({ __arcwardOverviewPlants: true, enabled });
  } catch {
    // Ignore postMessage failures after worker teardown.
  }
}

const flag: FeatureFlag = {
  name: OVERVIEW_PLANTS_FLAG,
  defaults: { group: 'living-ring', order: 4 },
  task: 'worldgen-overview-plants',
  hub: {
    label: 'Overview Plants',
    milestone: 'm3-living-ring',
    description: 'Living-world forest and biosphere colour cover along the sky arch.',
  },
  turnsOn:
    'Living-world forest and biosphere colour cover on the sky arch (Tree of Life & Ecology)',
  configure(boot) {
    const baseWorkers = boot.workers ?? defaultWorkers;
    const entry: RenderWorkerEntry = { workers: [], claimed: false };
    pendingEntries.push(entry);

    boot.workers = (kind, index) => {
      const worker = baseWorkers(kind, index);
      if (kind === 'render') {
        entry.workers.push(worker);
        postToggle(worker, true);
      }
      return worker;
    };

    return () => {
      const idx = pendingEntries.indexOf(entry);
      if (idx >= 0) pendingEntries.splice(idx, 1);
      if (!entry.claimed) {
        for (const w of entry.workers) postToggle(w, false);
        entry.workers.length = 0;
      }
    };
  },
  apply() {
    const entry = pendingEntries.shift();
    if (!entry) return undefined;
    entry.claimed = true;
    return () => {
      for (const w of entry.workers) postToggle(w, false);
      entry.workers.length = 0;
    };
  },
};

export default flag;
