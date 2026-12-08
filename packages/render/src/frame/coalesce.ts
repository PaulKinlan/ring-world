// Defers `GPURenderPassEncoder.end()` on eligible full-res `ctx.colorView` passes across
// consecutive post-opaque render passes so overlay passes (`MicroLifePass`) can append draws
// into the open TBDR tile pass instead of opening an extra `rgba16float` load/store pass (#736).
import type { SharedColorPass } from './hifi-hooks.ts';

function isCoalesceableDescriptor(
  descriptor: GPURenderPassDescriptor,
  colorView: GPUTextureView,
  depthView: GPUTextureView,
): boolean {
  if (descriptor.occlusionQuerySet != null || descriptor.maxDrawCount !== undefined) return false;
  let idx = 0;
  let colorMatch: GPURenderPassColorAttachment | null = null;
  for (const attachment of descriptor.colorAttachments) {
    if (attachment != null) {
      if (idx !== 0) return false;
      colorMatch = attachment;
    }
    idx++;
  }
  if (!colorMatch || colorMatch.view !== colorView) return false;
  if (colorMatch.storeOp !== 'store' || colorMatch.resolveTarget != null) return false;

  const ds = descriptor.depthStencilAttachment;
  if (ds != null) {
    if (ds.view !== depthView) return false;
    if (ds.depthStoreOp === 'discard') return false;
    if (ds.stencilLoadOp !== undefined || ds.stencilStoreOp !== undefined) return false;
  }
  return true;
}

/**
 * Zero-per-frame-allocation command-encoder wrapper that keeps eligible `ctx.colorView`
 * render passes open across adjacent passes until a non-coalesceable encoder command or
 * pass boundary requires flushing `.end()`.
 */
export class ColorPassCoalescer {
  #rawEncoder: GPUCommandEncoder | null = null;
  #colorView: GPUTextureView | null = null;
  #depthView: GPUTextureView | null = null;
  #deferEligible = false;
  #activePass: GPURenderPassEncoder | null = null;
  #activeEnded = false;
  #activeHasDepth = false;
  #debugGroupDepth = 0;
  readonly #sharedSlot: { encoder: GPURenderPassEncoder; hasDepth: boolean } = {
    encoder: undefined as unknown as GPURenderPassEncoder,
    hasDepth: false,
  };
  readonly #passProxy: GPURenderPassEncoder;
  readonly #encoderProxy: GPUCommandEncoder;
  readonly #wrappedFlushOps = new Map<string | symbol, (...args: unknown[]) => unknown>();

  constructor() {
    this.#passProxy = {
      get label(): string {
        return passTarget().label;
      },
      set label(v: string) {
        passTarget().label = v;
      },
      setPipeline: (pipeline: GPURenderPipeline) => {
        passTarget().setPipeline(pipeline);
      },
      setBindGroup: (
        index: GPUIndex32,
        bindGroup: GPUBindGroup | null,
        dynamicOffsetsData?: Uint32Array | Iterable<GPUBufferDynamicOffset>,
        dynamicOffsetsDataStart?: GPUSize64,
        dynamicOffsetsDataLength?: GPUSize32,
      ) => {
        const p = passTarget();
        if (dynamicOffsetsDataStart !== undefined && dynamicOffsetsDataLength !== undefined) {
          p.setBindGroup(
            index,
            bindGroup,
            dynamicOffsetsData as Uint32Array,
            dynamicOffsetsDataStart,
            dynamicOffsetsDataLength,
          );
        } else if (dynamicOffsetsData !== undefined) {
          p.setBindGroup(index, bindGroup, dynamicOffsetsData as Iterable<GPUBufferDynamicOffset>);
        } else {
          p.setBindGroup(index, bindGroup);
        }
      },
      setVertexBuffer: (
        slot: GPUIndex32,
        buffer: GPUBuffer | null,
        offset?: GPUSize64,
        size?: GPUSize64,
      ) => {
        passTarget().setVertexBuffer(slot, buffer, offset, size);
      },
      setIndexBuffer: (
        buffer: GPUBuffer,
        indexFormat: GPUIndexFormat,
        offset?: GPUSize64,
        size?: GPUSize64,
      ) => {
        passTarget().setIndexBuffer(buffer, indexFormat, offset, size);
      },
      draw: (
        vertexCount: GPUSize32,
        instanceCount?: GPUSize32,
        firstVertex?: GPUSize32,
        firstInstance?: GPUSize32,
      ) => {
        passTarget().draw(vertexCount, instanceCount, firstVertex, firstInstance);
      },
      drawIndexed: (
        indexCount: GPUSize32,
        instanceCount?: GPUSize32,
        firstIndex?: GPUSize32,
        baseVertex?: GPUSignedOffset32,
        firstInstance?: GPUSize32,
      ) => {
        passTarget().drawIndexed(indexCount, instanceCount, firstIndex, baseVertex, firstInstance);
      },
      drawIndirect: (indirectBuffer: GPUBuffer, indirectOffset: GPUSize64) => {
        passTarget().drawIndirect(indirectBuffer, indirectOffset);
      },
      drawIndexedIndirect: (indirectBuffer: GPUBuffer, indirectOffset: GPUSize64) => {
        passTarget().drawIndexedIndirect(indirectBuffer, indirectOffset);
      },
      setViewport: (
        x: number,
        y: number,
        width: number,
        height: number,
        minDepth: number,
        maxDepth: number,
      ) => {
        passTarget().setViewport(x, y, width, height, minDepth, maxDepth);
      },
      setScissorRect: (
        x: GPUIntegerCoordinate,
        y: GPUIntegerCoordinate,
        width: GPUIntegerCoordinate,
        height: GPUIntegerCoordinate,
      ) => {
        passTarget().setScissorRect(x, y, width, height);
      },
      setBlendConstant: (color: GPUColor) => {
        passTarget().setBlendConstant(color);
      },
      setStencilReference: (reference: GPUStencilValue) => {
        passTarget().setStencilReference(reference);
      },
      beginOcclusionQuery: (queryIndex: GPUSize32) => {
        passTarget().beginOcclusionQuery(queryIndex);
      },
      endOcclusionQuery: () => {
        passTarget().endOcclusionQuery();
      },
      executeBundles: (bundles: Iterable<GPURenderBundle>) => {
        passTarget().executeBundles(bundles);
      },
      pushDebugGroup: (groupLabel: string) => {
        passTarget().pushDebugGroup(groupLabel);
        this.#debugGroupDepth++;
      },
      popDebugGroup: () => {
        passTarget().popDebugGroup();
        if (this.#debugGroupDepth > 0) this.#debugGroupDepth--;
      },
      insertDebugMarker: (markerLabel: string) => {
        passTarget().insertDebugMarker(markerLabel);
      },
      end: () => {
        if (this.#activePass && !this.#activeEnded) {
          this.#activeEnded = true;
        }
      },
    } as GPURenderPassEncoder;

    const passTarget = (): GPURenderPassEncoder => {
      if (!this.#activePass || this.#activeEnded) {
        throw new Error('ColorPassCoalescer pass proxy used after render pass ended');
      }
      return this.#activePass;
    };

    const flushMethods = [
      'beginComputePass',
      'copyBufferToBuffer',
      'copyBufferToTexture',
      'copyTextureToBuffer',
      'copyTextureToTexture',
      'clearBuffer',
      'resolveQuerySet',
      'pushDebugGroup',
      'popDebugGroup',
      'insertDebugMarker',
      'finish',
    ] as const;
    for (const name of flushMethods) {
      this.#wrappedFlushOps.set(name, (...args: unknown[]) => {
        this.flush();
        const enc = this.#rawEncoder;
        if (!enc) {
          throw new Error('ColorPassCoalescer encoder wrapper used outside an active frame');
        }
        const fn = Reflect.get(enc, name, enc) as (...a: unknown[]) => unknown;
        return fn.apply(enc, args);
      });
    }

    const beginRenderPass = (descriptor: GPURenderPassDescriptor): GPURenderPassEncoder => {
      const enc = this.#rawEncoder;
      const colorView = this.#colorView;
      const depthView = this.#depthView;
      if (!enc || !colorView || !depthView) {
        throw new Error('ColorPassCoalescer encoder wrapper used outside an active frame');
      }
      this.flush();
      if (this.#deferEligible && isCoalesceableDescriptor(descriptor, colorView, depthView)) {
        const pass = enc.beginRenderPass(descriptor);
        this.#activePass = pass;
        this.#activeEnded = false;
        this.#activeHasDepth = descriptor.depthStencilAttachment != null;
        this.#debugGroupDepth = 0;
        return this.#passProxy;
      }
      return enc.beginRenderPass(descriptor);
    };

    this.#encoderProxy = new Proxy({} as GPUCommandEncoder, {
      get: (_target, prop) => {
        if (prop === 'beginRenderPass') return beginRenderPass;
        const wrapped = this.#wrappedFlushOps.get(prop);
        if (wrapped) return wrapped;
        const enc = this.#rawEncoder;
        if (!enc) {
          throw new Error('ColorPassCoalescer encoder wrapper used outside an active frame');
        }
        const value: unknown = Reflect.get(enc, prop, enc);
        return typeof value === 'function' ? value.bind(enc) : value;
      },
      set: (_target, prop, value) => {
        const enc = this.#rawEncoder;
        if (!enc) return false;
        return Reflect.set(enc, prop, value, enc);
      },
    });
  }

  /** Starts a frame and returns the wrapped encoder to assign to `ctx.encoder`. */
  begin(
    encoder: GPUCommandEncoder,
    colorView: GPUTextureView,
    depthView: GPUTextureView,
  ): GPUCommandEncoder {
    this.#rawEncoder = encoder;
    this.#colorView = colorView;
    this.#depthView = depthView;
    this.#deferEligible = false;
    this.#activePass = null;
    this.#activeEnded = false;
    this.#activeHasDepth = false;
    this.#debugGroupDepth = 0;
    this.#sharedSlot.encoder = undefined as unknown as GPURenderPassEncoder;
    this.#sharedSlot.hasDepth = false;
    return this.#encoderProxy;
  }

  /** Marks whether `beginRenderPass` calls during the upcoming pass may remain open after `end()`. */
  setEligible(eligible: boolean): void {
    this.#deferEligible = eligible;
  }

  /**
   * Returns the open deferred `ctx.colorView` pass if a preceding eligible pass opened and
   * ended it cleanly; returns `undefined` (and flushes if unended or debug groups unbalanced) otherwise.
   */
  currentSharedPass(): SharedColorPass | undefined {
    if (!this.#activePass) return undefined;
    if (!this.#activeEnded || this.#debugGroupDepth !== 0) {
      // Defensive flush if a pass returned without calling end() or left a debug group open.
      this.flush();
      return undefined;
    }
    this.#sharedSlot.encoder = this.#activePass;
    this.#sharedSlot.hasDepth = this.#activeHasDepth;
    return this.#sharedSlot;
  }

  /** Ends any deferred `GPURenderPassEncoder` immediately. Safe when idle. */
  flush(): void {
    const p = this.#activePass;
    this.#activePass = null;
    this.#activeEnded = false;
    this.#activeHasDepth = false;
    this.#debugGroupDepth = 0;
    this.#sharedSlot.encoder = undefined as unknown as GPURenderPassEncoder;
    this.#sharedSlot.hasDepth = false;
    if (!p) return;
    p.end();
  }

  /** Drops state on frame abort or completion without calling `.end()` on an errored pass. */
  abandon(): void {
    this.#activePass = null;
    this.#activeEnded = false;
    this.#activeHasDepth = false;
    this.#debugGroupDepth = 0;
    this.#deferEligible = false;
    this.#rawEncoder = null;
    this.#colorView = null;
    this.#depthView = null;
    this.#sharedSlot.encoder = undefined as unknown as GPURenderPassEncoder;
    this.#sharedSlot.hasDepth = false;
  }
}
