import type { RingFaultId, RingFaultKind, RingKey } from '@arcward/core';
import type { Env } from '../env.ts';
import { readRingRepairs, recordRingRepairWork, type SnapshotCatalog } from './store.ts';

export interface StreamArgs {
  catalog: SnapshotCatalog;
  since: number;
  once: boolean;
}

export interface RingRepairCompletionNotice {
  readonly seq: number;
  readonly ringKey: RingKey;
  readonly faultId: RingFaultId;
  readonly faultKind: RingFaultKind;
  readonly completedAt: number;
  readonly repaired: readonly RingFaultId[];
}

export type WorkArgs =
  Parameters<typeof recordRingRepairWork> extends [D1Database, ...infer Rest] ? Rest : never;

interface Progress {
  ringKey: RingKey;
  faultId: RingFaultId;
  workDone: number;
  workNeeded: number;
}
type Update = Progress | RingRepairCompletionNotice;
type Sink = (update: Update) => void;
const MAX_SUBSCRIBERS = 128;
const STREAM_LIFETIME_MS = 5 * 60_000;
const encoder = new TextEncoder();
function frame(event: string, data: unknown, id?: number) {
  return encoder.encode(
    `${id === undefined ? '' : `id: ${id}\n`}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
  );
}

/** Only callable through the private binding. The edge passes validated, authorized
 * work arguments, never the original POST. D1 stays authoritative on restart. */
export class RingRepairsDO {
  private readonly db: D1Database;
  private readonly sinks = new Set<Sink>();

  constructor(_state: unknown, env: Env) {
    this.db = env.WORLD_DB ?? env.OBS_DB;
  }

  get subscriberCount() {
    return this.sinks.size;
  }

  publish(update: Update) {
    for (const sink of this.sinks) sink(update);
  }

  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === '/work') {
      const args = (await request.json()) as WorkArgs;
      const result = await recordRingRepairWork(this.db, ...args);
      if (result.ok && result.workAdded > 0) {
        if (result.justCompleted && result.notice) this.publish(result.notice);
        else if (!result.completed) {
          const { faultId, workDone, workNeeded } = result;
          this.publish({ ringKey: args[0], faultId, workDone, workNeeded });
        }
      }
      return Response.json(result);
    }
    if (path !== '/events') return new Response(null, { status: 404 });
    const { catalog, since, once } = (await request.json()) as StreamArgs;
    // Subscribe before reading D1. Work is monotone: coalesce pending updates
    // per fault and discard late smaller totals, including after completion.
    const pending = new Map<RingFaultId, Update>();
    let deliver: Sink | undefined;
    const sink: Sink = (update) => {
      if (update.ringKey !== catalog.ringKey) return;
      if (deliver) return deliver(update);
      const prev = pending.get(update.faultId);
      if (!prev || 'seq' in update || (!('seq' in prev) && prev.workDone < update.workDone))
        pending.set(update.faultId, update);
    };
    let expiry: ReturnType<typeof setTimeout> | undefined;
    let closeStream: (() => void) | undefined;
    const stop = () => {
      this.sinks.delete(sink);
      if (expiry !== undefined) clearTimeout(expiry);
      request.signal.removeEventListener('abort', disconnect);
    };
    const disconnect = () => {
      stop();
      closeStream?.();
    };
    if (!once && !request.signal.aborted) {
      // Reserve synchronously so concurrent snapshot reads count towards the cap.
      if (this.sinks.size >= MAX_SUBSCRIBERS) {
        return new Response(null, {
          status: 503,
          headers: { 'Retry-After': '30', 'Cache-Control': 'no-store' },
        });
      }
      this.sinks.add(sink);
      expiry = setTimeout(disconnect, STREAM_LIFETIME_MS);
      request.signal.addEventListener('abort', disconnect, { once: true });
    }
    try {
      const snapshot = await readRingRepairs(this.db, catalog, since);
      const { notices } = snapshot;
      // A completion can land between the totals and notice reads. Fold it into
      // the snapshot too, so a reconnect with that cursor never sees stale totals.
      const recent = new Map(notices.map((n) => [n.faultId, n]));
      const done = new Set([...snapshot.repaired, ...recent.keys()]);
      const repaired = [...done].sort();
      const latestSeq = Math.max(snapshot.latestSeq, notices.at(-1)?.seq ?? 0);
      const faults = snapshot.faults.map((f) => {
        const notice = recent.get(f.id);
        return notice && !f.completed
          ? { ...f, workDone: f.workNeeded, completed: true, completedAt: notice.completedAt }
          : f;
      });
      const subscribed = this.sinks.has(sink);
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            frame('snapshot', { ringKey: catalog.ringKey, repaired, faults, latestSeq }, latestSeq),
          );
          for (const notice of notices)
            controller.enqueue(frame('repairComplete', { ...notice, repaired }, notice.seq));
          if (!subscribed) {
            controller.close();
            return;
          }
          closeStream = () => controller.close();
          const totals = new Map(faults.map((f) => [f.id, f.workDone]));
          const delivered = new Set(recent.keys());
          deliver = (update) => {
            if (delivered.has(update.faultId)) return;
            try {
              // Force a slow reader to reconnect and get a fresh D1 snapshot.
              if ((controller.desiredSize ?? 0) < -64) {
                disconnect();
                return;
              }
              if ('seq' in update) {
                if (update.seq <= since && update.seq <= latestSeq) return;
                delivered.add(update.faultId);
                for (const id of update.repaired) done.add(id);
                controller.enqueue(
                  frame('repairComplete', { ...update, repaired: [...done].sort() }, update.seq),
                );
              } else if (
                !done.has(update.faultId) &&
                update.workDone > (totals.get(update.faultId) ?? 0)
              ) {
                totals.set(update.faultId, update.workDone);
                controller.enqueue(frame('repairProgress', update));
              }
            } catch {
              stop();
            }
          };
          for (const update of pending.values()) deliver(update);
          pending.clear();
        },
        cancel: stop,
      });
      return new Response(stream, {
        headers: {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    } catch (err) {
      stop();
      throw err;
    }
  }
}
