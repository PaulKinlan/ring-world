// The proof-of-look renderer: WebGPU, one HDR forward pass with 4x MSAA, then a composite
// pass for sky, clouds, aerial perspective and water reflections, then bloom and tone map.

import { makeRock, makeTree } from './meshes.js';
import { FRAME_FLOATS } from './wgsl-common.js';
import {
  AMBIENT,
  COMPOSITE,
  GRASS,
  MAP_DERIVE,
  MAP_GEN,
  MAP_SHADOW,
  POST,
  PROBE,
  PROPS,
  PROPS_SHADOW,
  SCATTER,
  TERRAIN,
} from './wgsl-passes.js';

export const QUALITY = {
  laptop: {
    label: 'Laptop (integrated GPU)',
    renderScale: 0.67,
    msaa: 4,
    nearMap: 1024,
    farMap: 1024,
    shadowMap: 1024,
    gridA: 1024,
    gridR: 360,
    gridMax: 150000,
    grassN: 360,
    grassSpacing: 0.16,
    cloudSteps: 40,
    lightSteps: 4,
    ssrSteps: 24,
    treeRadius: 2600,
    treeCell: 16,
    hiDist: 220,
    accum: 1,
  },
  hero: {
    label: 'Hero (gaming GPU)',
    renderScale: 1.0,
    msaa: 4,
    nearMap: 2048,
    farMap: 2048,
    shadowMap: 2048,
    gridA: 2048,
    gridR: 600,
    gridMax: 150000,
    grassN: 760,
    grassSpacing: 0.1,
    cloudSteps: 72,
    lightSteps: 6,
    ssrSteps: 40,
    treeRadius: 4200,
    treeCell: 14,
    hiDist: 380,
    accum: 1,
  },
};

// ---------- small matrix helpers (column-major) ----------
const mat = {
  mul(a, b) {
    const o = new Float32Array(16);
    for (let c = 0; c < 4; c++)
      for (let r = 0; r < 4; r++) {
        let s = 0;
        for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
        o[c * 4 + r] = s;
      }
    return o;
  },
  fromRows(rows) {
    const o = new Float32Array(16);
    for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) o[c * 4 + r] = rows[r][c];
    return o;
  },
};
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const norm = (a) => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / l, a[1] / l, a[2] / l];
};

function halton(i, b) {
  let f = 1,
    r = 0;
  while (i > 0) {
    f /= b;
    r += f * (i % b);
    i = Math.floor(i / b);
  }
  return r;
}

export class Renderer {
  constructor(canvas, qualityName, opts = {}) {
    this.offscreen = !!opts.offscreen;
    this.canvas = canvas;
    this.q = QUALITY[qualityName] || QUALITY.hero;
    this.qualityName = qualityName;
    this.frameIndex = 0;
    this.accumN = 0;
    this.lastKey = '';
    this.mapsDirty = true;
    this.shadowKey = '';
    this.groundH = 0;
    this.probePending = false;
    this.gpuTimes = {};
  }

  async init() {
    if (!navigator.gpu) throw new Error('WebGPU is not available in this browser.');
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('No WebGPU adapter found.');
    this.adapterInfo = adapter.info || {};
    const features = [];
    if (adapter.features.has('timestamp-query')) features.push('timestamp-query');
    this.device = await adapter.requestDevice({
      requiredFeatures: features,
      requiredLimits: {
        maxStorageBufferBindingSize: Math.min(
          adapter.limits.maxStorageBufferBindingSize,
          256 * 1024 * 1024,
        ),
        maxBufferSize: Math.min(adapter.limits.maxBufferSize, 256 * 1024 * 1024),
      },
    });
    this.device.lost.then((info) => {
      if (info.reason !== 'destroyed') {
        this.lostReason = info.message || 'WebGPU device lost.';
      }
    });
    this.device.addEventListener('uncapturederror', (e) => {
      console.error('WebGPU error:', e.error.message);
      this.lastError = e.error.message;
    });
    this.hasTimestamps = features.includes('timestamp-query');
    // offscreen: render to a texture and read it back (headless capture, where presenting a canvas is unreliable)
    if (this.offscreen) {
      this.format = 'rgba8unorm';
    } else {
      if (!this.canvas) throw new Error('Missing canvas element.');
      this.ctx = this.canvas.getContext('webgpu');
      if (!this.ctx) throw new Error('WebGPU canvas context is unavailable.');
      this.format = navigator.gpu.getPreferredCanvasFormat();
      this.ctx.configure({ device: this.device, format: this.format, alphaMode: 'opaque' });
    }
    try {
      this.createStatic();
    } catch (err) {
      this.device.destroy?.();
      this.device = null;
      throw err;
    }
  }

  shader(code, label) {
    const m = this.device.createShaderModule({ code, label });
    m.getCompilationInfo().then((info) => {
      for (const msg of info.messages) {
        if (msg.type === 'error')
          console.error(`[${label}] ${msg.lineNum}:${msg.linePos} ${msg.message}`);
      }
    });
    return m;
  }

  createStatic() {
    const d = this.device,
      q = this.q;
    const U = GPUBufferUsage,
      T = GPUTextureUsage,
      S = GPUShaderStage;
    this.frameBuf = d.createBuffer({ size: FRAME_FLOATS * 4, usage: U.UNIFORM | U.COPY_DST });
    this.frameData = new Float32Array(FRAME_FLOATS);
    this.ambBuf = d.createBuffer({ size: 64, usage: U.STORAGE | U.COPY_DST | U.COPY_SRC });
    this.probeBuf = d.createBuffer({ size: 16, usage: U.STORAGE | U.COPY_SRC });
    this.probeRead = d.createBuffer({ size: 16, usage: U.MAP_READ | U.COPY_DST });

    const tex = (size, format, usage, extra = {}) =>
      d.createTexture({ size, format, usage, ...extra });
    this.nearHeight = tex(
      [q.nearMap, q.nearMap],
      'r32float',
      T.STORAGE_BINDING | T.TEXTURE_BINDING,
    );
    this.nearMap = tex(
      [q.nearMap, q.nearMap],
      'rgba32float',
      T.STORAGE_BINDING | T.TEXTURE_BINDING,
    );
    this.farHeight = tex([q.farMap, q.farMap], 'r32float', T.STORAGE_BINDING | T.TEXTURE_BINDING);
    this.farMap = tex([q.farMap, q.farMap], 'rgba32float', T.STORAGE_BINDING | T.TEXTURE_BINDING);
    this.nearShadow = tex(
      [q.nearMap, q.nearMap],
      'r32float',
      T.STORAGE_BINDING | T.TEXTURE_BINDING,
    );
    this.farShadow = tex(
      [q.farMap / 2, q.farMap / 2],
      'r32float',
      T.STORAGE_BINDING | T.TEXTURE_BINDING,
    );
    this.shadowMap = tex(
      [q.shadowMap, q.shadowMap, 2],
      'depth32float',
      T.RENDER_ATTACHMENT | T.TEXTURE_BINDING,
    );
    this.nearMP = d.createBuffer({ size: 16, usage: U.UNIFORM | U.COPY_DST });
    this.farMP = d.createBuffer({ size: 16, usage: U.UNIFORM | U.COPY_DST });
    this.nearHalf = 8192;
    this.farHalf = 60000;
    this.nearCentre = [0, 0];
    this.farCentre = [0, 0];

    // ----- layouts -----
    const all = S.VERTEX | S.FRAGMENT | S.COMPUTE;
    const vf = S.VERTEX | S.FRAGMENT;
    const texE = (binding, vis = all) => ({
      binding,
      visibility: vis,
      texture: { sampleType: 'unfilterable-float' },
    });
    const baseEntries = [
      { binding: 0, visibility: all, buffer: { type: 'uniform' } },
      texE(1),
      texE(2),
      texE(3, vf),
      texE(4, vf),
      { binding: 5, visibility: vf, buffer: { type: 'read-only-storage' } },
    ];
    this.baseBGL = d.createBindGroupLayout({ entries: baseEntries });
    this.sceneBGL = d.createBindGroupLayout({
      entries: [
        ...baseEntries,
        {
          binding: 6,
          visibility: S.FRAGMENT,
          texture: { sampleType: 'depth', viewDimension: '2d-array' },
        },
        { binding: 7, visibility: S.FRAGMENT, sampler: { type: 'comparison' } },
      ],
    });
    this.instBGL = d.createBindGroupLayout({
      entries: [{ binding: 0, visibility: S.VERTEX, buffer: { type: 'read-only-storage' } }],
    });
    this.shadowBGL0 = d.createBindGroupLayout({
      entries: [{ binding: 0, visibility: S.VERTEX, buffer: { type: 'uniform' } }],
    });
    this.shadowBGL1 = d.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: S.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 1, visibility: S.VERTEX, buffer: { type: 'uniform' } },
      ],
    });
    this.compBGL1 = d.createBindGroupLayout({
      entries: [texE(0, S.FRAGMENT), texE(1, S.FRAGMENT)],
    });
    this.postBGL = d.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: S.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 1, visibility: S.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 2, visibility: S.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 3, visibility: S.FRAGMENT, buffer: { type: 'uniform' } },
      ],
    });

    this.cmpSampler = d.createSampler({
      compare: 'less',
      magFilter: 'linear',
      minFilter: 'linear',
    });
    this.linSampler = d.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });

    // ----- compute pipelines -----
    const cp = (code, label) =>
      d.createComputePipeline({
        layout: 'auto',
        compute: { module: this.shader(code, label), entryPoint: 'main' },
        label,
      });
    this.genPipe = cp(MAP_GEN, 'map-gen');
    this.derivePipe = cp(MAP_DERIVE, 'map-derive');
    this.mapShadowPipe = cp(MAP_SHADOW, 'map-shadow');
    this.ambientPipe = cp(AMBIENT, 'ambient');
    this.scatterPipe = cp(SCATTER, 'scatter');
    this.probePipe = cp(PROBE, 'probe');

    // ----- meshes -----
    const meshBuf = (m) => {
      const vb = d.createBuffer({ size: m.vertices.byteLength, usage: U.VERTEX | U.COPY_DST });
      d.queue.writeBuffer(vb, 0, m.vertices);
      const ib = d.createBuffer({ size: m.indices.byteLength, usage: U.INDEX | U.COPY_DST });
      d.queue.writeBuffer(ib, 0, m.indices);
      return { vb, ib, count: m.indices.length };
    };
    this.treeHi = meshBuf(makeTree(0, 7));
    this.treeLo = meshBuf(makeTree(1, 7));
    this.rock = meshBuf(makeRock(3));

    // polar terrain grid: rings of vertices, spacing growing with distance
    const A = q.gridA,
      R = q.gridR;
    const idx = new Uint32Array((R - 1) * A * 6);
    let k = 0;
    for (let j = 0; j < R - 1; j++)
      for (let i = 0; i < A; i++) {
        const i1 = (i + 1) % A;
        const a = j * A + i,
          b = j * A + i1,
          c = (j + 1) * A + i,
          e = (j + 1) * A + i1;
        idx[k++] = a;
        idx[k++] = c;
        idx[k++] = b;
        idx[k++] = b;
        idx[k++] = c;
        idx[k++] = e;
      }
    this.gridIdx = d.createBuffer({ size: idx.byteLength, usage: U.INDEX | U.COPY_DST });
    d.queue.writeBuffer(this.gridIdx, 0, idx);
    this.gridCount = idx.length;
    this.gridVerts = A * R;
    const r0 = 0.35;
    const gridConsts = { GRID_A: A, GRID_R0: r0, GRID_K: Math.log(q.gridMax / r0) / (R - 2) };

    // instance lists
    const instBuf = (n) => d.createBuffer({ size: n * 32, usage: U.STORAGE });
    this.lists = {
      tree: {
        args: d.createBuffer({ size: 80, usage: U.STORAGE | U.INDIRECT | U.COPY_DST }),
        hi: instBuf(30000),
        lo: instBuf(200000),
        sh: instBuf(60000),
      },
      rock: {
        args: d.createBuffer({ size: 80, usage: U.STORAGE | U.INDIRECT | U.COPY_DST }),
        hi: instBuf(30000),
        lo: instBuf(30000),
        sh: instBuf(30000),
      },
    };
    this.scatterParams = {
      tree: d.createBuffer({ size: 32, usage: U.UNIFORM | U.COPY_DST }),
      rock: d.createBuffer({ size: 32, usage: U.UNIFORM | U.COPY_DST }),
    };

    // ----- render pipelines -----
    const sceneLayout = d.createPipelineLayout({ bindGroupLayouts: [this.sceneBGL] });
    const propLayout = d.createPipelineLayout({ bindGroupLayouts: [this.sceneBGL, this.instBGL] });
    const targets = [{ format: 'rgba16float' }, { format: 'r16float' }];
    const ms = { count: q.msaa };
    const depth = { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' };
    const terrainMod = this.shader(TERRAIN, 'terrain');
    this.terrainPipe = d.createRenderPipeline({
      layout: sceneLayout,
      label: 'terrain',
      vertex: { module: terrainMod, entryPoint: 'vsTerrain', constants: gridConsts },
      fragment: { module: terrainMod, entryPoint: 'fsTerrain', targets },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: depth,
      multisample: ms,
    });
    this.waterPipe = d.createRenderPipeline({
      layout: sceneLayout,
      label: 'water',
      vertex: { module: terrainMod, entryPoint: 'vsWater', constants: gridConsts },
      fragment: { module: terrainMod, entryPoint: 'fsWater', targets },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: depth,
      multisample: ms,
    });
    const vbLayout = [
      {
        arrayStride: 32,
        attributes: [
          { shaderLocation: 0, offset: 0, format: 'float32x3' },
          { shaderLocation: 1, offset: 12, format: 'float32x3' },
          { shaderLocation: 2, offset: 24, format: 'float32x2' },
        ],
      },
    ];
    const propMod = this.shader(PROPS, 'props');
    this.propPipe = d.createRenderPipeline({
      layout: propLayout,
      label: 'props',
      vertex: { module: propMod, entryPoint: 'vsProp', buffers: vbLayout },
      fragment: { module: propMod, entryPoint: 'fsProp', targets },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: depth,
      multisample: ms,
    });
    const grassMod = this.shader(GRASS, 'grass');
    this.grassPipe = d.createRenderPipeline({
      layout: sceneLayout,
      label: 'grass',
      vertex: {
        module: grassMod,
        entryPoint: 'vsGrass',
        constants: { GRASS_N: q.grassN, GRASS_SPACING: q.grassSpacing },
      },
      fragment: { module: grassMod, entryPoint: 'fsGrass', targets },
      primitive: { topology: 'triangle-strip', cullMode: 'none' },
      depthStencil: depth,
      multisample: ms,
    });
    const shMod = this.shader(PROPS_SHADOW, 'props-shadow');
    this.shadowPipe = d.createRenderPipeline({
      layout: d.createPipelineLayout({ bindGroupLayouts: [this.shadowBGL0, this.shadowBGL1] }),
      label: 'shadow',
      vertex: { module: shMod, entryPoint: 'vsShadow', buffers: vbLayout },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: {
        format: 'depth32float',
        depthWriteEnabled: true,
        depthCompare: 'less',
        depthBias: 2,
        depthBiasSlopeScale: 2.5,
      },
    });
    const compMod = this.shader(COMPOSITE, 'composite');
    this.compositePipe = d.createRenderPipeline({
      layout: d.createPipelineLayout({ bindGroupLayouts: [this.baseBGL, this.compBGL1] }),
      label: 'composite',
      vertex: { module: compMod, entryPoint: 'vsFull' },
      fragment: {
        module: compMod,
        entryPoint: 'fsComposite',
        targets: [{ format: 'rgba16float' }],
        constants: { CLOUD_STEPS: q.cloudSteps, LIGHT_STEPS: q.lightSteps, SSR_STEPS: q.ssrSteps },
      },
    });
    const postMod = this.shader(POST, 'post');
    const postLayout = d.createPipelineLayout({ bindGroupLayouts: [this.postBGL] });
    const pp = (entry, format) =>
      d.createRenderPipeline({
        layout: postLayout,
        label: entry,
        vertex: { module: postMod, entryPoint: 'vsFull' },
        fragment: { module: postMod, entryPoint: entry, targets: [{ format }] },
      });
    this.accumPipe = pp('fsAccumulate', 'rgba16float');
    this.downPipe = pp('fsDown', 'rgba16float');
    this.upPipe = pp('fsUp', 'rgba16float');
    this.finalPipe = pp('fsFinal', this.format);

    this.cascadeBufs = [0, 1].map((i) => {
      const b = d.createBuffer({ size: 16, usage: U.UNIFORM | U.COPY_DST });
      d.queue.writeBuffer(b, 0, new Float32Array([i, 0, 0, 0]));
      return b;
    });
    this.postUniforms = [];
    for (let i = 0; i < 24; i++)
      this.postUniforms.push(d.createBuffer({ size: 16, usage: U.UNIFORM | U.COPY_DST }));

    if (this.hasTimestamps) {
      this.tsCount = 12;
      this.querySet = d.createQuerySet({ type: 'timestamp', count: this.tsCount });
      this.tsResolve = d.createBuffer({
        size: this.tsCount * 8,
        usage: U.QUERY_RESOLVE | U.COPY_SRC,
      });
      this.tsRead = d.createBuffer({ size: this.tsCount * 8, usage: U.COPY_DST | U.MAP_READ });
      this.tsPending = false;
    }
    this.createStaticBindGroups();
  }

  createStaticBindGroups() {
    const d = this.device;
    const v = (t) => t.createView();
    this.genBG = {
      near: d.createBindGroup({
        layout: this.genPipe.getBindGroupLayout(0),
        entries: [
          { binding: 1, resource: { buffer: this.nearMP } },
          { binding: 2, resource: v(this.nearHeight) },
        ],
      }),
      far: d.createBindGroup({
        layout: this.genPipe.getBindGroupLayout(0),
        entries: [
          { binding: 1, resource: { buffer: this.farMP } },
          { binding: 2, resource: v(this.farHeight) },
        ],
      }),
    };
    this.deriveBG = {
      near: d.createBindGroup({
        layout: this.derivePipe.getBindGroupLayout(0),
        entries: [
          { binding: 1, resource: { buffer: this.nearMP } },
          { binding: 2, resource: v(this.nearHeight) },
          { binding: 3, resource: v(this.nearMap) },
        ],
      }),
      far: d.createBindGroup({
        layout: this.derivePipe.getBindGroupLayout(0),
        entries: [
          { binding: 1, resource: { buffer: this.farMP } },
          { binding: 2, resource: v(this.farHeight) },
          { binding: 3, resource: v(this.farMap) },
        ],
      }),
    };
    const shBG = (mp, out) =>
      d.createBindGroup({
        layout: this.mapShadowPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.frameBuf } },
          { binding: 1, resource: v(this.nearMap) },
          { binding: 2, resource: v(this.farMap) },
          { binding: 3, resource: { buffer: mp } },
          { binding: 4, resource: v(out) },
        ],
      });
    this.mapShadowBG = {
      near: shBG(this.nearMP, this.nearShadow),
      far: shBG(this.farMP, this.farShadow),
    };
    this.ambientBG = d.createBindGroup({
      layout: this.ambientPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.frameBuf } },
        { binding: 1, resource: { buffer: this.ambBuf } },
      ],
    });
    this.probeBG = d.createBindGroup({
      layout: this.probePipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.frameBuf } },
        { binding: 1, resource: v(this.nearMap) },
        { binding: 2, resource: v(this.farMap) },
        { binding: 3, resource: { buffer: this.probeBuf } },
      ],
    });
    this.scatterBG = {};
    for (const kind of ['tree', 'rock']) {
      const L = this.lists[kind];
      this.scatterBG[kind] = d.createBindGroup({
        layout: this.scatterPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.frameBuf } },
          { binding: 1, resource: v(this.nearMap) },
          { binding: 2, resource: v(this.farMap) },
          { binding: 3, resource: { buffer: this.scatterParams[kind] } },
          { binding: 4, resource: { buffer: L.args } },
          { binding: 5, resource: { buffer: L.hi } },
          { binding: 6, resource: { buffer: L.lo } },
          { binding: 7, resource: { buffer: L.sh } },
        ],
      });
      L.bg = {
        hi: d.createBindGroup({
          layout: this.instBGL,
          entries: [{ binding: 0, resource: { buffer: L.hi } }],
        }),
        lo: d.createBindGroup({
          layout: this.instBGL,
          entries: [{ binding: 0, resource: { buffer: L.lo } }],
        }),
        sh: [0, 1].map((c) =>
          d.createBindGroup({
            layout: this.shadowBGL1,
            entries: [
              { binding: 0, resource: { buffer: L.sh } },
              { binding: 1, resource: { buffer: this.cascadeBufs[c] } },
            ],
          }),
        ),
      };
    }
    const baseEntries = [
      { binding: 0, resource: { buffer: this.frameBuf } },
      { binding: 1, resource: v(this.nearMap) },
      { binding: 2, resource: v(this.farMap) },
      { binding: 3, resource: v(this.nearShadow) },
      { binding: 4, resource: v(this.farShadow) },
      { binding: 5, resource: { buffer: this.ambBuf } },
    ];
    this.baseBG = d.createBindGroup({ layout: this.baseBGL, entries: baseEntries });
    this.sceneBG = d.createBindGroup({
      layout: this.sceneBGL,
      entries: [
        ...baseEntries,
        { binding: 6, resource: this.shadowMap.createView({ dimension: '2d-array' }) },
        { binding: 7, resource: this.cmpSampler },
      ],
    });
    this.shadowBG0 = d.createBindGroup({
      layout: this.shadowBGL0,
      entries: [{ binding: 0, resource: { buffer: this.frameBuf } }],
    });
    this.shadowViews = [0, 1].map((i) =>
      this.shadowMap.createView({ dimension: '2d', baseArrayLayer: i, arrayLayerCount: 1 }),
    );
  }

  resize(w, h) {
    if (!this.device) return;
    const d = this.device,
      T = GPUTextureUsage,
      q = this.q;
    const safeW = Math.max(1, Math.round(w) || 1);
    const safeH = Math.max(1, Math.round(h) || 1);
    if (this.canvas) {
      this.canvas.width = safeW;
      this.canvas.height = safeH;
    }
    if (
      this.offscreen &&
      (!this.outTex || this.outTex.width !== safeW || this.outTex.height !== safeH)
    ) {
      this.outTex?.destroy();
      this.outTex = d.createTexture({
        size: [safeW, safeH],
        format: 'rgba8unorm',
        usage: T.RENDER_ATTACHMENT | T.COPY_SRC,
      });
    }
    const rw = Math.max(1, Math.round(safeW * q.renderScale)),
      rh = Math.max(1, Math.round(safeH * q.renderScale));
    if (this.rw === rw && this.rh === rh) return;
    this.rw = rw;
    this.rh = rh;
    for (const t of this.sizeTex || []) t.destroy();
    const mk = (format, usage, sampleCount = 1, size = [rw, rh]) =>
      d.createTexture({ size, format, usage, sampleCount });
    this.msColour = mk('rgba16float', T.RENDER_ATTACHMENT, q.msaa);
    this.msDist = mk('r16float', T.RENDER_ATTACHMENT, q.msaa);
    this.msDepth = mk('depth32float', T.RENDER_ATTACHMENT, q.msaa);
    this.sceneTex = mk('rgba16float', T.RENDER_ATTACHMENT | T.TEXTURE_BINDING);
    this.distTex = mk('r16float', T.RENDER_ATTACHMENT | T.TEXTURE_BINDING);
    this.hdr = mk('rgba16float', T.RENDER_ATTACHMENT | T.TEXTURE_BINDING);
    this.accum = [
      mk('rgba16float', T.RENDER_ATTACHMENT | T.TEXTURE_BINDING),
      mk('rgba16float', T.RENDER_ATTACHMENT | T.TEXTURE_BINDING),
    ];
    this.bloom = [];
    let bw = rw,
      bh = rh;
    for (let i = 0; i < 6; i++) {
      bw = Math.max(1, bw >> 1);
      bh = Math.max(1, bh >> 1);
      this.bloom.push({
        down: mk('rgba16float', T.RENDER_ATTACHMENT | T.TEXTURE_BINDING, 1, [bw, bh]),
        up: mk('rgba16float', T.RENDER_ATTACHMENT | T.TEXTURE_BINDING, 1, [bw, bh]),
        w: bw,
        h: bh,
      });
    }
    this.sizeTex = [
      this.msColour,
      this.msDist,
      this.msDepth,
      this.sceneTex,
      this.distTex,
      this.hdr,
      ...this.accum,
      ...this.bloom.flatMap((b) => [b.down, b.up]),
    ];
    this.compBG = d.createBindGroup({
      layout: this.compBGL1,
      entries: [
        { binding: 0, resource: this.sceneTex.createView() },
        { binding: 1, resource: this.distTex.createView() },
      ],
    });
    this.accumN = 0;
  }

  async debugRead(buffer, size) {
    const d = this.device;
    const b = d.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const e = d.createCommandEncoder();
    e.copyBufferToBuffer(buffer, 0, b, 0, size);
    d.queue.submit([e.finish()]);
    await b.mapAsync(GPUMapMode.READ);
    const out = Array.from(new Float32Array(b.getMappedRange().slice(0)));
    b.unmap();
    b.destroy();
    return out;
  }

  async readback() {
    const d = this.device,
      w = this.outTex.width,
      h = this.outTex.height;
    const bpr = Math.ceil((w * 4) / 256) * 256;
    const buf = d.createBuffer({
      size: bpr * h,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const enc = d.createCommandEncoder();
    enc.copyTextureToBuffer({ texture: this.outTex }, { buffer: buf, bytesPerRow: bpr }, [w, h]);
    d.queue.submit([enc.finish()]);
    await buf.mapAsync(GPUMapMode.READ);
    const src = new Uint8Array(buf.getMappedRange());
    const img = new ImageData(w, h);
    for (let y = 0; y < h; y++) img.data.set(src.subarray(y * bpr, y * bpr + w * 4), y * w * 4);
    buf.unmap();
    buf.destroy();
    return img;
  }

  postBG(a, b, ubuf) {
    return this.device.createBindGroup({
      layout: this.postBGL,
      entries: [
        { binding: 0, resource: a.createView() },
        { binding: 1, resource: b.createView() },
        { binding: 2, resource: this.linSampler },
        { binding: 3, resource: { buffer: ubuf } },
      ],
    });
  }

  // ---------- per-frame state ----------
  writeFrame(s) {
    const f = this.frameData,
      q = this.q;
    const aspect = this.rw / this.rh;
    const tanY = Math.tan(s.fovY / 2),
      tanX = tanY * aspect;
    const cp = Math.cos(s.pitch),
      sp = Math.sin(s.pitch);
    const fwd = [Math.sin(s.yaw) * cp, sp, Math.cos(s.yaw) * cp];
    const right = norm(cross(fwd, [0, 1, 0]));
    const up = cross(right, fwd);
    const eye = s.pos;
    // jitter only while accumulating a still image
    let jx = 0,
      jy = 0;
    if (this.accumN > 0) {
      jx = ((halton(this.accumN + 1, 2) - 0.5) * 2) / this.rw;
      jy = ((halton(this.accumN + 1, 3) - 0.5) * 2) / this.rh;
    }
    const view = mat.fromRows([
      [right[0], right[1], right[2], -dot(right, eye)],
      [up[0], up[1], up[2], -dot(up, eye)],
      [-fwd[0], -fwd[1], -fwd[2], dot(fwd, eye)],
      [0, 0, 0, 1],
    ]);
    const near = 0.1;
    const proj = mat.fromRows([
      [1 / tanX, 0, -jx, 0],
      [0, 1 / tanY, -jy, 0],
      [0, 0, 0, near],
      [0, 0, -1, 0],
    ]);
    const vp = mat.mul(proj, view);
    // sun shadow cascades, snapped to texels to keep edges still
    const sun = s.sunDir;
    const lf = [-sun[0], -sun[1], -sun[2]];
    const lr = norm(cross(lf, Math.abs(lf[1]) > 0.99 ? [1, 0, 0] : [0, 1, 0]));
    const lu = cross(lr, lf);
    const cascades = [
      [70, 400],
      [650, 1200],
    ].map(([half, range]) => {
      const texel = (2 * half) / q.shadowMap;
      let cx = dot(lr, eye),
        cy = dot(lu, eye);
      cx = Math.floor(cx / texel) * texel;
      cy = Math.floor(cy / texel) * texel;
      const cz = dot(lf, eye);
      return mat.fromRows([
        [lr[0] / half, lr[1] / half, lr[2] / half, -cx / half],
        [lu[0] / half, lu[1] / half, lu[2] / half, -cy / half],
        [lf[0] / (2 * range), lf[1] / (2 * range), lf[2] / (2 * range), 0.5 - cz / (2 * range)],
        [0, 0, 0, 1],
      ]);
    });
    this.cascades = cascades;
    f.set([eye[0], eye[1], eye[2], s.time], 0);
    f.set([right[0], right[1], right[2], tanX], 4);
    f.set([up[0], up[1], up[2], tanY], 8);
    f.set([fwd[0], fwd[1], fwd[2], this.frameIndex % 64], 12);
    f.set(vp, 16);
    f.set(cascades[0], 32);
    f.set(cascades[1], 48);
    f.set([sun[0], sun[1], sun[2], s.sunIlluminance], 64);
    f.set([...s.sunTint, s.sunRadius], 68);
    f.set([s.rayleigh, s.mie, s.mieG, s.haze], 72);
    f.set([s.cloudCoverage, s.cloudDensity, s.cloudBase, s.cloudTop], 76);
    f.set([s.ring.R, s.ring.W, s.ring.wallH, s.ring.atmTop], 80);
    f.set([this.nearCentre[0], this.nearCentre[1], this.farCentre[0], this.farCentre[1]], 84);
    f.set([this.nearHalf, this.farHalf, s.waterLevel, s.exposure], 88);
    f.set([this.rw, this.rh, 1 / this.rw, 1 / this.rh], 92);
    f.set([jx, jy, 1, s.windTime], 96);
    f.set([eye[0], eye[2], eye[0], eye[2]], 100);
    this.device.queue.writeBuffer(this.frameBuf, 0, f);
    this.fwd = fwd;
  }

  // Decide which maps to regenerate and move their centres, before the frame uniforms are written.
  updateMapCentres(s) {
    const d = this.device;
    const [x, , z] = s.pos;
    let regenNear = this.mapsDirty,
      regenFar = this.mapsDirty;
    if (Math.hypot(x - this.nearCentre[0], z - this.nearCentre[1]) > this.nearHalf * 0.45)
      regenNear = true;
    if (Math.hypot(x - this.farCentre[0], z - this.farCentre[1]) > this.farHalf * 0.4)
      regenFar = true;
    const snap = (v, g) => Math.round(v / g) * g;
    if (regenFar) {
      this.farCentre = [snap(x, 1000), snap(z, 1000)];
      d.queue.writeBuffer(
        this.farMP,
        0,
        new Float32Array([this.farCentre[0], this.farCentre[1], this.farHalf, 12]),
      );
    }
    if (regenNear) {
      this.nearCentre = [snap(x, 64), snap(z, 64)];
      d.queue.writeBuffer(
        this.nearMP,
        0,
        new Float32Array([this.nearCentre[0], this.nearCentre[1], this.nearHalf, 12]),
      );
    }
    this.mapsDirty = false;
    return { regenNear, regenFar };
  }

  dispatchMaps(enc, { regenNear, regenFar }) {
    const q = this.q;
    if (!regenNear && !regenFar) return false;
    const pass = enc.beginComputePass({ label: 'maps' });
    for (const which of [regenFar ? 'far' : null, regenNear ? 'near' : null]) {
      if (!which) continue;
      const n = which === 'near' ? q.nearMap : q.farMap;
      pass.setPipeline(this.genPipe);
      pass.setBindGroup(0, this.genBG[which]);
      pass.dispatchWorkgroups(Math.ceil(n / 8), Math.ceil(n / 8));
      pass.setPipeline(this.derivePipe);
      pass.setBindGroup(0, this.deriveBG[which]);
      pass.dispatchWorkgroups(Math.ceil(n / 8), Math.ceil(n / 8));
    }
    pass.end();
    return true;
  }

  frame(s) {
    if (!this.device || this.lostReason) return;
    const d = this.device,
      q = this.q;
    const enc = d.createCommandEncoder();
    // accumulation: keep adding frames while nothing moves
    const key = JSON.stringify([
      s.pos,
      s.yaw,
      s.pitch,
      s.sunDir,
      s.time,
      s.windTime,
      s.cloudCoverage,
      s.haze,
      s.exposureUsed,
      s.fovY,
      s.grass,
      this.rw,
      this.rh,
    ]);
    if (key === this.lastKey && s.accumulate) this.accumN = Math.min(this.accumN + 1, 100000);
    else this.accumN = 0;
    this.lastKey = key;
    const sk = (n) => (globalThis.__skip || '').split(',').includes(n);
    const regen = sk('maps') ? null : this.updateMapCentres(s);
    this.writeFrame(s);
    const mapsChanged = regen ? this.dispatchMaps(enc, regen) : false;
    const shadowKey = JSON.stringify([s.sunDir, this.nearCentre, this.farCentre]);
    let ts = 0;
    const tsw = () =>
      this.hasTimestamps
        ? { querySet: this.querySet, beginningOfPassWriteIndex: ts++, endOfPassWriteIndex: ts++ }
        : undefined;
    this.tsLabels = [];
    // terrain shadow maps when the star or the maps change; scatter, ambient and probe every frame
    if (!sk('computeall')) {
      this.tsLabels.push('compute');
      const pass = enc.beginComputePass({ timestampWrites: tsw() });
      if (!sk('mapshadow') && (mapsChanged || shadowKey !== this.shadowKey)) {
        this.shadowKey = shadowKey;
        pass.setPipeline(this.mapShadowPipe);
        pass.setBindGroup(0, this.mapShadowBG.far);
        pass.dispatchWorkgroups(Math.ceil(q.farMap / 16), Math.ceil(q.farMap / 16));
        pass.setBindGroup(0, this.mapShadowBG.near);
        pass.dispatchWorkgroups(Math.ceil(q.nearMap / 8), Math.ceil(q.nearMap / 8));
      }
      if (!sk('ambient')) {
        pass.setPipeline(this.ambientPipe);
        pass.setBindGroup(0, this.ambientBG);
        pass.dispatchWorkgroups(1);
      }
      if (!sk('probe')) {
        pass.setPipeline(this.probePipe);
        pass.setBindGroup(0, this.probeBG);
        pass.dispatchWorkgroups(1);
      }
      // reset and fill the instance lists
      const kinds = {
        tree: {
          mesh: [this.treeHi, this.treeLo, this.treeLo],
          cell: q.treeCell,
          radius: q.treeRadius,
          hi: q.hiDist,
          sh: 650,
          kind: 0,
        },
        rock: {
          mesh: [this.rock, this.rock, this.rock],
          cell: 9,
          radius: 450,
          hi: 1e9,
          sh: 120,
          kind: 1,
        },
      };
      for (const [name, k] of Object.entries(kinds)) {
        const args = new Uint32Array(20);
        for (let i = 0; i < 3; i++) args[i * 5] = k.mesh[i].count;
        d.queue.writeBuffer(this.lists[name].args, 0, args);
        const cells = Math.ceil((2 * k.radius) / k.cell) + 2;
        d.queue.writeBuffer(
          this.scatterParams[name],
          0,
          new Float32Array([s.pos[0], s.pos[2], k.cell, cells, k.radius, k.hi, k.sh, k.kind]),
        );
        if (!sk('scatter')) {
          pass.setPipeline(this.scatterPipe);
          pass.setBindGroup(0, this.scatterBG[name]);
          pass.dispatchWorkgroups(Math.ceil((cells * cells) / 64));
        }
      }
      pass.end();
    }
    if (!this.probePending) enc.copyBufferToBuffer(this.probeBuf, 0, this.probeRead, 0, 16);

    // shadow cascades for trees and rocks
    for (let c = 0; c < (sk('shadowall') ? 0 : 2); c++) {
      this.tsLabels.push(`shadow ${c}`);
      const pass = enc.beginRenderPass({
        colorAttachments: [],
        timestampWrites: tsw(),
        depthStencilAttachment: {
          view: this.shadowViews[c],
          depthClearValue: 1,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      pass.setPipeline(this.shadowPipe);
      pass.setBindGroup(0, this.shadowBG0);
      for (const [name, mesh] of [
        ['tree', this.treeLo],
        ['rock', this.rock],
      ]) {
        const L = this.lists[name];
        pass.setBindGroup(1, L.bg.sh[c]);
        pass.setVertexBuffer(0, mesh.vb);
        pass.setIndexBuffer(mesh.ib, 'uint32');
        if (!sk('shadowpass')) pass.drawIndexedIndirect(L.args, 40);
      }
      pass.end();
    }

    // forward HDR pass
    if (!sk('forwardall')) {
      this.tsLabels.push('forward');
      const pass = enc.beginRenderPass({
        timestampWrites: tsw(),
        colorAttachments: [
          {
            view: this.msColour.createView(),
            resolveTarget: this.sceneTex.createView(),
            clearValue: [0, 0, 0, 0],
            loadOp: 'clear',
            storeOp: 'discard',
          },
          {
            view: this.msDist.createView(),
            resolveTarget: this.distTex.createView(),
            clearValue: [0, 0, 0, 0],
            loadOp: 'clear',
            storeOp: 'discard',
          },
        ],
        depthStencilAttachment: {
          view: this.msDepth.createView(),
          depthClearValue: 0,
          depthLoadOp: 'clear',
          depthStoreOp: 'discard',
        },
      });
      pass.setBindGroup(0, this.sceneBG);
      // props first: they hide the most
      pass.setPipeline(this.propPipe);
      for (const [name, meshes] of [
        ['tree', [this.treeHi, this.treeLo]],
        ['rock', [this.rock, this.rock]],
      ]) {
        const L = this.lists[name];
        pass.setBindGroup(1, L.bg.hi);
        pass.setVertexBuffer(0, meshes[0].vb);
        pass.setIndexBuffer(meshes[0].ib, 'uint32');
        if (!sk('props')) pass.drawIndexedIndirect(L.args, 0);
        pass.setBindGroup(1, L.bg.lo);
        pass.setVertexBuffer(0, meshes[1].vb);
        pass.setIndexBuffer(meshes[1].ib, 'uint32');
        if (!sk('props')) pass.drawIndexedIndirect(L.args, 20);
      }
      pass.setPipeline(this.terrainPipe);
      pass.setIndexBuffer(this.gridIdx, 'uint32');
      if (!sk('terrain')) pass.drawIndexed(this.gridCount);
      if (s.grass && !sk('grass')) {
        pass.setPipeline(this.grassPipe);
        pass.draw(7, q.grassN * q.grassN);
      }
      pass.setPipeline(this.waterPipe);
      pass.setIndexBuffer(this.gridIdx, 'uint32');
      if (!sk('water')) pass.drawIndexed(this.gridCount);
      pass.end();
    }

    // composite: sky, clouds, air, reflections
    if (!sk('compall')) {
      this.tsLabels.push('composite');
      const pass = enc.beginRenderPass({
        timestampWrites: tsw(),
        colorAttachments: [
          {
            view: this.hdr.createView(),
            loadOp: 'clear',
            storeOp: 'store',
            clearValue: [0, 0, 0, 1],
          },
        ],
      });
      pass.setPipeline(this.compositePipe);
      pass.setBindGroup(0, this.baseBG);
      pass.setBindGroup(1, this.compBG);
      if (!sk('composite')) pass.draw(3);
      pass.end();
    }

    // post: accumulate, bloom, tone map
    this.tsLabels.push('post');
    const postTs = tsw();
    let ui = 0;
    const runPost = (pipe, target, a, b, params, first, last) => {
      if (sk('post')) return;
      const ub = this.postUniforms[ui++];
      d.queue.writeBuffer(ub, 0, new Float32Array(params));
      const desc = {
        colorAttachments: [
          {
            view: target.createView ? target.createView() : target,
            loadOp: 'clear',
            storeOp: 'store',
            clearValue: [0, 0, 0, 1],
          },
        ],
      };
      if (postTs && (first || last))
        desc.timestampWrites = {
          querySet: postTs.querySet,
          ...(first ? { beginningOfPassWriteIndex: postTs.beginningOfPassWriteIndex } : {}),
          ...(last ? { endOfPassWriteIndex: postTs.endOfPassWriteIndex } : {}),
        };
      const pass = enc.beginRenderPass(desc);
      pass.setPipeline(pipe);
      pass.setBindGroup(0, this.postBG(a, b, ub));
      pass.draw(3);
      pass.end();
    };
    const cur = this.accum[this.frameIndex % 2],
      prev = this.accum[(this.frameIndex + 1) % 2];
    runPost(this.accumPipe, cur, this.hdr, prev, [1 / (this.accumN + 1), 0, 0, 0], true, false);
    let src = cur;
    for (let i = 0; i < this.bloom.length; i++) {
      const b = this.bloom[i];
      runPost(this.downPipe, b.down, src, src, [1 / b.w, 1 / b.h, i === 0 ? 1 : 0, 0]);
      src = b.down;
    }
    let upSrc = this.bloom[this.bloom.length - 1].down;
    for (let i = this.bloom.length - 2; i >= 0; i--) {
      const b = this.bloom[i];
      runPost(this.upPipe, b.up, upSrc, b.down, [1 / b.w, 1 / b.h, 0, 0]);
      upSrc = b.up;
    }
    runPost(
      this.finalPipe,
      this.offscreen ? this.outTex : this.ctx.getCurrentTexture(),
      cur,
      upSrc,
      [s.exposureUsed, s.bloom, this.frameIndex % 97, 0],
      false,
      true,
    );

    if (this.hasTimestamps && !this.tsPending) {
      enc.resolveQuerySet(this.querySet, 0, ts, this.tsResolve, 0);
      enc.copyBufferToBuffer(this.tsResolve, 0, this.tsRead, 0, ts * 8);
    }
    d.queue.submit([enc.finish()]);
    this.frameIndex++;

    if (!this.probePending) {
      this.probePending = true;
      this.probeRead
        .mapAsync(GPUMapMode.READ)
        .then(() => {
          this.groundH = new Float32Array(this.probeRead.getMappedRange())[0];
          this.probeRead.unmap();
          this.probePending = false;
        })
        .catch(() => {
          this.probePending = false;
        });
    }
    if (this.hasTimestamps && !this.tsPending) {
      this.tsPending = true;
      const labels = this.tsLabels.slice();
      const n = ts;
      this.tsRead
        .mapAsync(GPUMapMode.READ)
        .then(() => {
          const t = new BigUint64Array(this.tsRead.getMappedRange().slice(0, n * 8));
          this.tsRead.unmap();
          const out = {};
          labels.forEach((l, i) => {
            const v = Number(t[i * 2 + 1] - t[i * 2]) / 1e6;
            if (v >= 0 && v < 1000) out[l] = v;
          });
          this.gpuTimes = out;
          this.tsPending = false;
        })
        .catch(() => {
          this.tsPending = false;
        });
    }
  }
}
