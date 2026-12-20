import { describe, expect, it } from 'vitest';
import { FRAME_BUDGET_MS } from './budgets.ts';
import {
  classifyMetric,
  FRAME_INTERVAL_METRIC,
  frameMetric,
  GPU_FRAME_METRIC,
  GPU_SPAN_METRIC,
  gpuPassMetric,
  memMetric,
  RENDER_BACKEND_EVENT,
  renderPhaseMetric,
  threadBudgetKey,
  tickMetric,
  tilesMetric,
  UI_UPDATE_METRIC,
} from './metric-names.ts';

describe('shared metric names', () => {
  it('every name a helper builds is classified into the group it was built for', () => {
    expect(classifyMetric('hist', frameMetric('render'), 'render')).toEqual({
      group: 'thread',
      budget: 'renderCpu',
    });
    expect(classifyMetric('hist', frameMetric('main'), 'main')).toEqual({
      group: 'thread',
      budget: 'mainThread',
    });
    expect(classifyMetric('hist', tickMetric('sim'), 'sim')).toEqual({
      group: 'thread',
      budget: 'sim',
    });
    expect(classifyMetric('hist', UI_UPDATE_METRIC, 'main')).toEqual({
      group: 'thread',
      budget: 'ui',
    });
    expect(classifyMetric('hist', gpuPassMetric('sky'), 'render')).toEqual({
      group: 'gpuPass',
      pass: 'sky',
      budget: 'gpu',
    });
    expect(classifyMetric('hist', renderPhaseMetric('cull'), 'render')).toEqual({
      group: 'renderPhase',
      phase: 'cull',
      budget: 'renderCpu',
    });
    expect(classifyMetric('count', tilesMetric('queued'), 'render')).toEqual({
      group: 'counter',
      bytes: false,
    });
    expect(classifyMetric('count', memMetric('jsHeap'), 'main')).toEqual({
      group: 'counter',
      bytes: true,
    });
  });

  it('a thread with no budget of its own is held against the whole frame', () => {
    expect(threadBudgetKey('gen3')).toBe('total');
    expect(threadBudgetKey('audio')).toBe('total');
    expect(classifyMetric('hist', tickMetric('gen3'), 'gen3')).toEqual({
      group: 'thread',
      budget: 'total',
    });
  });

  it('every budget key it returns exists in FRAME_BUDGET_MS', () => {
    for (const th of ['main', 'render', 'sim', 'gen0', 'audio'] as const) {
      expect(FRAME_BUDGET_MS[threadBudgetKey(th)]).toBeGreaterThan(0);
    }
  });

  it('render.frame is the render thread bar and never a phase', () => {
    expect(classifyMetric('hist', 'render.frame', 'render')?.group).toBe('thread');
    expect(classifyMetric('hist', 'render.frame', 'main')).toBeNull();
  });

  it('never takes a whole-thread name from the wrong thread for a phase or a pass', () => {
    expect(classifyMetric('hist', tickMetric('render'), 'main')).toBeNull();
    expect(classifyMetric('hist', 'render.tick', 'render')?.group).toBe('thread');
    expect(classifyMetric('hist', 'gpu.tick', 'render')).toBeNull();
  });

  it('refuses reserved or empty render phase and GPU pass names', () => {
    expect(() => renderPhaseMetric('frame')).toThrow(RangeError);
    expect(() => renderPhaseMetric('tick')).toThrow(RangeError);
    expect(() => renderPhaseMetric('interval')).toThrow(RangeError);
    expect(() => renderPhaseMetric('gpu_span')).toThrow(RangeError);
    expect(() => renderPhaseMetric('')).toThrow(RangeError);
    expect(() => gpuPassMetric('frame')).toThrow(RangeError);
    expect(() => gpuPassMetric('tick')).toThrow(RangeError);
    expect(() => gpuPassMetric('')).toThrow(RangeError);
    expect(renderPhaseMetric('frame-setup')).toBe('render.frame-setup');
  });

  it('leaves names outside the table alone', () => {
    expect(classifyMetric('hist', 'sim.tick', 'render')).toBeNull();
    expect(classifyMetric('hist', 'gpu.', 'render')).toBeNull();
    expect(classifyMetric('hist', 'render.', 'render')).toBeNull();
    expect(classifyMetric('hist', 'tiles.queued', 'render')).toBeNull();
    expect(classifyMetric('count', 'gpu.sky', 'render')).toBeNull();
    expect(classifyMetric('count', 'input.events', 'main')).toBeNull();
  });

  it('holds the frame interval against the whole frame, not the render CPU budget', () => {
    expect(FRAME_INTERVAL_METRIC).toBe('render.interval');
    expect(classifyMetric('hist', FRAME_INTERVAL_METRIC, 'render')).toEqual({
      group: 'thread',
      budget: 'total',
    });
    // Only the render thread presents frames.
    expect(classifyMetric('hist', FRAME_INTERVAL_METRIC, 'main')).toBeNull();
    expect(classifyMetric('count', FRAME_INTERVAL_METRIC, 'render')).toBeNull();
    // The name is taken, so no render phase may use it.
    expect(() => renderPhaseMetric('interval')).toThrow(RangeError);
  });

  it('classifies whole-frame GPU metrics under the GPU budget on the render thread only', () => {
    expect(GPU_FRAME_METRIC).toBe('gpu.frame');
    expect(GPU_SPAN_METRIC).toBe('render.gpu_span');

    expect(classifyMetric('hist', GPU_FRAME_METRIC, 'render')).toEqual({
      group: 'thread',
      budget: 'gpu',
    });
    expect(classifyMetric('hist', GPU_SPAN_METRIC, 'render')).toEqual({
      group: 'thread',
      budget: 'gpu',
    });

    // Only the render thread submits GPU work, and both are histograms, not counters.
    expect(classifyMetric('hist', GPU_FRAME_METRIC, 'main')).toBeNull();
    expect(classifyMetric('hist', GPU_SPAN_METRIC, 'main')).toBeNull();
    expect(classifyMetric('count', GPU_FRAME_METRIC, 'render')).toBeNull();
    expect(classifyMetric('count', GPU_SPAN_METRIC, 'render')).toBeNull();

    // Neither name is ever classified as an individual pass or render CPU phase.
    expect(classifyMetric('hist', GPU_FRAME_METRIC, 'render')?.group).not.toBe('gpuPass');
    expect(classifyMetric('hist', GPU_SPAN_METRIC, 'render')?.group).not.toBe('renderPhase');
  });

  it('registers RENDER_BACKEND_EVENT without colliding with render CPU phases (#7294)', () => {
    expect(RENDER_BACKEND_EVENT).toBe('render.backend');
    expect(classifyMetric('hist', RENDER_BACKEND_EVENT, 'render')).toBeNull();
    expect(classifyMetric('count', RENDER_BACKEND_EVENT, 'render')).toBeNull();
    expect(() => renderPhaseMetric('backend')).toThrow(RangeError);
  });
});
