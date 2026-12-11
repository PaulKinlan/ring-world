// Spinning WebGPU quad workbench for `ui-world-screen-surface` (#4897, design 44).
// Shows one live interactive 512x384 HTML element as a texture on a rotating 3D quad when Chrome
// has HTML-in-canvas enabled (`content="drawable"` + `drawElementImageToTexture` / fallback), and
// opens the plain-panel fallback showing the exact same HTML element cleanly elsewhere.
import { createWorldScreen, probeWorldScreenSupport, type WorldScreenHandle } from './index.ts';

const SCREEN_W = 512;
const SCREEN_H = 384;

const QUAD_WGSL = `
struct Uniforms {
  mvp: mat4x4<f32>,
  tint: vec4<f32>,
};
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var screenSampler: sampler;
@group(0) @binding(2) var screenTex: texture_2d<f32>;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs(@location(0) p: vec3<f32>, @location(1) uv: vec2<f32>) -> VsOut {
  var out: VsOut;
  out.pos = u.mvp * vec4<f32>(p, 1.0);
  out.uv = uv;
  return out;
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4<f32> {
  let tex = textureSample(screenTex, screenSampler, in.uv);
  return tex * u.tint;
}
`;

function createCardElement(): {
  root: HTMLElement;
  counterSpan: HTMLElement;
  noteLine: HTMLElement;
  bumpBtn: HTMLButtonElement;
  slider: HTMLInputElement;
} {
  const root = document.createElement('div');
  root.id = 'ws-demo-card';
  root.style.cssText =
    'width:512px;height:384px;padding:24px;box-sizing:border-box;display:flex;flex-direction:column;gap:14px;' +
    'border-radius:18px;border:2px solid #ffc872;background:linear-gradient(155deg,#121a2d 0%,#0b111e 100%);' +
    'color:#f3f6fb;font:16px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;';

  const title = document.createElement('h2');
  title.textContent = 'Arcward World Screen (512×384)';
  title.style.cssText = 'margin:0;font-size:22px;color:#ffc872;letter-spacing:0.01em;';

  const sub = document.createElement('p');
  sub.textContent =
    'Live DOM node rendered onto a spinning 3D WebGPU quad with accessible controls.';
  sub.style.cssText = 'margin:0;font-size:14px;color:#c3ccdc;';

  const row = document.createElement('div');
  row.style.cssText = 'display:flex;align-items:center;gap:12px;';

  const bumpBtn = document.createElement('button');
  bumpBtn.type = 'button';
  bumpBtn.textContent = 'Increment Counter';
  bumpBtn.style.cssText =
    'min-height:42px;padding:8px 16px;border-radius:10px;border:1px solid rgb(255 200 114 / 0.6);' +
    'background:rgb(255 200 114 / 0.22);color:#fff6e6;font:600 15px system-ui,sans-serif;cursor:pointer;';

  const counterSpan = document.createElement('span');
  counterSpan.textContent = 'Clicks: 0';
  counterSpan.style.cssText = 'font:600 16px ui-monospace,Menlo,monospace;color:#86e0a2;';
  row.append(bumpBtn, counterSpan);

  const sliderWrap = document.createElement('label');
  sliderWrap.style.cssText =
    'display:flex;flex-direction:column;gap:6px;font-size:14px;color:#d8e1f0;';
  sliderWrap.textContent = 'Quad brightness';
  const slider = document.createElement('input');
  slider.type = 'range';
  slider.min = '40';
  slider.max = '100';
  slider.value = '100';
  sliderWrap.append(slider);

  const noteLine = document.createElement('div');
  noteLine.textContent = 'Status: initialized';
  noteLine.style.cssText =
    'margin-top:auto;padding:10px 12px;border-radius:8px;background:rgb(255 255 255 / 0.06);' +
    'font:13px ui-monospace,Menlo,monospace;color:#e6eefb;';

  root.append(title, sub, row, sliderWrap, noteLine);
  return { root, counterSpan, noteLine, bumpBtn, slider };
}

function writeFallbackPattern(queue: GPUQueue, texture: GPUTexture, w: number, h: number): void {
  const bytes = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const border = x < 8 || y < 8 || x >= w - 8 || y >= h - 8;
      const checker = ((x >> 5) ^ (y >> 5)) & 1;
      if (border) {
        bytes[idx] = 255;
        bytes[idx + 1] = 200;
        bytes[idx + 2] = 114;
        bytes[idx + 3] = 255;
      } else {
        bytes[idx] = checker ? 22 : 30;
        bytes[idx + 1] = checker ? 32 : 46;
        bytes[idx + 2] = checker ? 54 : 74;
        bytes[idx + 3] = 255;
      }
    }
  }
  queue.writeTexture({ texture }, bytes, { bytesPerRow: w * 4, rowsPerImage: h }, [w, h, 1]);
}

function buildMvp(out: Float32Array, angleRad: number, aspect: number): void {
  const f = 1 / Math.tan(Math.PI / 5);
  const near = 0.1;
  const far = 20;
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  // Perspective * translate(0, 0, -2.6) * rotateY(angleRad), quad half-extent (0.8, 0.6).
  const tz = -2.6;
  const nf = 1 / (near - far);

  // Column-major 4x4: P * T * Ry
  const p00 = f / aspect;
  const p11 = f;
  const p22 = (far + near) * nf;
  const p23 = -1;
  const p32 = 2 * far * near * nf;

  out[0] = p00 * c;
  out[1] = 0;
  out[2] = p22 * -s;
  out[3] = p23 * -s;

  out[4] = 0;
  out[5] = p11;
  out[6] = 0;
  out[7] = 0;

  out[8] = p00 * s;
  out[9] = 0;
  out[10] = p22 * c;
  out[11] = p23 * c;

  out[12] = 0;
  out[13] = 0;
  out[14] = p22 * tz + p32;
  out[15] = p23 * tz;
}

async function runWorkbench(): Promise<void> {
  const canvas = document.getElementById('ws-canvas') as HTMLCanvasElement | null;
  const stats = document.getElementById('stats') as HTMLPreElement | null;
  if (!canvas || !stats) return;

  const params = new URLSearchParams(location.search);
  const still = params.get('still') === '1';
  const bench = params.get('bench') === '1';

  const card = createCardElement();
  let clickCount = 0;
  let screen: WorldScreenHandle | null = null;
  card.bumpBtn.addEventListener('click', () => {
    clickCount++;
    card.counterSpan.textContent = `Clicks: ${clickCount}`;
    card.noteLine.textContent = `Updated click #${clickCount} at ${Math.round(performance.now())} ms`;
    screen?.paintNow();
  });

  const adapter = await navigator.gpu?.requestAdapter();
  const device = await adapter?.requestDevice();
  const gpuCtx = device ? canvas.getContext('webgpu') : null;

  const probe = probeWorldScreenSupport(canvas);
  screen = createWorldScreen({
    element: card.root,
    widthPx: SCREEN_W,
    heightPx: SCREEN_H,
    canvas,
    title: 'Arcward World Screen',
  });

  if (!device || !gpuCtx) {
    stats.textContent =
      `HTML-in-Canvas probe: supported=${probe.supported} route=${probe.route} (${probe.reason})\n` +
      'WebGPU unavailable on this context; plain-panel fallback active.';
    return;
  }

  const format = navigator.gpu.getPreferredCanvasFormat();
  const resize = (): void => {
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.floor(canvas.clientWidth * dpr));
    canvas.height = Math.max(1, Math.floor(canvas.clientHeight * dpr));
    gpuCtx.configure({ device, format, alphaMode: 'premultiplied' });
  };
  resize();
  window.addEventListener('resize', resize);

  const screenTex = device.createTexture({
    size: [SCREEN_W, SCREEN_H, 1],
    format: 'rgba8unorm',
    usage:
      GPUTextureUsage.TEXTURE_BINDING |
      GPUTextureUsage.COPY_DST |
      GPUTextureUsage.RENDER_ATTACHMENT,
  });
  writeFallbackPattern(device.queue, screenTex, SCREEN_W, SCREEN_H);

  // Quad geometry: aspect 4:3 (half-w 0.85, half-h 0.6375), two triangles.
  const hw = 0.85;
  const hh = 0.6375;
  const verts = new Float32Array([
    -hw,
    -hh,
    0,
    0,
    1,
    hw,
    -hh,
    0,
    1,
    1,
    hw,
    hh,
    0,
    1,
    0,
    -hw,
    -hh,
    0,
    0,
    1,
    hw,
    hh,
    0,
    1,
    0,
    -hw,
    hh,
    0,
    0,
    0,
  ]);
  const vbuf = device.createBuffer({
    size: verts.byteLength,
    usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(vbuf, 0, verts);

  const ubuf = device.createBuffer({
    size: 80,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });

  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
  const module = device.createShaderModule({ code: QUAD_WGSL });
  const pipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: {
      module,
      entryPoint: 'vs',
      buffers: [
        {
          arrayStride: 20,
          attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x3' },
            { shaderLocation: 1, offset: 12, format: 'float32x2' },
          ],
        },
      ],
    },
    fragment: {
      module,
      entryPoint: 'fs',
      targets: [{ format }],
    },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
  });

  const bindGroup = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: ubuf } },
      { binding: 1, resource: sampler },
      { binding: 2, resource: screenTex.createView() },
    ],
  });

  let needsUpload = screen.supported;
  screen.textureSource?.onUpdate(() => {
    needsUpload = true;
  });

  const updateSamplesMs: number[] = [];
  if (bench && screen.supported && screen.textureSource) {
    for (let i = 0; i < 60; i++) {
      card.noteLine.textContent = `Bench frame #${i + 1}`;
      const t0 = performance.now();
      screen.textureSource.captureFrame();
      screen.textureSource.drawToTexture(device.queue, screenTex);
      updateSamplesMs.push(performance.now() - t0);
    }
    const sorted = [...updateSamplesMs].sort((a, b) => a - b);
    const p50 = sorted[Math.floor(sorted.length * 0.5)] ?? 0;
    const p95 = sorted[Math.floor(sorted.length * 0.95)] ?? 0;
    (window as unknown as { __worldScreenBench?: unknown }).__worldScreenBench = {
      supported: screen.supported,
      route: screen.route,
      apiVariant: screen.apiVariant,
      samples: sorted.length,
      p50Ms: p50,
      p95Ms: p95,
    };
  }

  const hitQuadUv = (
    clientX: number,
    clientY: number,
    angleRad: number,
  ): { u: number; v: number } | null => {
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = 1 - ((clientY - rect.top) / rect.height) * 2;
    const aspect = rect.width / rect.height;
    const f = 1 / Math.tan(Math.PI / 5);
    const rx = (ndcX * aspect) / f;
    const ry = ndcY / f;
    const rz = -1;
    const c = Math.cos(angleRad);
    const s = Math.sin(angleRad);
    // Quad center (0, 0, -2.6), rotated by Ry(angleRad): normal (s, 0, c), axisX (c, 0, -s).
    const denom = rx * s + rz * c;
    if (Math.abs(denom) < 1e-5) return null;
    const tHit = (-2.6 * c) / denom;
    if (tHit <= 0) return null;
    const relX = tHit * rx;
    const relY = tHit * ry;
    const relZ = tHit * rz + 2.6;
    const localX = relX * c - relZ * s;
    const u = 0.5 + localX / (2 * hw);
    const v = 0.5 - relY / (2 * hh);
    if (u < 0 || u > 1 || v < 0 || v > 1) return null;
    return { u, v };
  };

  let currentAngleRad = 0;
  const bindPointer = (domType: string, screenType: 'move' | 'down' | 'up' | 'click'): void => {
    canvas.addEventListener(domType, (ev) => {
      if (!screen?.supported) return;
      const pe = ev as MouseEvent;
      const hit = hitQuadUv(pe.clientX, pe.clientY, currentAngleRad);
      if (hit) screen.pointerAt(hit.u, hit.v, screenType);
    });
  };
  bindPointer('pointermove', 'move');
  bindPointer('pointerdown', 'down');
  bindPointer('pointerup', 'up');
  bindPointer('click', 'click');

  const uniformScratch = new Float32Array(20);
  const startMs = performance.now();
  const drawFrame = (): void => {
    if (needsUpload && screen?.textureSource) {
      needsUpload = false;
      screen.textureSource.drawToTexture(device.queue, screenTex);
      screen.syncGeometry({ preserveHitTestOrder: true });
    }
    const t = still ? 0.35 : (performance.now() - startMs) * 0.0009;
    currentAngleRad = Math.sin(t) * 0.55;
    const aspect = canvas.width / Math.max(1, canvas.height);
    buildMvp(uniformScratch, currentAngleRad, aspect);
    const b = Number(card.slider.value) / 100;
    uniformScratch[16] = b;
    uniformScratch[17] = b;
    uniformScratch[18] = b;
    uniformScratch[19] = 1;
    device.queue.writeBuffer(ubuf, 0, uniformScratch);

    const enc = device.createCommandEncoder();
    const pass = enc.beginRenderPass({
      colorAttachments: [
        {
          view: gpuCtx.getCurrentTexture().createView(),
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: { r: 0.03, g: 0.05, b: 0.09, a: 1 },
        },
      ],
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.setVertexBuffer(0, vbuf);
    pass.draw(6);
    pass.end();
    device.queue.submit([enc.finish()]);

    const updateCost = screen?.textureSource?.lastUpdateCostMs ?? 0;
    stats.textContent =
      `supported=${screen?.supported} route=${screen?.route} variant=${screen?.apiVariant}\n` +
      `panelOpen=${screen?.panelOpen} version=${screen?.textureSource?.version ?? 0} update=${updateCost.toFixed(3)} ms`;

    if (!still) {
      requestAnimationFrame(drawFrame);
    }
  };
  drawFrame();
}

void runWorkbench();
