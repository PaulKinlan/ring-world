// Test worker: reports through obs over the port it is given, then fails in two ways.
import { initObs, installWorkerErrorHooks, obs } from '../index.ts';

self.onmessage = (ev: MessageEvent<{ port: MessagePort }>) => {
  initObs({ thread: 'gen3', port: ev.data.port, dev: false });
  installWorkerErrorHooks();
  obs.event('worker.ready');
  Promise.reject(new Error('rejected in worker'));
  setTimeout(() => {
    throw new RangeError('thrown in worker');
  }, 0);
};
