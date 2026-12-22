// Runs in the sim worker: the atlas finds landmarks through a worldgen worker, not in the tick.
import { setAtlasLookup } from '@arcward/sim';
import { createLandmarkFinder } from './landmark-client.ts';

export function attachSimLandmarks(port: MessagePort): void {
  const finder = createLandmarkFinder(port);
  setAtlasLookup((spec, pos, radiusM, done) => finder.near({ spec, pos, radiusM }, done));
}
