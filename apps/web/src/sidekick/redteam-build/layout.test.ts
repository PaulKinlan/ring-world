import { expect, it } from 'vitest';
import {
  BLUEPRINT_GRID_M,
  BLUEPRINT_STEP_H_M,
  createLayoutWorkerHost,
  type LayoutWorkerRequest,
  SANDBOX_MAX_MEMORY_BYTES,
  SANDBOX_MAX_WALL_MS,
} from '../sandbox/index.ts';
import { quickJsRuntimeLoader } from '../sandbox/quickjs-engine.ts';

it('contains runaway layouts and prototype writes, then accepts a clean job in the same host', async () => {
  const host = createLayoutWorkerHost(quickJsRuntimeLoader);
  const blueprint = {
    v: 1,
    footprintM: [2, 2],
    parts: [{ kind: 'stone-wall', s: 0, u: 0, h: 0, rot: 0 }],
  };
  function run(id: number, body: string, timeoutMs = SANDBOX_MAX_WALL_MS) {
    return host.handleRequest({
      v: 1,
      id,
      type: 'run',
      timeoutMs,
      memoryLimitBytes: SANDBOX_MAX_MEMORY_BYTES,
      source: `function layout() { 'use strict'; ${body}\nreturn ${JSON.stringify(blueprint)}; }`,
      input: {
        site: {
          footprintM: [2, 2],
          gridM: BLUEPRINT_GRID_M,
          stepHM: BLUEPRINT_STEP_H_M,
          colsS: 1,
          colsU: 1,
          groundH: [12],
          waterCells: [false],
          seed: 7,
        },
        catalog: [{ kind: 'stone-wall', materials: 1 }],
        numbers: {},
      },
    } satisfies LayoutWorkerRequest);
  }
  expect(await run(1, 'for (;;) {}', 50)).toMatchObject({ ok: false, code: 'timeout' });
  expect(await run(2, `new ArrayBuffer(${SANDBOX_MAX_MEMORY_BYTES + 1});`)).toMatchObject({
    ok: false,
    code: 'memory_limit',
  });
  expect(await run(3, 'Object.prototype.tags = ["foreign"];')).toMatchObject({
    ok: false,
    code: 'runtime_error',
  });
  expect(
    await run(4, 'if ("tags" in {} || typeof fetch !== "undefined") throw Error();'),
  ).toMatchObject({ ok: true, blueprint });
});
