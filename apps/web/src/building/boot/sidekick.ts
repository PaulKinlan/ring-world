import type { App } from '../../app.ts';
import { subscribeSidekick } from '../../flags/sidekick.ts';
import { BUILDING_MAX_PARTS, BUILDING_PART_KIND_ID, type BuildingPartRecord } from '../types.ts';
import { type BuildingBridgeState, isFinitePos } from './helpers.ts';

/** Receive geometry only from this App's bound sim worker, never from command or UI events. */
export function attachSidekickParts(
  app: App,
  state: BuildingBridgeState,
  render: () => void,
): () => void {
  let detach: (() => void) | undefined;
  const unsubscribe = subscribeSidekick(app, (session) => {
    detach?.();
    detach = undefined;
    if (state.sidekickParts.length) {
      state.sidekickParts = [];
      render();
    }
    if (!session?.simWorker || !session.controller.ownerId || !session.controller.sidekick) return;
    const { simWorker, controller } = session;
    const receive = ({ data }: MessageEvent) => {
      if (
        data?.type !== '__arcwardSidekickParts' ||
        data.v !== 1 ||
        state.stopped ||
        !state.currentKey ||
        data.ringKey !== state.currentKey ||
        data.ownerId !== controller.ownerId ||
        data.sidekick !== controller.sidekick
      )
        return;
      const parts: readonly BuildingPartRecord[] = data.parts;
      if (
        !Array.isArray(parts) ||
        parts.length > BUILDING_MAX_PARTS ||
        !parts.every(
          (part) =>
            part &&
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
    simWorker.addEventListener('message', receive);
    detach = () => simWorker.removeEventListener('message', receive);
  });
  return () => {
    unsubscribe();
    detach?.();
    state.sidekickParts = [];
  };
}
