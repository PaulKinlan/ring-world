import { describe, expect, it } from 'vitest';
import * as entry from './index.ts';

describe('@arcward/tool-bench', () => {
  it('has an entry point exposing bench, gpu-check, and visual CLI helpers', () => {
    expect(entry).toBeTypeOf('object');
    expect(entry.parseBenchArgs).toBeTypeOf('function');
    expect(entry.parseVisualArgs).toBeTypeOf('function');
    expect(entry.runVisualCli).toBeTypeOf('function');
    expect(entry.runVisualSuite).toBeTypeOf('function');
  });
});
