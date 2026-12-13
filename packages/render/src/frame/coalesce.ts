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

interface CoalescedGroupSlot {
  host: string;
  joined: string[];
  joinedCount: number;
}

function createRenderPassProxy(
  getTarget: () => GPURenderPassEncoder,
  onDraw: (() => void) | undefined,
  onPushDebug: () => void,
  onPopDebug: () => void,
  onEnd: () => void,
): GPURenderPassEncoder {
  return {
    get label(): string {
      return getTarget().label;
    },
    set label(v: string) {
      getTarget().label = v;
    },
    setPipeline: (pipeline: GPURenderPipeline) => {
      getTarget().setPipeline(pipeline);
    },
    setBindGroup: (
      index: GPUIndex32,
      bindGroup: GPUBindGroup | null,
      dynamicOffsetsData?: Uint32Array | Iterable<GPUBufferDynamicOffset>,
      dynamicOffsetsDataStart?: GPUSize64,
      dynamicOffsetsDataLength?: GPUSize32,
    ) => {
      const p = getTarget();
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
      getTarget().setVertexBuffer(slot, buffer, offset, size);
    },
    setIndexBuffer: (
      buffer: GPUBuffer,
      indexFormat: GPUIndexFormat,
      offset?: GPUSize64,
      size?: GPUSize64,
    ) => {
      getTarget().setIndexBuffer(buffer, indexFormat, offset, size);
    },
    draw: (
      vertexCount: GPUSize32,
      instanceCount?: GPUSize32,
      firstVertex?: GPUSize32,
      firstInstance?: GPUSize32,
    ) => {
      onDraw?.();
      getTarget().draw(vertexCount, instanceCount, firstVertex, firstInstance);
    },
    drawIndexed: (
      indexCount: GPUSize32,
      instanceCount?: GPUSize32,
      firstIndex?: GPUSize32,
      baseVertex?: GPUSignedOffset32,
      firstInstance?: GPUSize32,
    ) => {
      onDraw?.();
      getTarget().drawIndexed(indexCount, instanceCount, firstIndex, baseVertex, firstInstance);
    },
    drawIndirect: (indirectBuffer: GPUBuffer, indirectOffset: GPUSize64) => {
      onDraw?.();
      getTarget().drawIndirect(indirectBuffer, indirectOffset);
    },
    drawIndexedIndirect: (indirectBuffer: GPUBuffer, indirectOffset: GPUSize64) => {
      onDraw?.();
      getTarget().drawIndexedIndirect(indirectBuffer, indirectOffset);
    },
    setViewport: (
      x: number,
      y: number,
      width: number,
      height: number,
      minDepth: number,
      maxDepth: number,
    ) => {
      getTarget().setViewport(x, y, width, height, minDepth, maxDepth);
    },
    setScissorRect: (
      x: GPUIntegerCoordinate,
      y: GPUIntegerCoordinate,
      width: GPUIntegerCoordinate,
      height: GPUIntegerCoordinate,
    ) => {
      getTarget().setScissorRect(x, y, width, height);
    },
    setBlendConstant: (color: GPUColor) => {
      getTarget().setBlendConstant(color);
    },
    setStencilReference: (reference: GPUStencilValue) => {
      getTarget().setStencilReference(reference);
    },
    beginOcclusionQuery: (queryIndex: GPUSize32) => {
      getTarget().beginOcclusionQuery(queryIndex);
    },
    endOcclusionQuery: () => {
      getTarget().endOcclusionQuery();
    },
    executeBundles: (bundles: Iterable<GPURenderBundle>) => {
      onDraw?.();
      getTarget().executeBundles(bundles);
    },
    pushDebugGroup: (groupLabel: string) => {
      getTarget().pushDebugGroup(groupLabel);
      onPushDebug();
    },
    popDebugGroup: () => {
      getTarget().popDebugGroup();
      onPopDebug();
    },
    insertDebugMarker: (markerLabel: string) => {
      getTarget().insertDebugMarker(markerLabel);
    },
    end: onEnd,
  } as GPURenderPassEncoder;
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
  #activeReadOnlyDepth = false;
  #debugGroupDepth = 0;
  #currentPassName = '';
  #hostPassName = '';
  #hostSupportsTimer = false;
  readonly #joinedNames: string[] = [];
  #joinedCount = 0;
  #sharedDrawRecorded = false;
  readonly #frameGroups: CoalescedGroupSlot[] = [];
  #frameGroupCount = 0;
  readonly #sharedSlot: {
    encoder: GPURenderPassEncoder;
    hasDepth: boolean;
    hasReadOnlyDepth: boolean;
  } = {
    encoder: undefined as unknown as GPURenderPassEncoder,
    hasDepth: false,
    hasReadOnlyDepth: false,
  };
  readonly #passProxy: GPURenderPassEncoder;
  readonly #sharedPassProxy: GPURenderPassEncoder;
  readonly #encoderWrapper: GPUCommandEncoder;

  constructor() {
    const passTarget = (): GPURenderPassEncoder => {
      if (!this.#activePass || this.#activeEnded) {
        throw new Error('ColorPassCoalescer pass proxy used after render pass ended');
      }
      return this.#activePass;
    };

    const sharedTarget = (): GPURenderPassEncoder => {
      if (!this.#activePass || !this.#activeEnded) {
        throw new Error('ColorPassCoalescer shared pass proxy used outside an active shared pass');
      }
      return this.#activePass;
    };

    const recordSharedDraw = (): void => {
      if (this.#sharedDrawRecorded) return;
      this.#sharedDrawRecorded = true;
      const host = this.#hostPassName;
      const member = this.#currentPassName;
      if (!this.#hostSupportsTimer || !host || !member || member === host) return;
      for (let i = 0; i < this.#joinedCount; i++) {
        if (this.#joinedNames[i] === member) return;
      }
      this.#joinedNames[this.#joinedCount++] = member;
    };

    const pushDebug = (): void => {
      this.#debugGroupDepth++;
    };
    const popDebug = (): void => {
      if (this.#debugGroupDepth > 0) this.#debugGroupDepth--;
    };

    this.#passProxy = createRenderPassProxy(passTarget, undefined, pushDebug, popDebug, () => {
      if (this.#activePass && !this.#activeEnded) {
        this.#activeEnded = true;
      }
    });
    this.#sharedPassProxy = createRenderPassProxy(
      sharedTarget,
      recordSharedDraw,
      pushDebug,
      popDebug,
      () => {},
    );

    const rawEncoder = (): GPUCommandEncoder => {
      const enc = this.#rawEncoder;
      if (!enc) {
        throw new Error('ColorPassCoalescer encoder wrapper used outside an active frame');
      }
      return enc;
    };

    const flushAndRaw = (): GPUCommandEncoder => {
      this.flush();
      return rawEncoder();
    };

    // Direct monomorphic wrapper object (zero JS Proxy traps, zero rest-args allocations,
    // zero Reflect.get / Function.prototype.apply overhead on per-frame encoder calls, #736).
    this.#encoderWrapper = {
      get label(): string {
        return rawEncoder().label;
      },
      set label(v: string) {
        rawEncoder().label = v;
      },
      beginRenderPass: (descriptor: GPURenderPassDescriptor): GPURenderPassEncoder => {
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
          this.#activeReadOnlyDepth = descriptor.depthStencilAttachment?.depthReadOnly === true;
          this.#debugGroupDepth = 0;
          this.#hostPassName = this.#currentPassName;
          this.#hostSupportsTimer = descriptor.timestampWrites == null;
          this.#joinedCount = 0;
          this.#sharedDrawRecorded = false;
          return this.#passProxy;
        }
        return enc.beginRenderPass(descriptor);
      },
      beginComputePass: (descriptor?: GPUComputePassDescriptor): GPUComputePassEncoder => {
        const enc = flushAndRaw();
        return descriptor !== undefined ? enc.beginComputePass(descriptor) : enc.beginComputePass();
      },
      copyBufferToBuffer: (
        source: GPUBuffer,
        sourceOffsetOrDest: GPUSize64 | GPUBuffer,
        destOrSize?: GPUBuffer | GPUSize64,
        destinationOffset?: GPUSize64,
        size?: GPUSize64,
      ): undefined => {
        const enc = flushAndRaw();
        if (typeof sourceOffsetOrDest === 'number') {
          if (size !== undefined) {
            return enc.copyBufferToBuffer(
              source,
              sourceOffsetOrDest,
              destOrSize as GPUBuffer,
              destinationOffset as GPUSize64,
              size,
            );
          }
          return enc.copyBufferToBuffer(
            source,
            sourceOffsetOrDest,
            destOrSize as GPUBuffer,
            destinationOffset as GPUSize64,
          );
        }
        if (destOrSize !== undefined) {
          return enc.copyBufferToBuffer(source, sourceOffsetOrDest, destOrSize as GPUSize64);
        }
        return enc.copyBufferToBuffer(source, sourceOffsetOrDest);
      },
      copyBufferToTexture: (
        source: GPUTexelCopyBufferInfo,
        destination: GPUTexelCopyTextureInfo,
        copySize: GPUExtent3DStrict,
      ): undefined => flushAndRaw().copyBufferToTexture(source, destination, copySize),
      copyTextureToBuffer: (
        source: GPUTexelCopyTextureInfo,
        destination: GPUTexelCopyBufferInfo,
        copySize: GPUExtent3DStrict,
      ): undefined => flushAndRaw().copyTextureToBuffer(source, destination, copySize),
      copyTextureToTexture: (
        source: GPUTexelCopyTextureInfo,
        destination: GPUTexelCopyTextureInfo,
        copySize: GPUExtent3DStrict,
      ): undefined => flushAndRaw().copyTextureToTexture(source, destination, copySize),
      clearBuffer: (buffer: GPUBuffer, offset?: GPUSize64, size?: GPUSize64): undefined => {
        const enc = flushAndRaw();
        if (size !== undefined) return enc.clearBuffer(buffer, offset, size);
        if (offset !== undefined) return enc.clearBuffer(buffer, offset);
        return enc.clearBuffer(buffer);
      },
      resolveQuerySet: (
        querySet: GPUQuerySet,
        firstQuery: GPUSize32,
        queryCount: GPUSize32,
        destination: GPUBuffer,
        destinationOffset: GPUSize64,
      ): undefined =>
        flushAndRaw().resolveQuerySet(
          querySet,
          firstQuery,
          queryCount,
          destination,
          destinationOffset,
        ),
      pushDebugGroup: (groupLabel: string): undefined => flushAndRaw().pushDebugGroup(groupLabel),
      popDebugGroup: (): undefined => flushAndRaw().popDebugGroup(),
      insertDebugMarker: (markerLabel: string): undefined =>
        flushAndRaw().insertDebugMarker(markerLabel),
      finish: (descriptor?: GPUCommandBufferDescriptor): GPUCommandBuffer => {
        const enc = flushAndRaw();
        return descriptor !== undefined ? enc.finish(descriptor) : enc.finish();
      },
    } as GPUCommandEncoder;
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
    this.#activeReadOnlyDepth = false;
    this.#debugGroupDepth = 0;
    this.#currentPassName = '';
    this.#hostPassName = '';
    this.#hostSupportsTimer = false;
    this.#joinedCount = 0;
    this.#sharedDrawRecorded = false;
    this.#frameGroupCount = 0;
    this.#sharedSlot.encoder = undefined as unknown as GPURenderPassEncoder;
    this.#sharedSlot.hasDepth = false;
    this.#sharedSlot.hasReadOnlyDepth = false;
    return this.#encoderWrapper;
  }

  /** Sets the active logical render-pass name before encoding into `ctx.encoder` / `ctx.sharedColorPass`. */
  setActivePassName(name: string): void {
    this.#currentPassName = name;
  }

  /** Number of coalesced host groups recorded so far in the current frame. */
  get activeGroupCount(): number {
    return this.#frameGroupCount;
  }

  /** Host pass name at `index` in `[0, activeGroupCount)`. */
  groupHostAt(index: number): string {
    return this.#frameGroups[index]?.host ?? '';
  }

  /** Number of joined downstream passes for the host group at `index`. */
  groupJoinedCountAt(index: number): number {
    return this.#frameGroups[index]?.joinedCount ?? 0;
  }

  /** Joined downstream pass name at `(groupIndex, memberIndex)`. */
  groupJoinedAt(groupIndex: number, memberIndex: number): string {
    return this.#frameGroups[groupIndex]?.joined[memberIndex] ?? '';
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
    this.#sharedDrawRecorded = false;
    this.#sharedSlot.encoder = this.#sharedPassProxy;
    this.#sharedSlot.hasDepth = this.#activeHasDepth;
    this.#sharedSlot.hasReadOnlyDepth = this.#activeReadOnlyDepth;
    return this.#sharedSlot;
  }

  #commitOpenHostGroup(): void {
    const host = this.#hostPassName;
    const joinedCount = this.#joinedCount;
    const supportsTimer = this.#hostSupportsTimer;
    this.#hostPassName = '';
    this.#hostSupportsTimer = false;
    this.#joinedCount = 0;
    this.#sharedDrawRecorded = false;
    if (!supportsTimer || !host || joinedCount <= 0) return;

    let slot: CoalescedGroupSlot | undefined;
    for (let i = 0; i < this.#frameGroupCount; i++) {
      const candidate = this.#frameGroups[i];
      if (candidate && candidate.host === host) {
        slot = candidate;
        break;
      }
    }
    if (!slot) {
      if (this.#frameGroupCount >= this.#frameGroups.length) {
        this.#frameGroups.push({ host: '', joined: [], joinedCount: 0 });
      }
      slot = this.#frameGroups[this.#frameGroupCount++] as CoalescedGroupSlot;
      slot.host = host;
      slot.joinedCount = 0;
    }
    for (let j = 0; j < joinedCount; j++) {
      const member = this.#joinedNames[j] ?? '';
      if (!member) continue;
      let seen = false;
      for (let k = 0; k < slot.joinedCount; k++) {
        if (slot.joined[k] === member) {
          seen = true;
          break;
        }
      }
      if (!seen) slot.joined[slot.joinedCount++] = member;
    }
  }

  /** Ends any deferred `GPURenderPassEncoder` immediately. Safe when idle. */
  flush(): void {
    this.#commitOpenHostGroup();
    const p = this.#activePass;
    this.#activePass = null;
    this.#activeEnded = false;
    this.#activeHasDepth = false;
    this.#activeReadOnlyDepth = false;
    this.#debugGroupDepth = 0;
    this.#sharedSlot.encoder = undefined as unknown as GPURenderPassEncoder;
    this.#sharedSlot.hasDepth = false;
    this.#sharedSlot.hasReadOnlyDepth = false;
    if (!p) return;
    p.end();
  }

  /** Drops state on frame abort or completion without calling `.end()` on an errored pass. */
  abandon(): void {
    this.#activePass = null;
    this.#activeEnded = false;
    this.#activeHasDepth = false;
    this.#activeReadOnlyDepth = false;
    this.#debugGroupDepth = 0;
    this.#deferEligible = false;
    this.#currentPassName = '';
    this.#hostPassName = '';
    this.#hostSupportsTimer = false;
    this.#joinedCount = 0;
    this.#sharedDrawRecorded = false;
    this.#frameGroupCount = 0;
    this.#rawEncoder = null;
    this.#colorView = null;
    this.#depthView = null;
    this.#sharedSlot.encoder = undefined as unknown as GPURenderPassEncoder;
    this.#sharedSlot.hasDepth = false;
    this.#sharedSlot.hasReadOnlyDepth = false;
  }
}
