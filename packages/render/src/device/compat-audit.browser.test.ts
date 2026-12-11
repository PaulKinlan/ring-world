// render-compat-audit (#4919): the audit harness against real (or software) WebGPU, on
// three stand-in passes, so it stays fast. The full run over every default-on pass is slow
// and its results are in docs/perf/2026-12-compat-audit.md, which says how to repeat it.
import type { RenderPass } from '@arcward/core';
import { PASS_ORDER } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { LazyPassEntry } from '../frame/pass-filter.ts';
import { auditCompatibility, CORE_FEATURE } from './compat-audit.ts';

async function hasCompatAdapter(): Promise<boolean> {
  const opts = { featureLevel: 'compatibility' } as GPURequestAdapterOptions;
  return !!(await navigator.gpu?.requestAdapter(opts));
}

function pass(name: string, init: (device: GPUDevice) => void): LazyPassEntry {
  const make = (): RenderPass => ({
    name,
    order: PASS_ORDER.debug,
    async init(device) {
      init(device);
    },
    setRing() {},
    encode() {},
    destroy() {},
  });
  return { id: name, load: async () => ({ default: make }) };
}

/** A storage buffer read in the vertex stage: fine in full WebGPU, over the default limit (0) in compatibility mode. */
const vertexStorage = pass('vertex-storage', (device) => {
  device.createBindGroupLayout({
    label: 'audit canary',
    entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
    ],
  });
});
const clean = pass('clean', (device) => {
  device.createBindGroupLayout({
    entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } }],
  });
});
const throws = pass('throws', () => {
  throw new Error('no thanks');
});

const entries = [clean, throws, vertexStorage];
const base = { flags: new Set<string>(), ring: debugRing(), entries, frames: 1 };

describe('auditCompatibility', () => {
  it('makes a compatibility device and pins each validation error on its pass', async (t) => {
    if (!(await hasCompatAdapter())) return t.skip();
    const seen: string[] = [];
    const r = await auditCompatibility({ ...base, onRun: (run) => seen.push(run.id) });
    expect(r.mode).toBe('compatibility');
    expect(r.enforced).toBe(true);
    expect(r.deviceFeatures).not.toContain(CORE_FEATURE);
    expect(r.limits.maxStorageBuffersInVertexStage?.[0]).toBe(0);
    expect(r.frame.errors).toEqual([]);
    expect(seen).toEqual(['clean', 'throws', 'vertex-storage']);

    const byId = new Map(r.passes.map((p) => [p.id, p]));
    expect(byId.get('clean')).toMatchObject({ status: 'ok', errors: [], thrown: [] });
    expect(byId.get('throws')).toMatchObject({
      status: 'init-failed',
      thrown: ['init: no thanks'],
    });
    const canary = byId.get('vertex-storage');
    expect(canary?.name).toBe('vertex-storage');
    expect(canary?.errors.length).toBe(1);
    expect(canary?.errors[0]).toContain('maxStorageBuffersInVertexStage');
    console.info('[compat-audit]', JSON.stringify({ adapter: r.adapter, core: r.adapterCore }));
  });

  it('the same passes on a full WebGPU device are clean (the control run)', async (t) => {
    if (!(await hasCompatAdapter())) return t.skip();
    const r = await auditCompatibility({
      ...base,
      mode: 'core',
      only: ['clean', 'vertex-storage'],
    });
    expect(r.enforced).toBe(false);
    expect(r.passes.map((p) => [p.id, p.errors.length])).toEqual([
      ['clean', 0],
      ['vertex-storage', 0],
    ]);
  });

  it('with the adapter’s own limits the limit error goes away, where the adapter has room', async (t) => {
    if (!(await hasCompatAdapter())) return t.skip();
    const r = await auditCompatibility({ ...base, limits: 'adapter', only: ['vertex-storage'] });
    expect(r.enforced).toBe(true);
    const [device, adapter] = r.limits.maxStorageBuffersInVertexStage ?? [0, 0];
    expect(device).toBe(adapter);
    expect(r.passes[0]?.errors.length).toBe(adapter > 0 ? 0 : 1);
  });
});
