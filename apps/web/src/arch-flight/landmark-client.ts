// Asks `landmark-service.ts` from the page or from the sim worker.
import type { Feature } from '@arcward/core';
import type { LandmarkQuery, LandQuery, NearQuery, PlannedLanding } from './landmark-service.ts';

/** `done` gets null when the search failed. It is not called after `stop`. */
export interface LandmarkFinder {
  near(query: Omit<NearQuery, 'ask'>, done: (found: readonly Feature[] | null) => void): void;
  land(query: Omit<LandQuery, 'ask'>, done: (planned: PlannedLanding | null) => void): void;
  stop(): void;
}

export function createLandmarkFinder(port: MessagePort): LandmarkFinder {
  const waiting = new Map<number, (answer: unknown) => void>();
  let lastId = 0;
  port.onmessage = ({ data }: MessageEvent) => {
    const done = waiting.get(data?.id);
    waiting.delete(data?.id);
    done?.(data.answer);
  };
  const ask = (query: LandmarkQuery, done: (answer: unknown) => void): void => {
    waiting.set(++lastId, done);
    port.postMessage({ id: lastId, query });
  };
  return {
    near: (q, done) => ask({ ask: 'near', ...q }, (a) => done(a as readonly Feature[] | null)),
    land: (q, done) => ask({ ask: 'land', ...q }, (a) => done(a as PlannedLanding | null)),
    stop() {
      waiting.clear();
      port.onmessage = null;
      port.close();
    },
  };
}
