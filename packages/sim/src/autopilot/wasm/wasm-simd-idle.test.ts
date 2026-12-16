import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  disposeAutopilotWasmInstance,
  getAutopilotWasmMemoryBytesForTest,
  getAutopilotWasmRuntime,
  hasAutopilotWasmCompiledModuleForTest,
  isAutopilotWasmActive,
  resetAutopilotWasmForTests,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

describe('sim/autopilot WASM fixed-width SIMD & 1,000 ms idle disposal', () => {
  it('uses v128 SIMD with zero relaxed/memory.grow/Date.now and releases 64 KiB after 1,000 ms idle', () => {
    const wat = readFileSync(join(wasmDir, 'autopilot-kernel.wat'), 'utf8');
    const rt = readFileSync(join(wasmDir, 'runtime.ts'), 'utf8');
    expect((wat.match(/\b(?:v128|f64x2)\./g) ?? []).length).toBeGreaterThan(15);
    expect(wat).not.toMatch(/relaxed_|memory\.grow/);
    expect(rt).not.toMatch(/Date\.now\s*\(/);

    try {
      vi.useFakeTimers();
      resetAutopilotWasmForTests();
      expect(getAutopilotWasmMemoryBytesForTest()).toBe(0);

      expect(isAutopilotWasmActive()).toBe(true);
      expect(getAutopilotWasmMemoryBytesForTest()).toBe(65_536);
      expect(hasAutopilotWasmCompiledModuleForTest()).toBe(true);

      vi.advanceTimersByTime(999);
      expect(getAutopilotWasmMemoryBytesForTest()).toBe(65_536);
      vi.advanceTimersByTime(1);
      expect(getAutopilotWasmMemoryBytesForTest()).toBe(0);
      expect(hasAutopilotWasmCompiledModuleForTest()).toBe(true);

      expect(getAutopilotWasmRuntime()).not.toBeNull();
      expect(getAutopilotWasmMemoryBytesForTest()).toBe(65_536);

      disposeAutopilotWasmInstance();
      expect(getAutopilotWasmMemoryBytesForTest()).toBe(0);
    } finally {
      vi.useRealTimers();
      resetAutopilotWasmForTests();
    }
  });
});
