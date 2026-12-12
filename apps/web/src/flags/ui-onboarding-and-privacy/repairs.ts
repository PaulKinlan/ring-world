import { PROTOCOL_VERSION } from '@arcward/core';
import type { App } from '../../app.ts';

export function createRepairBinding(app: App, isStopped: () => boolean) {
  return {
    repairArtificialSegment(segmentIndex: number) {
      if (
        isStopped() ||
        !Number.isInteger(segmentIndex) ||
        segmentIndex < 0 ||
        segmentIndex >= 24
      ) {
        return;
      }
      app.sim?.send({ v: PROTOCOL_VERSION, type: 'repairArtificialSegment', segmentIndex });
    },
    subscribe() {
      return app.sim?.on('artificialRepairs', (m) => {
        if (isStopped()) return;
        app.render?.send({
          v: PROTOCOL_VERSION,
          type: 'setArtificialRepairs',
          repairedMask: m.repairedMask,
        });
      });
    },
  };
}
