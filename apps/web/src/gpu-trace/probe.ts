import {
  buildFeatureRequestAttempts,
  CanvasOutput,
  requestGpuAdapter,
  requestGpuDevice,
} from '@arcward/render';
import { prewarmGpuAdapter } from '../workers/render-prewarm.ts';

type Report = (line: string) => void;

// Forward the real descriptors to the native receiver. Never forward identity,
// arbitrary feature strings, browser exceptions or loss messages to the page.
function traceDevice(adapter: GPUAdapter, report: Report): Promise<GPUDevice> {
  const { features, limits, info } = adapter;
  const fallback =
    (adapter as { isFallbackAdapter?: boolean }).isFallbackAdapter ?? info?.isFallbackAdapter;
  const layers = limits.maxTextureArrayLayers;
  report(
    `adapter: ok info=${!!info} fallback=${typeof fallback === 'boolean' ? fallback : 'unknown'} layers=${layers >= 2048 ? '2048+' : layers > 256 ? '257–2047' : '≤256'}`,
  );
  report(
    `supported request features: ${buildFeatureRequestAttempts(features)[0]?.join(',') || 'none'}`,
  );
  return requestGpuDevice({
    features,
    limits,
    async requestDevice(desc = {}) {
      report(
        `device: requesting ${Array.from(desc.requiredFeatures ?? []).join(',') || 'none'} layers=${desc.requiredLimits ? 'raised' : 'default'}`,
      );
      try {
        const device = await adapter.requestDevice(desc);
        report(device ? 'device: ok' : 'device: null');
        return device;
      } catch (error) {
        report('device: rejected');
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
    const adapter = await requestGpuAdapter(gpu);
    if (!adapter) return report('adapter: null');
    stage = 'adapter metadata';
    const pending = traceDevice(adapter, report);
    stage = 'device negotiation';
    device = await pending;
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
  } catch {
    report(stage === 'adapter' ? 'adapter: rejected' : `${stage}: threw`);
  } finally {
    restore();
    const active = device;
    device = undefined;
    active?.destroy();
  }
}
