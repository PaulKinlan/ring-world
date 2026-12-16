// Compute-pass gating, async specialized pipeline compilation, and mip dispatch helpers for BloomPyramid.
import { type BloomRuntimeState, INDIRECT_STRIDE_BYTES, type MipSlot } from './bloom-shaders.ts';
import type { BloomPipelines } from './pipeline-init.ts';

export function dispatchBloomGatePass(pass: GPUComputePassEncoder, s: BloomRuntimeState): void {
  const pipes = s.pipelines;
  if (s.destroyed || !pipes) return;
  if (s.seedDownActive) {
    if (!s.seedDownBindGroup || !s.activeGateBindGroup) return;
    pass.setPipeline(pipes.gatePipeline);
    pass.setBindGroup(0, s.activeGateBindGroup);
    pass.dispatchWorkgroups(1);
    return;
  }
  if (!s.slots[0] || !s.level0DownBindGroup || !s.activeGateBindGroup) return;
  // Zero all pyramid workgroup counts on the GPU whenever frame.artDials.z <= 0.
  pass.setPipeline(pipes.gatePipeline);
  pass.setBindGroup(0, s.activeGateBindGroup);
  pass.dispatchWorkgroups(1);
}

function resolveDownFirstPipeline(s: BloomRuntimeState, pipes: BloomPipelines): GPUComputePipeline {
  const hasFirefly = s.lastFirefly > 0;
  const slot = (s.quarterMode ? 2 : 0) | (hasFirefly ? 1 : 0);
  const cached = s.downFirstSpec[slot];
  if (cached) return cached;

  const createAsync = s.device.createComputePipelineAsync;
  if (typeof createAsync === 'function' && !s.downFirstSpecPending[slot]) {
    s.downFirstSpecPending[slot] = true;
    const p = createAsync
      .call(s.device, {
        label: `post.bloom.downFirst.spec-${slot}`,
        layout: pipes.downPipeLayout,
        compute: {
          module: pipes.module,
          entryPoint: 'csDownFirst',
          constants: {
            BL_USE_SPEC: 1,
            BL_QUARTER_BOX: s.quarterMode ? 1 : 0,
            BL_HAS_FIREFLY: hasFirefly ? 1 : 0,
          },
        },
      })
      .then(
        (pipe) => {
          s.downFirstSpecPending[slot] = false;
          if (!s.destroyed) s.downFirstSpec[slot] = pipe;
        },
        () => {
          s.downFirstSpecPending[slot] = false;
        },
      )
      .finally(() => {
        s.pendingSpecialized.delete(p);
      });
    s.pendingSpecialized.add(p);
  }
  return pipes.downFirst;
}

function resolveDownFusedPipeline(s: BloomRuntimeState, pipes: BloomPipelines): GPUComputePipeline {
  const hasFirefly = s.lastFirefly > 0;
  const slot = hasFirefly ? 1 : 0;
  const cached = s.downFusedSpec[slot];
  if (cached) return cached;

  const createAsync = s.device.createComputePipelineAsync;
  if (typeof createAsync === 'function' && !s.downFusedSpecPending[slot]) {
    s.downFusedSpecPending[slot] = true;
    const p = createAsync
      .call(s.device, {
        label: `post.bloom.downFused.spec-${slot}`,
        layout: pipes.downPipeLayout,
        compute: {
          module: pipes.module,
          entryPoint: 'csDownFused',
          constants: {
            BL_USE_SPEC: 1,
            BL_HAS_FIREFLY: hasFirefly ? 1 : 0,
          },
        },
      })
      .then(
        (pipe) => {
          s.downFusedSpecPending[slot] = false;
          if (!s.destroyed) s.downFusedSpec[slot] = pipe;
        },
        () => {
          s.downFusedSpecPending[slot] = false;
        },
      )
      .finally(() => {
        s.pendingSpecialized.delete(p);
      });
    s.pendingSpecialized.add(p);
  }
  return pipes.downFused;
}

export function dispatchBloomPyramidPasses(
  pass: GPUComputePassEncoder,
  s: BloomRuntimeState,
): void {
  const pipes = s.pipelines;
  if (s.destroyed || !pipes) return;
  if (s.seedDownActive) {
    const bg = s.seedDownBindGroup;
    if (!bg) return;
    pass.setPipeline(pipes.down);
    pass.setBindGroup(0, bg);
    if (s.activeGateBindGroup) {
      pass.dispatchWorkgroupsIndirect(s.indirectBuf, 0);
    } else {
      pass.dispatchWorkgroups(s.seedDownWgX, s.seedDownWgY, 1);
    }
    return;
  }
  const level0 = s.slots[0];
  if (!level0 || !s.level0DownBindGroup) return;
  const gateBg = s.activeGateBindGroup;
  pass.setPipeline(
    s.fusedQuarter ? resolveDownFusedPipeline(s, pipes) : resolveDownFirstPipeline(s, pipes),
  );
  pass.setBindGroup(0, s.level0DownBindGroup);
  if (gateBg) {
    pass.dispatchWorkgroupsIndirect(s.indirectBuf, 0);
  } else {
    pass.dispatchWorkgroups(level0.wgX, level0.wgY, 1);
  }

  if (s.slots.length > 1) {
    pass.setPipeline(pipes.down);
    for (let i = 1; i < s.slots.length; i++) {
      const slot = s.slots[i] as MipSlot;
      pass.setBindGroup(0, slot.downBindGroup);
      if (gateBg) {
        pass.dispatchWorkgroupsIndirect(s.indirectBuf, i * INDIRECT_STRIDE_BYTES);
      } else {
        pass.dispatchWorkgroups(slot.wgX, slot.wgY, 1);
      }
    }
    let upBound = false;
    for (let i = s.slots.length - 2; i >= 0; i--) {
      const slot = s.slots[i] as MipSlot;
      if (!slot.upBindGroup) continue;
      if (!upBound) {
        pass.setPipeline(pipes.up);
        upBound = true;
      }
      pass.setBindGroup(0, slot.upBindGroup);
      if (gateBg) {
        pass.dispatchWorkgroupsIndirect(s.indirectBuf, i * INDIRECT_STRIDE_BYTES);
      } else {
        pass.dispatchWorkgroups(slot.wgX, slot.wgY, 1);
      }
    }
  }
}
