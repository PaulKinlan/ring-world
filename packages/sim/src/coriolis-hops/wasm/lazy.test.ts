import { describe, expect, it, vi } from 'vitest';
import { SIM_CORIOLIS_HOPS_KERNEL_WASM_B64 } from './bytes.ts';

describe('sim/coriolis-hops WASM lazy base64 decode (#5645)', () => {
  it('defers base64 decode and LUT initialization until first WASM use', async () => {
    vi.resetModules();
    const fillSpy = vi.spyOn(Int16Array.prototype, 'fill');
    const modSpy = vi.spyOn(WebAssembly, 'Module');
    try {
      const rt = await import('./runtime.ts');
      expect(fillSpy).not.toHaveBeenCalled();
      expect(modSpy).not.toHaveBeenCalled();
      expect(rt.CORIOLIS_HOPS_KERNEL_WASM_BYTE_LENGTH).toBe(
        Buffer.from(SIM_CORIOLIS_HOPS_KERNEL_WASM_B64, 'base64').byteLength,
      );
      expect(fillSpy).not.toHaveBeenCalled();

      expect(rt.isCoriolisHopsWasmAvailable()).toBe(true);
      expect(fillSpy).toHaveBeenCalledTimes(1);
      expect(modSpy).toHaveBeenCalledTimes(1);
    } finally {
      fillSpy.mockRestore();
      modSpy.mockRestore();
    }
  });
});
