import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { withRenderSlot } from './render-slot.ts';

it('recovers a stuck gate and peer even when their PIDs still look alive', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'render-stale-'));
  const opts = { dir, waitTimeoutMs: 0 };
  try {
    const stale = JSON.stringify({
      pid: process.pid,
      acquiredAt: Date.now() - 61 * 60_000,
      token: 'old',
    });
    writeFileSync(join(dir, 'render-gate-0.lock'), stale);
    writeFileSync(join(dir, 'render-peer-abcdef-0.lock'), stale);
    expect(await withRenderSlot(true, opts, async () => 'ran')).toBe('ran');
    expect(readdirSync(dir)).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('allows parallel package work but excludes it and other renders during render (#5307)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'render-slot-'));
  const opts = { dir, waitTimeoutMs: 0 };
  const run = async () => 'ran';
  try {
    await withRenderSlot(false, opts, async (env) => {
      expect(env).toEqual({});
      expect(await withRenderSlot(false, opts, run)).toBe('ran');
      await expect(withRenderSlot(true, opts, run)).rejects.toThrow(/Timed out/);
    });
    await expect(
      withRenderSlot(true, opts, async (env) => {
        expect(env).toEqual({ ARCWARD_BROWSER_WORKERS: '1' });
        await expect(withRenderSlot(false, opts, run)).rejects.toThrow(/Timed out/);
        await expect(withRenderSlot(true, opts, run)).rejects.toThrow(/Timed out/);
        throw new Error('render failed');
      }),
    ).rejects.toThrow('render failed');
    // A queued render must drain both active peers before it can start.
    const order: string[] = [];
    let render: Promise<void> | undefined;
    await withRenderSlot(false, opts, async () => {
      await withRenderSlot(false, opts, async () => {
        render = withRenderSlot(true, { dir }, async () => {
          order.push('render');
        });
        await Promise.resolve();
        order.push('first peer');
      });
      order.push('second peer');
    });
    await render;
    expect(order).toEqual(['first peer', 'second peer', 'render']);
    expect(readdirSync(dir)).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
