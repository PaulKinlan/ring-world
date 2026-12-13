// Minimal Cloudflare Worker binding interfaces for `apps/collector`.
// Kept explicit here instead of pulling `@cloudflare/workers-types` globally into
// `compilerOptions.types` because `@cloudflare/workers-types` marks `WebAssembly.Module`
// as an `abstract class`, which conflicts with synchronous WASM helpers compiled from
// source in `@arcward/worldgen` and `@arcward/sim` (whose `workerd` runtime falls back
// cleanly to pure TypeScript when `new WebAssembly.Module` is unavailable).

interface D1Meta {
  readonly duration?: number;
  readonly size_after?: number;
  readonly rows_read?: number;
  readonly rows_written?: number;
  readonly last_row_id?: number;
  readonly changed_db?: boolean;
  readonly changes?: number;
}

interface D1Result<T = Record<string, unknown>> {
  readonly results: T[];
  readonly success: boolean;
  readonly error?: string;
  readonly meta: D1Meta;
}

interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = unknown>(colName?: string): Promise<T | null>;
  run<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  raw<T = unknown[]>(options?: { columnNames?: boolean }): Promise<T[]>;
}

interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]>;
  exec(query: string): Promise<{ count: number; duration: number }>;
}

interface Fetcher {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

interface DurableObjectId {
  toString(): string;
  equals?(other: DurableObjectId): boolean;
  readonly name?: string;
}

interface DurableObjectStub {
  readonly id?: DurableObjectId;
  readonly name?: string;
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

interface DurableObjectNamespace {
  idFromName(name: string): DurableObjectId;
  get(id: DurableObjectId): DurableObjectStub;
  idFromString?(id: string): DurableObjectId;
  newUniqueId?(options?: { jurisdiction?: string }): DurableObjectId;
  getByName?(name: string): DurableObjectStub;
}

interface AnalyticsEngineDataPoint {
  readonly indexes?: (ArrayBuffer | string)[];
  readonly doubles?: number[];
  readonly blobs?: (ArrayBuffer | string | null)[];
}

interface AnalyticsEngineDataset {
  writeDataPoint(event?: AnalyticsEngineDataPoint): void;
}

interface RateLimitOptions {
  readonly key: string;
  readonly delta?: number;
}

interface RateLimitOutcome {
  readonly success: boolean;
}

interface RateLimit {
  limit(options: RateLimitOptions): Promise<RateLimitOutcome>;
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

interface ScheduledController {
  readonly scheduledTime: number;
  readonly cron: string;
}

/** Cloudflare Email Routing message given to `email()` (subset used by src/email/inbound.ts). */
interface ForwardableEmailMessage {
  readonly from: string;
  readonly to: string;
  readonly headers: Headers;
  readonly raw: ReadableStream<Uint8Array>;
  readonly rawSize: number;
  setReject(reason: string): void;
  forward(rcptTo: string, headers?: Headers): Promise<unknown>;
}

interface ExportedHandler<E = unknown> {
  fetch?(request: Request, env: E, ctx: ExecutionContext): Response | Promise<Response>;
  scheduled?(controller: ScheduledController, env: E, ctx: ExecutionContext): void | Promise<void>;
  email?(message: ForwardableEmailMessage, env: E, ctx: ExecutionContext): void | Promise<void>;
}
