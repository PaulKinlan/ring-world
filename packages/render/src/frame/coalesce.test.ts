import { describe, expect, it } from 'vitest';
import { ColorPassCoalescer } from './coalesce.ts';
import { resolveSharedColorPipeline, type SharedColorPass } from './hifi-hooks.ts';

function makeMockEncoder() {
  const events: string[] = [];
  let passId = 0;

  const encoder = {
    label: 'mock-enc',
    beginRenderPass(desc: GPURenderPassDescriptor) {
      const id = ++passId;
      events.push(`beginRP:${desc.label ?? id}:${id}`);
      const calls: string[] = [];
      return {
        label: desc.label ?? `rp-${id}`,
        setPipeline() {
          calls.push('setPipeline');
          events.push(`setPipeline:${id}`);
        },
        setBindGroup() {
          calls.push('setBindGroup');
          events.push(`setBindGroup:${id}`);
        },
        setVertexBuffer() {
          events.push(`setVertexBuffer:${id}`);
        },
        setIndexBuffer() {
          events.push(`setIndexBuffer:${id}`);
        },
        draw(v: number, inst?: number) {
          events.push(`draw:${id}:${v}x${inst ?? 1}`);
        },
        drawIndexed() {
          events.push(`drawIndexed:${id}`);
        },
        drawIndirect() {
          events.push(`drawIndirect:${id}`);
        },
        drawIndexedIndirect() {
          events.push(`drawIndexedIndirect:${id}`);
        },
        setViewport(x: number, y: number, w: number, h: number) {
          events.push(`setViewport:${id}:${x},${y},${w},${h}`);
        },
        setScissorRect(x: number, y: number, w: number, h: number) {
          events.push(`setScissorRect:${id}:${x},${y},${w},${h}`);
        },
        setBlendConstant() {},
        setStencilReference() {},
        beginOcclusionQuery() {},
        endOcclusionQuery() {},
        executeBundles() {},
        pushDebugGroup() {},
        popDebugGroup() {},
        insertDebugMarker() {},
        end() {
          events.push(`endRP:${id}`);
        },
      } as unknown as GPURenderPassEncoder;
    },
    beginComputePass(desc?: GPUComputePassDescriptor) {
      events.push(`beginCP:${desc?.label ?? 'cp'}`);
      return { end() {} } as unknown as GPUComputePassEncoder;
    },
    copyBufferToBuffer(...args: unknown[]) {
      events.push(`copyB2B:${args.length}`);
    },
    copyBufferToTexture() {
      events.push('copyB2T');
    },
    copyTextureToBuffer() {
      events.push('copyT2B');
    },
    copyTextureToTexture() {
      events.push('copyT2T');
    },
    clearBuffer(...args: unknown[]) {
      events.push(`clearBuffer:${args.length}`);
    },
    resolveQuerySet() {
      events.push('resolveQuerySet');
    },
    pushDebugGroup(label: string) {
      events.push(`encPush:${label}`);
    },
    popDebugGroup() {
      events.push('encPop');
    },
    insertDebugMarker(label: string) {
      events.push(`encMark:${label}`);
    },
    finish() {
      events.push('finish');
      return {} as GPUCommandBuffer;
    },
  } as unknown as GPUCommandEncoder;

  return { encoder, events };
}

describe('ColorPassCoalescer (#736)', () => {
  const colorView = {} as GPUTextureView;
  const depthView = {} as GPUTextureView;
  const otherView = {} as GPUTextureView;

  it('defers end() on eligible ctx.colorView pass, shares encoder, and flushes on compute/non-matching pass', () => {
    const { encoder, events } = makeMockEncoder();
    const coalescer = new ColorPassCoalescer();
    const wrapped = coalescer.begin(encoder, colorView, depthView);

    coalescer.setEligible(true);
    const rp = wrapped.beginRenderPass({
      label: 'clouds composite',
      colorAttachments: [{ view: colorView, loadOp: 'load', storeOp: 'store' }],
    });
    rp.draw(3);
    rp.end();

    // Underlying render pass must still be open so the next pass can draw into it.
    expect(events).toEqual(['beginRP:clouds composite:1', 'draw:1:3x1']);
    expect(() => rp.draw(3)).toThrow(/used after render pass ended/);

    const shared = coalescer.currentSharedPass();
    expect(shared).toBeDefined();
    expect(shared?.hasDepth).toBe(false);
    expect(shared?.hasReadOnlyDepth).toBe(false);
    shared?.encoder.draw(6, 384);

    // An incompatible pass or compute pass flushes endRP:1 strictly before running.
    wrapped.beginComputePass({ label: 'post' });
    expect(events).toEqual([
      'beginRP:clouds composite:1',
      'draw:1:3x1',
      'draw:1:6x384',
      'endRP:1',
      'beginCP:post',
    ]);
    expect(coalescer.currentSharedPass()).toBeUndefined();
  });

  it('exposes hasDepth=true when depthView is attached and flushes on depth-discard / other targets / flush()', () => {
    const { encoder, events } = makeMockEncoder();
    const coalescer = new ColorPassCoalescer();
    const wrapped = coalescer.begin(encoder, colorView, depthView);

    coalescer.setEligible(true);
    const rp1 = wrapped.beginRenderPass({
      label: 'atmo',
      colorAttachments: [{ view: colorView, loadOp: 'load', storeOp: 'store' }],
      depthStencilAttachment: { view: depthView, depthReadOnly: true },
    });
    rp1.draw(3);
    rp1.end();

    const shared = coalescer.currentSharedPass();
    expect(shared?.hasDepth).toBe(true);
    expect(shared?.hasReadOnlyDepth).toBe(true);
    shared?.encoder.draw(6, 192);

    const depthlessPipe = {} as GPURenderPipeline;
    const roPipe = {} as GPURenderPipeline;
    expect(resolveSharedColorPipeline(shared, depthlessPipe, roPipe)).toBe(roPipe);
    expect(resolveSharedColorPipeline(shared, depthlessPipe, null)).toBeNull();

    // Second render pass targeting another view must flush rp1 first and NOT be deferred.
    const rp2 = wrapped.beginRenderPass({
      label: 'resolve',
      colorAttachments: [{ view: otherView, loadOp: 'clear', storeOp: 'store' }],
    });
    rp2.end();
    expect(coalescer.currentSharedPass()).toBeUndefined();

    // storeOp='discard' or depthStoreOp='discard' or ineligible must end immediately.
    coalescer.setEligible(false);
    const rp3 = wrapped.beginRenderPass({
      label: 'terrain',
      colorAttachments: [{ view: colorView, loadOp: 'load', storeOp: 'store' }],
    });
    rp3.end();
    expect(coalescer.currentSharedPass()).toBeUndefined();

    coalescer.setEligible(true);
    const rp4 = wrapped.beginRenderPass({
      label: 'discard-depth',
      colorAttachments: [{ view: colorView, loadOp: 'load', storeOp: 'store' }],
      depthStencilAttachment: {
        view: depthView,
        depthLoadOp: 'load',
        depthStoreOp: 'discard',
      },
    });
    rp4.end();
    expect(coalescer.currentSharedPass()).toBeUndefined();

    expect(events).toEqual([
      'beginRP:atmo:1',
      'draw:1:3x1',
      'draw:1:6x192',
      'endRP:1',
      'beginRP:resolve:2',
      'endRP:2',
      'beginRP:terrain:3',
      'endRP:3',
      'beginRP:discard-depth:4',
      'endRP:4',
    ]);
  });

  it('flushes defensively if owner forgot end(), and abandon() drops without calling end()', () => {
    const { encoder, events } = makeMockEncoder();
    const coalescer = new ColorPassCoalescer();
    const wrapped = coalescer.begin(encoder, colorView, depthView);

    coalescer.setEligible(true);
    wrapped.beginRenderPass({
      label: 'unended',
      colorAttachments: [{ view: colorView, loadOp: 'load', storeOp: 'store' }],
    });
    expect(coalescer.currentSharedPass()).toBeUndefined();
    expect(events).toEqual(['beginRP:unended:1', 'endRP:1']);

    // If an error occurs inside a pass before end(), abandon() leaves no dangling state or extra end().
    wrapped.beginRenderPass({
      label: 'aborted',
      colorAttachments: [{ view: colorView, loadOp: 'load', storeOp: 'store' }],
    });
    coalescer.abandon();
    expect(coalescer.currentSharedPass()).toBeUndefined();
    expect(events).toEqual(['beginRP:unended:1', 'endRP:1', 'beginRP:aborted:2']);
  });

  it('rejects non-slot-0 colorAttachments, maxDrawCount, unbalanced debug groups, and clears sharedSlot on flush/abandon (#802)', () => {
    const { encoder, events } = makeMockEncoder();
    const coalescer = new ColorPassCoalescer();
    const wrapped = coalescer.begin(encoder, colorView, depthView);
    coalescer.setEligible(true);

    // Sparse colorAttachments with colorView at index 1 must NOT coalesce.
    const rpSlot1 = wrapped.beginRenderPass({
      label: 'slot1',
      colorAttachments: [null, { view: colorView, loadOp: 'load', storeOp: 'store' }],
    });
    rpSlot1.end();
    expect(coalescer.currentSharedPass()).toBeUndefined();

    // Tight maxDrawCount must NOT coalesce.
    const rpMaxDraw = wrapped.beginRenderPass({
      label: 'max-draw',
      maxDrawCount: 1,
      colorAttachments: [{ view: colorView, loadOp: 'load', storeOp: 'store' }],
    });
    rpMaxDraw.end();
    expect(coalescer.currentSharedPass()).toBeUndefined();

    // Unbalanced pushDebugGroup flushes defensively in currentSharedPass().
    const rpUnbalanced = wrapped.beginRenderPass({
      label: 'unbalanced-dg',
      colorAttachments: [{ view: colorView, loadOp: 'load', storeOp: 'store' }],
    });
    rpUnbalanced.pushDebugGroup('leaked');
    rpUnbalanced.end();
    expect(coalescer.currentSharedPass()).toBeUndefined();

    // Balanced pushDebugGroup/popDebugGroup shares cleanly, and flush()/abandon() clear sharedSlot.encoder.
    const rpBalanced = wrapped.beginRenderPass({
      label: 'balanced-dg',
      colorAttachments: [{ view: colorView, loadOp: 'load', storeOp: 'store' }],
    });
    rpBalanced.pushDebugGroup('ok');
    rpBalanced.popDebugGroup();
    rpBalanced.end();
    const shared = coalescer.currentSharedPass();
    expect(shared?.encoder).toBeDefined();
    coalescer.flush();
    expect(shared?.encoder).toBeUndefined();
    expect(shared?.hasDepth).toBe(false);

    expect(events).toEqual([
      'beginRP:slot1:1',
      'endRP:1',
      'beginRP:max-draw:2',
      'endRP:2',
      'beginRP:unbalanced-dg:3',
      'endRP:3',
      'beginRP:balanced-dg:4',
      'endRP:4',
    ]);
  });

  it('forwards all direct GPUCommandEncoder methods, label accessors, and flushes deferred pass before copies/queries (#736)', () => {
    const { encoder, events } = makeMockEncoder();
    const coalescer = new ColorPassCoalescer();
    const wrapped = coalescer.begin(encoder, colorView, depthView);
    expect(wrapped.label).toBe('mock-enc');
    wrapped.label = 'updated-enc';
    expect(encoder.label).toBe('updated-enc');

    coalescer.setEligible(true);
    const rp = wrapped.beginRenderPass({
      label: 'sky',
      colorAttachments: [{ view: colorView, loadOp: 'load', storeOp: 'store' }],
    });
    rp.end();

    const buf = {} as GPUBuffer;
    const qs = {} as GPUQuerySet;
    wrapped.copyBufferToBuffer(buf, 0, buf, 16, 64);
    wrapped.copyBufferToBuffer(buf, buf, 32);
    wrapped.copyBufferToBuffer(buf, buf);
    wrapped.copyBufferToTexture(
      { buffer: buf },
      { texture: {} as GPUTexture },
      { width: 1, height: 1 },
    );
    wrapped.copyTextureToBuffer(
      { texture: {} as GPUTexture },
      { buffer: buf },
      { width: 1, height: 1 },
    );
    wrapped.copyTextureToTexture(
      { texture: {} as GPUTexture },
      { texture: {} as GPUTexture },
      { width: 1, height: 1 },
    );
    wrapped.clearBuffer(buf);
    wrapped.clearBuffer(buf, 8, 16);
    wrapped.resolveQuerySet(qs, 0, 2, buf, 0);
    wrapped.pushDebugGroup('g');
    wrapped.insertDebugMarker('m');
    wrapped.popDebugGroup();
    wrapped.finish();

    expect(events).toEqual([
      'beginRP:sky:1',
      'endRP:1',
      'copyB2B:5',
      'copyB2B:3',
      'copyB2B:2',
      'copyB2T',
      'copyT2B',
      'copyT2T',
      'clearBuffer:1',
      'clearBuffer:3',
      'resolveQuerySet',
      'encPush:g',
      'encMark:m',
      'encPop',
      'finish',
    ]);

    coalescer.abandon();
    expect(() => wrapped.beginComputePass()).toThrow(/outside an active frame/);
  });

  it('marks writable depth passes hasReadOnlyDepth=false and rejects read-only coalescing (#2080)', () => {
    const { encoder } = makeMockEncoder();
    const coalescer = new ColorPassCoalescer();
    const wrapped = coalescer.begin(encoder, colorView, depthView);
    coalescer.setEligible(true);

    const rp = wrapped.beginRenderPass({
      label: 'water',
      colorAttachments: [{ view: colorView, loadOp: 'load', storeOp: 'store' }],
      depthStencilAttachment: {
        view: depthView,
        depthLoadOp: 'load',
        depthStoreOp: 'store',
      },
    });
    rp.end();

    const shared: SharedColorPass | undefined = coalescer.currentSharedPass();
    expect(shared?.hasDepth).toBe(true);
    expect(shared?.hasReadOnlyDepth).toBe(false);

    const depthlessPipe = {} as GPURenderPipeline;
    const roPipe = {} as GPURenderPipeline;
    expect(resolveSharedColorPipeline(shared, depthlessPipe, roPipe)).toBeNull();
    expect(
      resolveSharedColorPipeline(
        { encoder: {} as GPURenderPassEncoder, hasDepth: false },
        depthlessPipe,
        roPipe,
      ),
    ).toBe(depthlessPipe);

    coalescer.flush();
    expect(shared?.hasReadOnlyDepth).toBe(false);
    expect(resolveSharedColorPipeline(shared, depthlessPipe, roPipe)).toBeNull();
  });

  it('tracks coalesced host -> joined draw membership while preserving batching and skipping drawless or abandoned passes (#5746)', () => {
    const { encoder, events } = makeMockEncoder();
    const coalescer = new ColorPassCoalescer();
    const wrapped = coalescer.begin(encoder, colorView, depthView);
    coalescer.setEligible(true);

    coalescer.setActivePassName('fauna');
    const faunaPass = wrapped.beginRenderPass({
      label: 'fauna',
      colorAttachments: [{ view: colorView, loadOp: 'load', storeOp: 'store' }],
      depthStencilAttachment: { view: depthView, depthLoadOp: 'load', depthStoreOp: 'store' },
    });
    faunaPass.draw(12, 4);
    faunaPass.end();

    // A downstream pass that only sets viewport/pipeline without drawing is not falsely recorded.
    coalescer.setActivePassName('idle-overlay');
    const idleShared = coalescer.currentSharedPass();
    idleShared?.encoder.setViewport(0, 0, 100, 100, 0, 1);

    // Downstream passes that actually draw into sharedColorPass join the host pass once each.
    coalescer.setActivePassName('sky');
    const skyShared = coalescer.currentSharedPass();
    skyShared?.encoder.draw(3);
    skyShared?.encoder.draw(3);

    coalescer.setActivePassName('sky-delighters');
    const delightersShared = coalescer.currentSharedPass();
    delightersShared?.encoder.drawIndexed(6, 2);

    // A host pass with its own caller-supplied timestampWrites is not counted as timer-owned.
    coalescer.setActivePassName('custom-timed');
    const customPass = wrapped.beginRenderPass({
      label: 'custom',
      timestampWrites: {} as GPURenderPassTimestampWrites,
      colorAttachments: [{ view: colorView, loadOp: 'load', storeOp: 'store' }],
    });
    customPass.end();
    coalescer.setActivePassName('after-custom');
    coalescer.currentSharedPass()?.encoder.draw(3);

    coalescer.setActivePassName('');
    coalescer.flush();

    expect(coalescer.activeGroupCount).toBe(1);
    expect(coalescer.groupHostAt(0)).toBe('fauna');
    expect(coalescer.groupJoinedCountAt(0)).toBe(2);
    expect(coalescer.groupJoinedAt(0, 0)).toBe('sky');
    expect(coalescer.groupJoinedAt(0, 1)).toBe('sky-delighters');
    expect(events.filter((e) => e.startsWith('beginRP:fauna'))).toHaveLength(1);
    expect(events.filter((e) => e.startsWith('endRP:1'))).toHaveLength(1);

    // abandon() drops any active frame groups without committing incomplete passes.
    coalescer.abandon();
    expect(coalescer.activeGroupCount).toBe(0);
  });
});
