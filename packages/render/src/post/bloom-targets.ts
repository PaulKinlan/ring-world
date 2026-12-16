// GPU mip target allocation, uniform buffer packing, bind-group caching, and teardown helpers.
import type { HdrRgbStorageFormat } from '../device/capabilities.ts';
import { bloomUpsampleWeight, computePyramidSizes } from './bloom-math.ts';
import {
  BLOOM_FUSED_WG_X,
  BLOOM_FUSED_WG_Y,
  BLOOM_PARAMS_BYTES,
  BLOOM_WG_X,
  BLOOM_WG_Y,
  type BloomMipSize,
  type BloomRuntimeState,
  DEFAULT_BLOOM_RADIUS,
  DEFAULT_FIREFLY_STRENGTH,
  GATE_BASE_BYTES,
  GPU_BUF_COPY_DST,
  GPU_BUF_UNIFORM,
  GPU_TEX_BINDING,
  GPU_TEX_STORAGE,
  type MipSlot,
  resolvedBloomOutputView,
  safeDestroy,
} from './bloom-shaders.ts';

function allocateBloomSlots(
  device: GPUDevice,
  width: number,
  height: number,
  levels: number,
  storageFormat: HdrRgbStorageFormat,
  sampler: GPUSampler,
  downLayout: GPUBindGroupLayout,
  upLayout: GPUBindGroupLayout,
  maxQuarterLevels?: number,
): { readonly slots: MipSlot[]; readonly quarterMode: boolean; readonly fusedQuarter: boolean } {
  const { sizes, quarterMode } = computePyramidSizes(width, height, levels, maxQuarterLevels);
  const sz0 = sizes[0];
  const sz1 = sizes[1];
  // Any 2-level quarter-res bloom (>= 512 px, including odd Retina 2429x1518 -> 303x189)
  // fuses down0+down1 into one `csDownFused` 16x8 dispatch writing `down1` directly over the
  // full [0, 1] UV domain (virtual quarter `2 * down1`), eliminating `down0` VRAM, its
  // write/read bandwidth, compute barrier, and second dispatch (#4722).
  const fusedQuarter =
    quarterMode &&
    sizes.length === 2 &&
    sz0 !== undefined &&
    sz1 !== undefined &&
    sz1.width >= 1 &&
    sz1.height >= 1;
  const usage = GPU_TEX_BINDING | GPU_TEX_STORAGE;
  const downTexs: GPUTexture[] = [];
  const downViews: GPUTextureView[] = [];
  const upTexs: (GPUTexture | null)[] = [];
  const upViews: (GPUTextureView | null)[] = [];
  const createdUniforms: GPUBuffer[] = [];

  try {
    const slots: MipSlot[] = [];
    if (fusedQuarter && sz0 && sz1) {
      const dt = device.createTexture({
        label: 'post.bloom.down1',
        size: { width: sz1.width, height: sz1.height },
        format: storageFormat,
        usage,
      });
      downTexs.push(dt);
      const downView = dt.createView();
      downViews.push(downView);
      const downUniform = device.createBuffer({
        label: 'post.bloom.down.u1',
        size: BLOOM_PARAMS_BYTES,
        usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
      });
      createdUniforms.push(downUniform);
      slots.push({
        width: sz1.width,
        height: sz1.height,
        wgX: Math.ceil((sz1.width * 2) / BLOOM_FUSED_WG_X),
        wgY: Math.ceil((sz1.height * 2) / BLOOM_FUSED_WG_Y),
        downTexture: dt,
        downView,
        downUniform,
        downBindGroup: null,
        upTexture: null,
        upView: null,
        upUniform: null,
        upBindGroup: null,
        upWeight: 0,
      });
    } else {
      for (let i = 0; i < sizes.length; i++) {
        const sz = sizes[i] as BloomMipSize;
        const dt = device.createTexture({
          label: `post.bloom.down${i}`,
          size: { width: sz.width, height: sz.height },
          format: storageFormat,
          usage,
        });
        downTexs.push(dt);
        downViews.push(dt.createView());
        // Quarter-mode scenes (>= 512 px) skip the top up[0] pass so down[1]/up[1] feeds
        // fsTonemap's bilinear sampler at 1/8 res, saving a full 1/4-res pass & VRAM buffer.
        const needUp = (quarterMode && sizes.length >= 2 ? i > 0 : true) && i < sizes.length - 1;
        if (needUp) {
          const ut = device.createTexture({
            label: `post.bloom.up${i}`,
            size: { width: sz.width, height: sz.height },
            format: storageFormat,
            usage,
          });
          upTexs.push(ut);
          upViews.push(ut.createView());
        } else {
          upTexs.push(null);
          upViews.push(null);
        }
      }

      for (let i = 0; i < sizes.length; i++) {
        const sz = sizes[i] as BloomMipSize;
        const downView = downViews[i] as GPUTextureView;
        const upView = upViews[i] ?? null;
        const downUniform = device.createBuffer({
          label: `post.bloom.down.u${i}`,
          size: BLOOM_PARAMS_BYTES,
          usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
        });
        createdUniforms.push(downUniform);
        const downBindGroup =
          i === 0
            ? null
            : device.createBindGroup({
                label: `post.bloom.down.bg${i}`,
                layout: downLayout,
                entries: [
                  { binding: 0, resource: downViews[i - 1] as GPUTextureView },
                  { binding: 1, resource: sampler },
                  { binding: 2, resource: downView },
                  { binding: 3, resource: { buffer: downUniform } },
                ],
              });

        const hasUp = upView !== null;
        const upUniform = hasUp
          ? device.createBuffer({
              label: `post.bloom.up.u${i}`,
              size: BLOOM_PARAMS_BYTES,
              usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
            })
          : null;
        if (upUniform) createdUniforms.push(upUniform);
        const coarseView = hasUp ? (upViews[i + 1] ?? (downViews[i + 1] as GPUTextureView)) : null;
        const upBindGroup =
          hasUp && upUniform && coarseView
            ? device.createBindGroup({
                label: `post.bloom.up.bg${i}`,
                layout: upLayout,
                entries: [
                  { binding: 0, resource: coarseView },
                  { binding: 1, resource: sampler },
                  { binding: 2, resource: upView },
                  { binding: 3, resource: { buffer: upUniform } },
                  { binding: 4, resource: downView },
                ],
              })
            : null;

        slots.push({
          width: sz.width,
          height: sz.height,
          wgX: Math.ceil(sz.width / BLOOM_WG_X),
          wgY: Math.ceil(sz.height / BLOOM_WG_Y),
          downTexture: downTexs[i] as GPUTexture,
          downView,
          downUniform,
          downBindGroup,
          upTexture: upTexs[i] ?? null,
          upView,
          upUniform,
          upBindGroup,
          upWeight: bloomUpsampleWeight(i, sizes.length),
        });
      }
    }
    return { slots, quarterMode, fusedQuarter };
  } catch (err) {
    for (const dt of downTexs) safeDestroy(dt);
    for (const ut of upTexs) safeDestroy(ut);
    for (const buf of createdUniforms) safeDestroy(buf);
    throw err;
  }
}

export function destroyBloomSlotList(list: MipSlot[]): void {
  for (let i = 0; i < list.length; i++) {
    const slot = list[i] as MipSlot;
    safeDestroy(slot.downTexture);
    safeDestroy(slot.upTexture);
    safeDestroy(slot.downUniform);
    safeDestroy(slot.upUniform);
  }
  list.length = 0;
}

export function flushRetiredBloomSlots(s: BloomRuntimeState): void {
  destroyBloomSlotList(s.retireSlotsPrev);
  if (s.retireSlotsNow.length > 0) {
    const tmp = s.retireSlotsPrev;
    s.retireSlotsPrev = s.retireSlotsNow;
    s.retireSlotsNow = tmp;
  }
}

export function releaseBloomSlots(s: BloomRuntimeState, defer: boolean): void {
  if (defer) {
    for (let i = 0; i < s.slots.length; i++) {
      s.retireSlotsNow.push(s.slots[i] as MipSlot);
    }
  } else {
    destroyBloomSlotList(s.slots);
  }
  s.slots = [];
  s.sourceWidth = 0;
  s.sourceHeight = 0;
  s.quarterMode = false;
  s.fusedQuarter = false;
  s.requestedMaxQuarter = 0;
  s.lastFirefly = -1;
  s.lastRadius = -1;
  s.level0DownBindGroups = new WeakMap();
  s.level0DownBindGroup = null;
  s.seedDownBindGroups = new WeakMap();
  s.seedDownBindGroup = null;
  s.seedDownActive = false;
  s.seedDownDstW = 0;
  s.seedDownDstH = 0;
}

export function ensureBloomTargets(
  s: BloomRuntimeState,
  width: number,
  height: number,
  maxQuarterLevels?: number,
): boolean {
  if (s.destroyed || !s.pipelines) return false;
  const pipes = s.pipelines;
  const w = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
  const h = Number.isFinite(height) ? Math.max(1, Math.floor(height)) : 1;
  const reqMax =
    maxQuarterLevels !== undefined && Number.isFinite(maxQuarterLevels)
      ? Math.max(1, Math.floor(maxQuarterLevels))
      : 0;
  if (
    s.slots.length > 0 &&
    s.sourceWidth === w &&
    s.sourceHeight === h &&
    s.requestedMaxQuarter === reqMax
  ) {
    return false;
  }
  releaseBloomSlots(s, true);
  try {
    const allocated = allocateBloomSlots(
      s.device,
      w,
      h,
      s.levels,
      s.storageFormat,
      s.sampler,
      pipes.downLayout,
      pipes.upLayout,
      maxQuarterLevels,
    );
    s.quarterMode = allocated.quarterMode;
    s.fusedQuarter = allocated.fusedQuarter;
    s.requestedMaxQuarter = reqMax;
    s.slots = allocated.slots;
    s.sourceWidth = w;
    s.sourceHeight = h;
    s.gateBaseScratch.fill(0);
    for (let i = 0; i < allocated.slots.length; i++) {
      const slot = allocated.slots[i] as MipSlot;
      const o = i * 4;
      s.gateBaseScratch[o] = slot.wgX;
      s.gateBaseScratch[o + 1] = slot.wgY;
      s.gateBaseScratch[o + 2] = 1;
    }
    s.device.queue.writeBuffer(s.gateBaseBuf, 0, s.gateBaseScratch);
    s.lastFirefly = -1;
    s.lastRadius = -1;
    return true;
  } catch (err) {
    s.slots = [];
    s.sourceWidth = 0;
    s.sourceHeight = 0;
    s.fusedQuarter = false;
    throw err;
  }
}

function uploadStepUniforms(s: BloomRuntimeState, fireflyStrength: number, radius: number): void {
  if (s.lastFirefly === fireflyStrength && s.lastRadius === radius) return;
  s.lastFirefly = fireflyStrength;
  s.lastRadius = radius;
  const scratch = s.scratch;
  if (s.fusedQuarter) {
    const slot = s.slots[0] as MipSlot | undefined;
    if (!slot) return;
    const qW = slot.width * 2;
    const qH = slot.height * 2;
    scratch[0] = 1 / s.sourceWidth;
    scratch[1] = 1 / s.sourceHeight;
    scratch[2] = 1 / qW;
    scratch[3] = 1 / qH;
    scratch[4] = slot.width;
    scratch[5] = slot.height;
    scratch[6] = fireflyStrength;
    scratch[7] = 1;
    s.device.queue.writeBuffer(
      slot.downUniform,
      0,
      scratch.buffer,
      scratch.byteOffset,
      BLOOM_PARAMS_BYTES,
    );
    return;
  }
  for (let i = 0; i < s.slots.length; i++) {
    const slot = s.slots[i] as MipSlot;
    const srcW = i === 0 ? s.sourceWidth : (s.slots[i - 1] as MipSlot).width;
    const srcH = i === 0 ? s.sourceHeight : (s.slots[i - 1] as MipSlot).height;
    scratch[0] = 1 / srcW;
    scratch[1] = 1 / srcH;
    scratch[2] = 1 / slot.width;
    scratch[3] = 1 / slot.height;
    scratch[4] = slot.width;
    scratch[5] = slot.height;
    scratch[6] = i === 0 ? fireflyStrength : 0;
    scratch[7] = i === 0 && s.quarterMode ? 1 : 0;
    s.device.queue.writeBuffer(
      slot.downUniform,
      0,
      scratch.buffer,
      scratch.byteOffset,
      BLOOM_PARAMS_BYTES,
    );

    if (slot.upUniform) {
      const coarse = s.slots[i + 1] as MipSlot;
      scratch[0] = (0.5 / coarse.width) * radius;
      scratch[1] = (0.5 / coarse.height) * radius;
      scratch[2] = 1 / slot.width;
      scratch[3] = 1 / slot.height;
      scratch[4] = slot.width;
      scratch[5] = slot.height;
      scratch[6] = 0;
      scratch[7] = slot.upWeight;
      s.device.queue.writeBuffer(
        slot.upUniform,
        0,
        scratch.buffer,
        scratch.byteOffset,
        BLOOM_PARAMS_BYTES,
      );
    }
  }
}

function getOrCreateDownBindGroup(
  device: GPUDevice,
  cache: WeakMap<GPUTextureView, GPUBindGroup>,
  label: string,
  layout: GPUBindGroupLayout,
  sampler: GPUSampler,
  srcView: GPUTextureView,
  dstView: GPUTextureView,
  uniformBuf: GPUBuffer,
): GPUBindGroup {
  let bg = cache.get(srcView);
  if (!bg) {
    bg = device.createBindGroup({
      label,
      layout,
      entries: [
        { binding: 0, resource: srcView },
        { binding: 1, resource: sampler },
        { binding: 2, resource: dstView },
        { binding: 3, resource: { buffer: uniformBuf } },
      ],
    });
    cache.set(srcView, bg);
  }
  return bg;
}

function getOrCreateGateBindGroup(
  device: GPUDevice,
  cache: WeakMap<GPUBuffer, GPUBindGroup>,
  label: string,
  layout: GPUBindGroupLayout,
  frameUniforms: GPUBuffer,
  gateBaseBuf: GPUBuffer,
  indirectBuf: GPUBuffer,
): GPUBindGroup {
  let bg = cache.get(frameUniforms);
  if (!bg) {
    bg = device.createBindGroup({
      label,
      layout,
      entries: [
        { binding: 0, resource: { buffer: frameUniforms } },
        { binding: 1, resource: { buffer: gateBaseBuf } },
        { binding: 2, resource: { buffer: indirectBuf } },
      ],
    });
    cache.set(frameUniforms, bg);
  }
  return bg;
}

export function prepareBloomTargets(
  s: BloomRuntimeState,
  sourceView: GPUTextureView,
  width: number,
  height: number,
  fireflyStrength: number,
  radius: number,
  gateFrameUniforms: GPUBuffer | null,
  maxQuarterLevels?: number,
): GPUTextureView {
  s.seedDownActive = false;
  if (s.destroyed || !s.pipelines) {
    s.level0DownBindGroup = null;
    s.activeGateBindGroup = null;
    return sourceView;
  }
  const pipes = s.pipelines;
  flushRetiredBloomSlots(s);
  ensureBloomTargets(s, width, height, maxQuarterLevels);
  const safeFirefly = Number.isFinite(fireflyStrength)
    ? Math.max(0, fireflyStrength)
    : DEFAULT_FIREFLY_STRENGTH;
  const safeRadius = Number.isFinite(radius) ? Math.max(0.25, radius) : DEFAULT_BLOOM_RADIUS;
  uploadStepUniforms(s, safeFirefly, safeRadius);
  const level0 = s.slots[0] as MipSlot;
  s.level0DownBindGroup = getOrCreateDownBindGroup(
    s.device,
    s.level0DownBindGroups,
    'post.bloom.down.bg0',
    pipes.downLayout,
    s.sampler,
    sourceView,
    level0.downView,
    level0.downUniform,
  );
  s.activeGateBindGroup = gateFrameUniforms
    ? getOrCreateGateBindGroup(
        s.device,
        s.gateBindGroups,
        'post.bloom.gate',
        s.gateLayout,
        gateFrameUniforms,
        s.gateBaseBuf,
        s.indirectBuf,
      )
    : null;
  return resolvedBloomOutputView(s) ?? level0.downView;
}

export function prepareQuarterSeedTargets(
  s: BloomRuntimeState,
  seedView: GPUTextureView,
  sourceWidth: number,
  sourceHeight: number,
  seedWidth: number,
  seedHeight: number,
  gateFrameUniforms: GPUBuffer | null,
  maxQuarterLevels?: number,
): GPUTextureView {
  if (s.destroyed || !s.pipelines) {
    s.seedDownActive = false;
    s.seedDownBindGroup = null;
    s.activeGateBindGroup = null;
    return seedView;
  }
  const pipes = s.pipelines;
  flushRetiredBloomSlots(s);
  ensureBloomTargets(s, sourceWidth, sourceHeight, maxQuarterLevels);
  const dst = s.slots[s.slots.length - 1];
  if (!dst) {
    s.seedDownActive = false;
    s.seedDownBindGroup = null;
    s.activeGateBindGroup = null;
    return seedView;
  }
  if (!s.seedDownUniform) {
    s.seedDownUniform = s.device.createBuffer({
      label: 'post.bloom.seedDown.u',
      size: BLOOM_PARAMS_BYTES,
      usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
    });
  }
  if (gateFrameUniforms && !s.seedGateBaseBuf) {
    s.seedGateBaseBuf = s.device.createBuffer({
      label: 'post.bloom.seedGate.base',
      size: GATE_BASE_BYTES,
      usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
    });
  }
  const safeSeedW = Number.isFinite(seedWidth) ? Math.max(1, Math.floor(seedWidth)) : 1;
  const safeSeedH = Number.isFinite(seedHeight) ? Math.max(1, Math.floor(seedHeight)) : 1;
  if (
    s.seedDownSrcW !== safeSeedW ||
    s.seedDownSrcH !== safeSeedH ||
    s.seedDownDstW !== dst.width ||
    s.seedDownDstH !== dst.height
  ) {
    const scratch = s.scratch;
    scratch[0] = 1 / safeSeedW;
    scratch[1] = 1 / safeSeedH;
    scratch[2] = 1 / dst.width;
    scratch[3] = 1 / dst.height;
    scratch[4] = dst.width;
    scratch[5] = dst.height;
    scratch[6] = 0;
    scratch[7] = 0;
    s.device.queue.writeBuffer(
      s.seedDownUniform,
      0,
      scratch.buffer,
      scratch.byteOffset,
      BLOOM_PARAMS_BYTES,
    );
    s.seedDownWgX = Math.ceil(dst.width / BLOOM_WG_X);
    s.seedDownWgY = Math.ceil(dst.height / BLOOM_WG_Y);
    if (s.seedGateBaseBuf) {
      s.seedGateBaseScratch.fill(0);
      s.seedGateBaseScratch[0] = s.seedDownWgX;
      s.seedGateBaseScratch[1] = s.seedDownWgY;
      s.seedGateBaseScratch[2] = 1;
      s.device.queue.writeBuffer(s.seedGateBaseBuf, 0, s.seedGateBaseScratch);
    }
    s.seedDownSrcW = safeSeedW;
    s.seedDownSrcH = safeSeedH;
    s.seedDownDstW = dst.width;
    s.seedDownDstH = dst.height;
  } else if (s.seedGateBaseBuf && s.seedGateBaseScratch[0] !== s.seedDownWgX) {
    s.seedGateBaseScratch.fill(0);
    s.seedGateBaseScratch[0] = s.seedDownWgX;
    s.seedGateBaseScratch[1] = s.seedDownWgY;
    s.seedGateBaseScratch[2] = 1;
    s.device.queue.writeBuffer(s.seedGateBaseBuf, 0, s.seedGateBaseScratch);
  }

  s.seedDownBindGroup = getOrCreateDownBindGroup(
    s.device,
    s.seedDownBindGroups,
    'post.bloom.seedDown.bg',
    pipes.downLayout,
    s.sampler,
    seedView,
    dst.downView,
    s.seedDownUniform,
  );
  s.activeGateBindGroup =
    gateFrameUniforms && s.seedGateBaseBuf
      ? getOrCreateGateBindGroup(
          s.device,
          s.seedGateBindGroups,
          'post.bloom.seedGate',
          s.gateLayout,
          gateFrameUniforms,
          s.seedGateBaseBuf,
          s.indirectBuf,
        )
      : null;
  s.seedDownActive = true;
  return dst.downView;
}
