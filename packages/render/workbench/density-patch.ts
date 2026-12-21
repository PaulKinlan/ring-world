import { benchmark } from '../src/density-patch/bench.ts';
import { type Frame, makePath, type Renderer } from '../src/density-patch/gpu.ts';
import { enabled } from '../src/density-patch/patch.ts';
import type { View } from '../src/density-patch/scene.ts';

const query = new URLSearchParams(location.search);
const tier = query.get('tier');
const height = tier === 'hero' ? 1440 : tier === 'laptop' ? 1080 : 450;
const width = (height * 16) / 9;
const output = document.querySelector('output') as HTMLOutputElement;
const info = document.querySelector('pre') as HTMLPreElement;
const form = document.querySelector('form') as HTMLFormElement;
const button = document.querySelector('button') as HTMLButtonElement;
const comparison = document.querySelector('#comparison') as HTMLElement;
function frame(): Frame {
  const view = (document.querySelector('#view') as HTMLSelectElement).value as View;
  return {
    view,
    mode: (document.querySelector('#mode') as HTMLSelectElement).selectedIndex,
    cut: (document.querySelector('#cut') as HTMLInputElement).checked,
    step: view === 'far' ? 2 : 1,
    pan: Number((document.querySelector('#pan') as HTMLInputElement).value),
  };
}
function canvas(id: string) {
  const c = document.querySelector(`#${id}`) as HTMLCanvasElement;
  c.width = width;
  c.height = height;
  return c;
}
function fallback(reason: unknown) {
  comparison.hidden = true;
  const old = canvas('mesh');
  const fresh = old.cloneNode(false) as HTMLCanvasElement;
  old.replaceWith(fresh);
  button.disabled = true;
  (document.querySelector('#mode') as HTMLSelectElement).disabled = true;
  output.value = `Mesh only (CPU preview, no shadow or depth diagnostics): ${reason}`;
  void import('../src/density-patch/fallback.ts').then(({ meshPreview }) => {
    const ctx = fresh.getContext('2d');
    if (ctx) {
      form.oninput = () => meshPreview(ctx, frame());
      meshPreview(ctx, frame());
    }
  });
}
async function start(meshReason?: string): Promise<void> {
  const adapter = await navigator.gpu?.requestAdapter();
  if (!adapter) throw Error('No WebGPU adapter');
  const device = await adapter.requestDevice({
    requiredFeatures: adapter.features.has('timestamp-query') ? ['timestamp-query'] : [],
  });
  const { architecture, vendor, description, isFallbackAdapter } = adapter.info;
  const { maxBufferSize, maxTextureDimension2D, maxVertexAttributes, maxVertexBufferArrayStride } =
    adapter.limits;
  const metadata = {
    architecture,
    vendor,
    description,
    isFallbackAdapter,
    width,
    height,
    features: Array.from(adapter.features),
    maxBufferSize,
    maxTextureDimension2D,
    maxVertexAttributes,
    maxVertexBufferArrayStride,
  };
  const paths: Renderer[] = [];
  const cold: Awaited<ReturnType<Renderer['draw']>>[] = [];
  let status = meshReason ?? 'Mesh only · add ?flags=density-patch to compare';
  for (const path of ['mesh', 'splat'] as const) {
    if (path === 'splat' && (meshReason || !enabled(location.search))) break;
    device.pushErrorScope('out-of-memory');
    device.pushErrorScope('validation');
    try {
      const renderer = makePath(device, canvas(path), path);
      const first = await renderer.draw(frame());
      const validation = await device.popErrorScope();
      const oom = await device.popErrorScope();
      if (validation || oom) throw Error(validation?.message ?? oom?.message);
      paths.push(renderer);
      cold.push(first);
      if (path === 'splat') {
        comparison.hidden = false;
        status = 'Paired · same field, camera and light';
      }
    } catch (e) {
      device.destroy();
      if (path === 'mesh') throw e;
      return start(`Mesh only: ${e}`);
    }
  }
  void device.lost.then((reason) => fallback(reason.message));
  info.textContent = JSON.stringify({ metadata, cold }, null, 2);
  let drawing = false;
  let pending = false;
  async function render() {
    pending = true;
    if (drawing) return;
    drawing = true;
    output.value = 'Rendering…';
    while (pending) {
      pending = false;
      const f = frame();
      for (const path of paths) await path.draw(f);
    }
    output.value = status;
    drawing = false;
  }
  form.oninput = () => void render();
  output.value = status;
  button.disabled = paths.length !== 2;
  button.onclick = async () => {
    if (drawing) return;
    for (const el of form.querySelectorAll<
      HTMLInputElement | HTMLSelectElement | HTMLButtonElement
    >('input,select,button'))
      el.disabled = true;
    try {
      const results = await benchmark(paths, (i) => {
        output.value = `Frame ${i}/300`;
      });
      info.textContent = JSON.stringify({ metadata, cold, results }, null, 2);
      await render();
    } catch (e) {
      output.value = String(e);
    } finally {
      for (const el of form.querySelectorAll<
        HTMLInputElement | HTMLSelectElement | HTMLButtonElement
      >('input,select,button'))
        el.disabled = false;
    }
  };
}
start().catch(fallback);
