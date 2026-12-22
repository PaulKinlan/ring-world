// Searches that would hold up a frame or a sim tick, answered in a worldgen worker: the landmarks
// near a place (15 to 120 ms in a new sector) and the landing for an arch flight. The page asks
// over its own port, and hands the sim worker's port on so that the sim asks directly.
import type { Feature, RingPos, RingSpec } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import {
  ensureGeneratorForSpec,
  featuresNear,
  needsWorldGeneratorLoad,
  type RingContext,
  ringContext,
} from '@arcward/worldgen';
import { groundUnder, type Landing, planLanding } from './landing.ts';

export interface NearQuery {
  readonly ask: 'near';
  readonly spec: RingSpec;
  readonly pos: RingPos;
  readonly radiusM: number;
}

export interface LandQuery {
  readonly ask: 'land';
  readonly spec: RingSpec;
  readonly from: RingPos;
  readonly target: RingPos;
  readonly distanceM: number;
}

export interface PlannedLanding {
  readonly landing: Landing;
  /** Height of the ground under the place the flight starts from. */
  readonly groundFromM: number;
}

export type LandmarkQuery = NearQuery | LandQuery;
export type LandmarkAnswer = readonly Feature[] | PlannedLanding;

let latest: { readonly key: string; readonly ctx: RingContext } | undefined;

/** Every message carries its own copy of the ring, so the context is kept by key. */
function contextFor(spec: RingSpec): RingContext {
  const key = ringKey(spec);
  if (latest?.key !== key) latest = { key, ctx: ringContext(spec) };
  return latest.ctx;
}

export async function answerLandmarkQuery(q: LandmarkQuery): Promise<LandmarkAnswer> {
  if (needsWorldGeneratorLoad(q.spec)) await ensureGeneratorForSpec(q.spec);
  const ctx = contextFor(q.spec);
  if (q.ask === 'near') return featuresNear(ctx, q.pos, q.radiusM);
  return {
    landing: planLanding(q.spec, ctx, q.target, q.distanceM),
    groundFromM: groundUnder(q.spec, ctx, q.from),
  };
}

/** Answers the queries that arrive on `port`, and on any port handed over through it. */
export function serveLandmarks(port: MessagePort): void {
  port.onmessage = ({ data }: MessageEvent) => {
    if (data?.client instanceof MessagePort) {
      serveLandmarks(data.client);
      return;
    }
    if (typeof data?.id !== 'number' || !data.query) return;
    void answerLandmarkQuery(data.query)
      .catch(() => null)
      .then((answer) => port.postMessage({ id: data.id, answer }));
  };
}
