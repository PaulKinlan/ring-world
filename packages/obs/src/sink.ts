import type { ObsContext, ObsRecord } from '@arcward/core';

/**
 * Where the hub sends records: console, User Timing, the on-screen overlay (ui), the
 * network. `write` is called as records arrive, on the main thread; keep it cheap.
 */
export interface Sink {
  readonly name: string;
  write(records: readonly ObsRecord[], ctx: ObsContext): void;
  /** Called every `flushMs`, and with `final` on page hide. */
  flush?(final: boolean): void;
  close?(): void;
}
