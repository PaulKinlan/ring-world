import { describe, expect, it } from 'vitest';
import * as entry from './index.ts';

describe('@arcward/web', () => {
  it('has an entry point', () => {
    expect(entry).toBeTypeOf('object');
  });
});
