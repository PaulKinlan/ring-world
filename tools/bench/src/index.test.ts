import { describe, expect, it } from 'vitest';
import * as entry from './index.ts';

describe('@arcward/tool-bench', () => {
  it('has an entry point', () => {
    expect(entry).toBeTypeOf('object');
  });
});
