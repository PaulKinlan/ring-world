import type { World } from '../core/types.ts';
import type { DiggingSimPortPayload } from '../core/worker-sideband.ts';
import type { DigEditEntry } from './edit-log.ts';
import { drainDirtyChunks, getDiggingState } from './state.ts';

/** A ring-local cursor over the sim's bounded undo history. Only strokes cross the
 * port, never chunk snapshots. Rollback replaces the suffix starting at the first
 * removed stroke, including any surviving strokes replayed by the sim. */
export class DiggingWorkerRelay {
  private previous: readonly DigEditEntry[] = [];
  private offset = 0;
  private revision = 0;
  private command = 0;

  sync(world: World, port: MessagePort, ringKey: string, main?: DiggingSimPortPayload): void {
    const dirty = drainDirtyChunks(world);
    if (!main && !dirty.length) return;
    const log = getDiggingState(world).log;
    const current = log.entries;
    const reset = main?.type === 'clear' || (main?.type === 'restore' && !main.prepend);
    if (reset) this.revision = main.revision ?? 0;
    const skipped = log.evictedCount - this.offset;
    this.offset = log.evictedCount;
    let common = 0;
    while (common < current.length && current[common] === this.previous[common + skipped]) common++;
    this.previous = current;
    if (main) {
      this.command = main.command ?? 0;
      // A local edit crossed an in-flight sim patch: the optimistic main copy
      // skipped that patch. Reconcile the whole retained window once in FIFO order.
      if (main.revision === undefined || main.revision === this.revision || reset) return;
      common = 0;
    }
    port.postMessage({
      type: 'digPatch',
      ringKey,
      command: this.command,
      revision: ++this.revision,
      keep: this.offset + common,
      ops: current.slice(common).map((entry) => entry.op),
    });
  }
}
