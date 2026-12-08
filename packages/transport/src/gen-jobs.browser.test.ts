// core's worldgen job contract (GenJob, GenResult, GenBroadcast) carried by the real
// JobPool and serveJobs: the two sides of the seam that worldgen and render build on.
import {
  type GenBroadcast,
  type GenJob,
  type GenResult,
  isMessage,
  type OverviewData,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  type TileData,
} from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { JobPool, serveJobs } from './index.ts';

describe('worldgen jobs over the job pool', () => {
  it('carries a tile job, an overview job and a ring broadcast, moving the arrays', async () => {
    const { port1, port2 } = new MessageChannel();
    const seen: string[] = [];
    let sentHeights: Float32Array | undefined;
    const stop = serveJobs<GenJob, GenResult>(
      port2,
      (job) => {
        if (job.kind === 'genTile') {
          const data: TileData = {
            key: job.key,
            ringKey: job.ringKey,
            heights: new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(7),
            material: new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES),
            minH: 7,
            maxH: 7,
          };
          sentHeights = data.heights;
          return {
            result: { kind: 'tile', data },
            transfer: [data.heights.buffer, data.material.buffer],
          };
        }
        const [r0, r1] = job.rows;
        const data: OverviewData = {
          ringKey: job.ringKey,
          width: job.width,
          height: job.height,
          rows: [r0, r1],
          albedo: new Uint8Array(job.width * (r1 - r0) * 4),
          heights: new Float32Array(job.width * (r1 - r0)),
        };
        return {
          result: { kind: 'overview', data },
          transfer: [data.albedo.buffer, data.heights.buffer],
        };
      },
      {
        onMessage(msg) {
          if (isMessage(msg) && msg.type === 'setRing') seen.push(msg.type);
        },
      },
    );
    const pool = new JobPool<GenJob, GenResult>([port1], { maxInFlightPerWorker: 2 });
    const ringKey = 'ring-a';
    const broadcast: GenBroadcast = {
      v: 1,
      type: 'setRing',
      spec: { key: ringKey } as unknown as GenBroadcast['spec'],
    };
    pool.broadcast(broadcast);

    const tile = await pool.submit(
      { kind: 'genTile', ringKey, key: { level: 2, ts: 5, tu: -1 } },
      1,
    ).result;
    expect(tile.kind).toBe('tile');
    if (tile.kind !== 'tile') throw new Error('unreachable');
    expect(tile.data.key).toEqual({ level: 2, ts: 5, tu: -1 });
    expect(tile.data.heights).toHaveLength(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
    expect(tile.data.heights[0]).toBe(7);
    // Transferred, not copied: the sender's array is now empty.
    expect(sentHeights?.length).toBe(0);

    const overview = await pool.submit(
      { kind: 'genOverview', ringKey, width: 16, height: 8, rows: [2, 6] },
      0,
    ).result;
    expect(overview.kind).toBe('overview');
    if (overview.kind !== 'overview') throw new Error('unreachable');
    expect(overview.data.rows).toEqual([2, 6]);
    expect(overview.data.heights).toHaveLength(16 * 4);
    expect(seen).toEqual(['setRing']);

    pool.close();
    stop();
  });
});
