import type { App } from '../../app.ts';
import { getBootHostMeta } from '../../skeleton/flag-helpers.ts';
import { BUILDING_MAX_PARTS, BUILDING_PART_KIND_ID, type BuildingPartRecord } from '../types.ts';
import { type BuildingBridgeState, isFinitePos } from './helpers.ts';

/** The App's sim worker owns the binding and clears its previous snapshot before rebinding. */
export function attachSidekickParts(
  app: App,
  state: BuildingBridgeState,
  render: () => void,
): (() => void) | undefined {
  const worker = getBootHostMeta(app)?.getSimWorker?.();
  if (!worker) return;
  const receive = ({ data }: MessageEvent) => {
    if (
      data?.type !== '__arcwardSidekickParts' ||
      data.v !== 1 ||
      state.stopped ||
      !state.currentKey ||
      data.ringKey !== state.currentKey ||
      typeof data.ownerId !== 'string' ||
      !data.ownerId ||
      typeof data.sidekick !== 'string' ||
      !data.sidekick
    )
      return;
    const parts: readonly BuildingPartRecord[] = data.parts;
    const prefix = `agent:sidekick:${data.ownerId}:`;
    if (
      !Array.isArray(parts) ||
      parts.length > BUILDING_MAX_PARTS ||
      !parts.every(
        (part: BuildingPartRecord) =>
          part?.authorKind === 'agent' &&
          typeof part.author === 'string' &&
          part.author.startsWith(prefix) &&
          Object.hasOwn(BUILDING_PART_KIND_ID, part.kind) &&
          isFinitePos(part.pos) &&
          Number.isFinite(part.yawRad) &&
          Number.isFinite(part.scaleX) &&
          Number.isFinite(part.scaleY) &&
          Number.isFinite(part.scaleZ),
      )
    )
      return;
    state.sidekickParts = parts;
    render();
  };
  worker.addEventListener('message', receive);
  return () => {
    worker.removeEventListener('message', receive);
    state.sidekickParts = [];
  };
}
