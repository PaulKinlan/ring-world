import { describe, expect, it, vi } from 'vitest';
import { traceGpu } from './probe.ts';

const secret = 'PRIVATE device/model';
function fixture() {
  const lines: string[] = [];
  const configure = vi.fn();
  const canvas = { getContext: vi.fn(() => ({ configure })) } as unknown as OffscreenCanvas;
  const device = {
    features: new Set(),
    limits: {},
    destroy: vi.fn(),
    lost: new Promise(() => {}),
    pushErrorScope: vi.fn(),
    popErrorScope: vi.fn(async () => null),
  };
  const adapter = {
    info: { description: secret, vendor: secret, isFallbackAdapter: true },
    features: new Set(['shader-f16', secret]),
    limits: { maxTextureArrayLayers: 2048 },
    requestDevice: vi.fn(async () => device),
  };
  const gpu = {
    requestAdapter: vi.fn(async () => adapter),
    getPreferredCanvasFormat: () => 'bgra8unorm',
  };
  const run = async () => {
    await traceGpu(gpu as unknown as GPU, canvas, (line) => lines.push(line));
    expect(lines.join('\n')).not.toContain(secret);
    expect(gpu.requestAdapter.mock.calls).toEqual([
      [{ powerPreference: 'high-performance' }],
      [],
      [{ powerPreference: 'low-power' }],
      [{ forceFallbackAdapter: true }],
    ]);
    return lines.join('\n');
  };
  return { run, gpu, adapter, device, canvas, configure };
}

describe('local worker GPU trace', () => {
  it('distinguishes missing worker API from adapter null and rejection', async () => {
    const report = vi.fn();
    await traceGpu(undefined, {} as OffscreenCanvas, report);
    expect(report).toHaveBeenCalledWith('worker.gpu: absent');
    const a = fixture();
    a.gpu.requestAdapter.mockResolvedValueOnce(null as never);
    expect(await a.run()).toContain('adapter: null');
    const b = fixture();
    b.gpu.requestAdapter.mockRejectedValueOnce(new Error(secret));
    expect(await b.run()).toContain('adapter: rejected');
    expect(b.adapter.requestDevice).not.toHaveBeenCalled();
  });
  it('keeps comparison failures separate and does not start a device on a control adapter', async () => {
    const a = fixture();
    a.gpu.requestAdapter
      .mockResolvedValueOnce(null as never)
      .mockResolvedValueOnce(null as never)
      .mockRejectedValueOnce(new DOMException(secret, 'OperationError'));
    const trace = await a.run();
    expect(trace).toContain('default: null');
    expect(trace).toContain('low-power: rejected (OperationError)');
    expect(trace).toContain('forceFallbackAdapter=true: ok info=true fallback=true');
    expect(trace).toContain('shader-f16');
    expect(a.adapter.requestDevice).not.toHaveBeenCalled();
  });
  it('records failed feature/limit retries, not a missing adapter', async () => {
    const a = fixture();
    a.adapter.requestDevice.mockRejectedValue(new Error(secret));
    const trace = await a.run();
    expect(trace).toContain('fallback=true');
    expect(trace).toContain('shader-f16');
    expect(trace.match(/device: rejected/g)).toHaveLength(4);
    expect(trace).not.toContain('context:');
    const b = fixture();
    b.adapter.requestDevice.mockResolvedValueOnce(null as never);
    expect(await b.run()).toContain('device: null');
  });
  it('separates missing context, configure exception and validation error', async () => {
    const a = fixture();
    vi.mocked(a.canvas.getContext).mockReturnValueOnce(null);
    expect(await a.run()).toContain('context: null');
    const b = fixture();
    b.configure.mockImplementation(() => {
      throw new Error(secret);
    });
    expect(await b.run()).toContain('configure: threw');
    const c = fixture();
    c.device.popErrorScope.mockResolvedValue({ message: secret } as never);
    expect(await c.run()).toContain('configure: validation error');
  });
  it('reports loss without copying driver text', async () => {
    const a = fixture();
    a.device.lost = Promise.resolve({ reason: 'unknown', message: secret });
    expect(await a.run()).toContain('device: lost');
  });
  it('uses the actual device retry ladder and cleans up after configure', async () => {
    const a = fixture();
    a.adapter.requestDevice.mockRejectedValueOnce(new Error(secret));
    expect(await a.run()).toContain('configure: ok');
    expect(a.adapter.requestDevice).toHaveBeenCalledTimes(2);
    expect(a.device.destroy).toHaveBeenCalledOnce();
  });
});
