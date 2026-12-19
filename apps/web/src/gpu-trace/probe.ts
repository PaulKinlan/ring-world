import { buildFeatureRequestAttempts, CanvasOutput, gpuRequests } from '@arcward/render';
import { prewarmGpuAdapter } from '../workers/render-prewarm.ts';

type Report = (line: string) => void;

// Never forward identity, arbitrary feature strings, exception or loss messages.
function describeAdapter(label: string, adapter: GPUAdapter, report: Report): void {
  const { features, limits, info } = adapter;
  const fallback =
    (adapter as { isFallbackAdapter?: boolean }).isFallbackAdapter ?? info?.isFallbackAdapter;
  const layers = limits.maxTextureArrayLayers;
  report(
    `${label}: ok info=${!!info} fallback=${typeof fallback === 'boolean' ? fallback : 'unknown'} layers=${layers >= 2048 ? '2048+' : layers > 256 ? '257–2047' : '≤256'}`,
  );
  report(
    `supported request features: ${buildFeatureRequestAttempts(features)[0]?.join(',') || 'none'}`,
  );
}

function rejection(error: unknown): string {
  const name = error instanceof Error ? error.name : '';
  return [
    'TypeError',
    'OperationError',
    'SecurityError',
    'NotSupportedError',
    'AbortError',
    'NotAllowedError',
  ].includes(name)
    ? `rejected (${name})`
    : 'rejected (other)';
}

// Controls run only after the real request and its prewarm have finished.
// Never pass these adapters into device negotiation or the game.
async function compareAdapters(gpu: GPU, report: Report): Promise<void> {
  const controls = [
    ['default', () => gpu.requestAdapter()],
    ['low-power', () => gpu.requestAdapter({ powerPreference: 'low-power' })],
    ['forceFallbackAdapter=true', () => gpu.requestAdapter({ forceFallbackAdapter: true })],
  ] as const;
  for (const [label, request] of controls) {
    report(`${label}: requesting`);
    let adapter: GPUAdapter | null;
    try {
      adapter = await request();
    } catch (error) {
      report(`${label}: ${rejection(error)}`);
      continue;
    }
    if (!adapter) report(`${label}: null`);
    else {
      try {
        describeAdapter(label, adapter, report);
      } catch {
        report(`${label}: ok metadata unavailable`);
      }
    }
  }
}

function traceDevice(adapter: GPUAdapter, report: Report): Promise<GPUDevice> {
  return gpuRequests.device({
    features: adapter.features,
    limits: adapter.limits,
    async requestDevice(desc = {}) {
      report(
        `device: requesting ${Array.from(desc.requiredFeatures ?? []).join(',') || 'none'} layers=${desc.requiredLimits ? 'raised' : 'default'}`,
      );
      try {
        const device = await adapter.requestDevice(desc);
        report(device ? 'device: ok' : 'device: null');
        return device;
      } catch (error) {
        report(`device: ${rejection(error)}`);
        throw error;
      }
    },
  });
}

/** Exercise the real prewarm, negotiation and standard canvas setup without booting the game. */
export async function traceGpu(
  gpu: GPU | undefined,
  canvas: OffscreenCanvas,
  report: Report,
): Promise<void> {
  if (!gpu) return report('worker.gpu: absent');
  report('worker.gpu: present');
  report('adapter: requesting high-performance (fallback not forced)');
  const restore = prewarmGpuAdapter(gpu);
  let stage = 'adapter';
  let device: GPUDevice | undefined;
  let lost = false;
  try {
    const adapter = await gpuRequests.adapter(gpu);
    if (!adapter) return report('adapter: null');
    stage = 'adapter metadata';
    describeAdapter('adapter', adapter, report);
    stage = 'device negotiation';
    device = await traceDevice(adapter, report);
    void device.lost.then(() => {
      if (device) {
        lost = true;
        report('device: lost');
      }
    });
    stage = 'format';
    const format = gpu.getPreferredCanvasFormat();
    stage = 'context';
    if (!canvas.getContext('webgpu')) return report('context: null');
    report('context: ok');
    stage = 'configure';
    report('configure: checking validation');
    device.pushErrorScope('validation');
    let validation: GPUError | null;
    try {
      new CanvasOutput(canvas, device, format, false);
    } finally {
      validation = await device.popErrorScope();
    }
    if (validation) report('configure: validation error');
    else if (!lost) report('configure: ok');
  } catch (error) {
    report(stage === 'adapter' ? `adapter: ${rejection(error)}` : `${stage}: threw`);
  } finally {
    restore();
    const active = device;
    device = undefined;
    active?.destroy();
    await compareAdapters(gpu, report);
  }
}
