import type {
  ResolvedSidekickRef,
  SidekickAddress,
  SidekickBuildJobMessage,
  SidekickPlacementReceipt,
} from '@arcward/core';
import type { App } from '../../app.ts';
import type { RefineOptions } from '../refine/index.ts';
import type { StepApplyOutcome } from '../stream/index.ts';

// Separate from the base command planner's increasing positive request ids.
let nextRef = -1;
export function resolveSite(app: App, address: SidekickAddress, signal: AbortSignal) {
  const sim = app.sim;
  if (!sim || signal.aborted) return Promise.resolve([]);
  const id = nextRef--;
  return new Promise<readonly ResolvedSidekickRef[]>((resolve) => {
    const end = AbortSignal.any([signal, AbortSignal.timeout(1500)]);
    const off = sim.on('refsResolved', (m) => {
      if (m.id === id && m.ownerId === address.ownerId && m.sidekick === address.sidekick)
        finish(m.refs);
    });
    const cancel = () => finish([]);
    function finish(refs: readonly ResolvedSidekickRef[]) {
      off();
      end.removeEventListener('abort', cancel);
      resolve(refs);
    }
    end.addEventListener('abort', cancel);
    sim.send({
      v: 1,
      type: 'resolveRefs',
      ...address,
      id,
      refs: ['@target', '@player', '@selected'],
    });
  });
}

export function captureBuild(app: App): RefineOptions['capture'] {
  return (request, signal) =>
    new Promise((resolve, reject) => {
      const render = app.render;
      if (!render || signal.aborted) return reject(Error('No render session'));
      const end = AbortSignal.any([signal, AbortSignal.timeout(3000)]);
      const off = render.on('sidekickBuildCapture', (reply) => {
        if (reply.id !== request.id) return;
        off();
        end.removeEventListener('abort', cancel);
        resolve(reply);
      });
      function cancel() {
        off();
        reject(end.reason);
      }
      end.addEventListener('abort', cancel, { once: true });
      render.send(request);
    });
}

/** One command at a time. Accumulate deltas only from this worker and command. */
export function commit(
  app: App,
  message: SidekickBuildJobMessage,
  key: string,
  signal: AbortSignal,
  progress: (placed: number) => void,
): Promise<StepApplyOutcome> {
  const sim = app.sim;
  if (!sim || signal.aborted) return Promise.resolve({ ok: false, fatal: true });
  const { id, taskId, ownerId, sidekick } = message.job;
  const matches = (m: SidekickBuildJobMessage['job']) =>
    m.id === id && m.taskId === taskId && m.ownerId === ownerId && m.sidekick === sidekick;
  return new Promise((resolve) => {
    const parts: SidekickPlacementReceipt['parts'][number][] = [];
    const removedPartIds: number[] = [];
    let count = 0;
    const end = AbortSignal.any([signal, AbortSignal.timeout(120000)]);
    function finish(result: StepApplyOutcome) {
      off();
      end.removeEventListener('abort', stop);
      resolve(result);
    }
    function stop() {
      finish({ ok: count > 0, partsPlaced: count, fatal: true, reason: 'Build interrupted' });
      sim?.send({ v: 1, type: 'sidekickJobStop', jobId: id, ownerId, sidekick });
    }
    const off = sim.on('sidekickJobState', (m) => {
      if (!matches(m)) return;
      const r = m.receipt;
      if (r && (!matches(r) || r.ringKey !== key)) return;
      if (r) {
        parts.push(...r.parts);
        removedPartIds.push(...r.removedPartIds);
      }
      count = m.partsPlaced;
      progress(count);
      if (m.phase === 'done')
        finish({
          ok: true,
          partsPlaced: count,
          committed: { ...message.job, ringKey: key, parts, removedPartIds },
        });
      else if (m.phase === 'partial' || m.phase === 'failed' || m.phase === 'stopped')
        finish({ ok: false, fatal: true, reason: m.reason ?? m.phase, partsPlaced: count });
    });
    end.addEventListener('abort', stop, { once: true });
    sim.send(message);
  });
}
