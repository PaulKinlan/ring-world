import { describe, expect, it, vi } from 'vitest';
import { STING_KERNEL_WASM_B64 } from './bytes.ts';

describe('audio/stings WASM lazy base64 decode (#5645)', () => {
  it('does not touch or decode STING_KERNEL_WASM_B64 on module import', async () => {
    vi.resetModules();
    let reads = 0;
    vi.doMock('./bytes.ts', () => ({
      get STING_KERNEL_WASM_B64() {
        reads++;
        return STING_KERNEL_WASM_B64;
      },
    }));
    const modSpy = vi.spyOn(WebAssembly, 'Module');
    try {
      const rt = await import('./index.ts');
      expect(reads).toBe(0);
      expect(modSpy).not.toHaveBeenCalled();

      const expectedLen = Buffer.from(STING_KERNEL_WASM_B64, 'base64').byteLength;
      expect(rt.getStingWasmByteLength()).toBe(expectedLen);
      expect(modSpy).not.toHaveBeenCalled();

      expect(rt.isStingWasmAvailable()).toBe(true);
      expect(modSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.doUnmock('./bytes.ts');
      modSpy.mockRestore();
    }
  });
});
