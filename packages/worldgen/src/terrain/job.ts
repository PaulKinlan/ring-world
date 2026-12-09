// Job handler for `genTile`, auto-discovered by src/worker.ts via import.meta.glob('./**/job.ts').
import type { GenJob, GenResult } from '@arcward/core';
import type { JobOutput } from '@arcward/transport';
import type { RingContext } from '../context/ring-context.ts';
import '../generators/registry.ts';
import type { WorldgenJobHandler } from '../worker.ts';
import { generateTile } from './tile.ts';

type TileJob = Extract<GenJob, { kind: 'genTile' }>;
type TileResult = Extract<GenResult, { kind: 'tile' }>;

export const jobHandler: WorldgenJobHandler<TileJob, TileResult> = {
  kind: 'genTile',
  handle(ctx: RingContext, job: TileJob): JobOutput<TileResult> {
    const data = generateTile(ctx, (job as TileJob | null | undefined)?.key as TileJob['key']);
    return {
      result: { kind: 'tile', data },
      transfer: [
        data.heights.buffer,
        data.material.buffer,
        ...(data.waterSurface ? [data.waterSurface.buffer] : []),
        ...(data.waterFlow ? [data.waterFlow.buffer] : []),
        ...(data.waterKind ? [data.waterKind.buffer] : []),
      ],
    };
  },
};
