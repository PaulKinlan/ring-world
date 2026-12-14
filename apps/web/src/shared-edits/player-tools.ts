// Per-game rendezvous: feature imports may finish in either order. Only the live
// player command paths submit; projection of the overlay never calls those paths.
import type { SharedEditsClient } from './client.ts';
import type { SharedEditOpInput, SharedEditOverlayEntry } from './types.ts';

type Listener = (ops: readonly SharedEditOverlayEntry[], ring: string) => void;
class PlayerEdits {
  client?: SharedEditsClient;
  private readonly listeners = new Set<Listener>();
  private scheduled = false;

  // A region read can deliver hundreds of deltas synchronously. Project once,
  // in server order (not chunk arrival order), with pending commands on top.
  refresh(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      const client = this.client;
      if (!client || !this.listeners.size) return;
      const { sharedMode, ringKey } = client.status();
      if (!sharedMode) return;
      const ops = client.activeOps().sort((a, b) => (a.seq ?? Infinity) - (b.seq ?? Infinity));
      for (const listener of this.listeners) listener(ops, ringKey);
    });
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    this.refresh();
    return () => this.listeners.delete(listener);
  }

  submit(ring: string, input: SharedEditOpInput): SharedEditOverlayEntry | null {
    const client = this.client;
    if (!client?.isNetworkEnabled() || client.status().ringKey !== ring) return null;
    const result = client.submitEdit({ ...input, clientOpId: crypto.randomUUID() });
    if (!result.ok) return null;
    void client.flushQueue();
    return result.entry;
  }
}
const games = new WeakMap<object, PlayerEdits>();
export function playerEdits(app: object): PlayerEdits {
  let edits = games.get(app);
  if (!edits) {
    edits = new PlayerEdits();
    games.set(app, edits);
  }
  return edits;
}
