import { readdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { type AcquireCheckSlotOptions, acquireCheckSlot } from './check-slots.ts';

/**
 * Cross-worktree admission for package work (#5307), independent of the Phase 2a
 * and testkit concurrency limits. Ordinary runs register a private marker under
 * the gate, then run concurrently. Render holds the gate, drains existing markers
 * and runs alone. Marker release never needs the gate (no circular wait).
 */
export async function withRenderSlot<T>(
  renderOnly: boolean,
  options: Pick<AcquireCheckSlotOptions, 'dir' | 'shouldAbort' | 'waitTimeoutMs' | 'onWait'>,
  run: (workers: NodeJS.ProcessEnv) => Promise<T>,
): Promise<T> {
  // Allow a long drain + full suite, but don't block the host indefinitely
  // on a wedged owner or reused PID. Dead PIDs are reclaimed immediately.
  const acquire = (prefix: string) =>
    acquireCheckSlot({
      // A queued DAG plus a full software-rendered suite can exceed the
      // normal ten-minute Phase 2a slot wait. Still fail closed on timeout.
      waitTimeoutMs: 30 * 60_000,
      ...options,
      prefix,
      slots: 1,
      maxLeaseMs: 60 * 60_000,
    });
  const gate = await acquire('render-gate');
  if (!gate) throw new Error('Missing render gate');
  try {
    if (renderOnly) {
      for (const file of readdirSync(dirname(gate.lockPath))) {
        const marker = /^(render-peer-[a-f0-9]+)-0\.lock$/.exec(file)?.[1];
        if (marker) (await acquire(marker))?.release();
      }
      // The DAG runner's --concurrency=1 serializes packages, not Vitest tabs within one.
      return await run({ ARCWARD_BROWSER_WORKERS: '1' });
    }
    const peer = await acquire(`render-peer-${gate.token}`);
    gate.release();
    try {
      return await run({});
    } finally {
      peer?.release();
    }
  } finally {
    gate.release();
  }
}
