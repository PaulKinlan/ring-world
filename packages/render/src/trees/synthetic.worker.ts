// Synthetic worldgen worker for packages/render/workbench/trees.html.
// Serves `genTile` (from terrain/synthetic.ts), `genPlants`, and `genTreeMesh` over JobPool.
import {
  type GenJob,
  type GenResult,
  isMessage,
  type MainToGen,
  type RingSpec,
  type WorkerScope,
} from '@arcward/core';
import { serveJobs } from '@arcward/transport';
import { debugRing } from '../debug/ring.ts';
import { generateSyntheticTile } from '../terrain/synthetic.ts';
import {
  generateSyntheticPlantTile,
  generateSyntheticTreeMesh,
  type SyntheticForestBiome,
} from './synthetic.ts';

const scope = self as unknown as WorkerScope;
let ring: RingSpec = debugRing();
let biome: SyntheticForestBiome = 'redwold';

function inferBiome(spec: RingSpec): SyntheticForestBiome {
  return spec.ringClass === 'great' ? 'frost' : 'redwold';
}

scope.addEventListener('message', (ev: MessageEvent) => {
  const m = ev.data as unknown;
  if (!isMessage(m)) return;
  if (m.type === 'init') {
    const init = m as MainToGen;
    serveJobs<GenJob, GenResult>(
      init.jobs,
      (job) => {
        if (job.kind === 'genTile') {
          const data = generateSyntheticTile(ring, job.ringKey, job.key);
          return {
            result: { kind: 'tile', data },
            transfer: [data.heights.buffer, data.material.buffer],
          };
        }
        if (job.kind === 'genPlants') {
          const data = generateSyntheticPlantTile(ring, job.ringKey, job.key, biome);
          return {
            result: { kind: 'plants', data },
            transfer: [data.instances.buffer],
          };
        }
        if (job.kind === 'genTreeMesh') {
          const data = generateSyntheticTreeMesh(ring.seed, job.species, job.variant);
          return {
            result: { kind: 'treeMesh', data },
            transfer: [
              data.positions.buffer,
              data.normals.buffer,
              data.attrs.buffer,
              data.indices.buffer,
            ],
          };
        }
        throw new Error(`synthetic trees worker does not serve ${job.kind}`);
      },
      {
        onMessage(msg) {
          if (isMessage(msg) && msg.type === 'setRing') {
            ring = msg.spec;
            biome = inferBiome(msg.spec);
          }
        },
      },
    );
  }
});
