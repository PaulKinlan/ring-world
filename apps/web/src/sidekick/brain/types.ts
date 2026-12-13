// Structural types for the on-device sidekick brain (Design 39 §§2, 4, 5, 9; #4877).
// Kept structurally compatible with `@arcward/capabilities` and `@arcward/core` so callers can pass
// registry capabilities, search functions, validators, and `sidekickCapture.webp` directly.
import type {
  BuiltinAiAvailability,
  BuiltinAiDownloadProgress,
  BuiltinAiEnvironment,
  LanguageModelCreateOptions,
  LanguageModelSessionLike,
} from '../../builtin-ai/types.ts';

export type BrainSchema = {
  readonly type: 'object' | 'array' | 'number' | 'integer' | 'string' | 'boolean' | 'null';
  readonly description?: string;
  readonly enum?: readonly (string | boolean | number | null)[];
  readonly properties?: Readonly<Record<string, BrainSchema>>;
  readonly required?: readonly string[];
  readonly additionalProperties?: boolean;
  readonly items?: BrainSchema;
  readonly minItems?: number;
  readonly maxItems?: number;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly minLength?: number;
  readonly maxLength?: number;
};

export type BrainInputSchema = BrainSchema & {
  readonly type: 'object';
  readonly properties: Readonly<Record<string, BrainSchema>>;
};

export type BrainCapabilityEffect = 'read' | 'self' | 'sidekick' | 'world-edit' | 'social';

export interface BrainCapabilitySummary {
  readonly name: string;
  readonly summary: string;
  readonly input: BrainInputSchema;
}

export interface BrainCapability extends BrainCapabilitySummary {
  readonly tags: readonly string[];
  readonly aliases?: readonly string[];
  readonly surfaces?: readonly ('sidekick' | 'webmcp' | 'remote-mcp')[];
  readonly effect: BrainCapabilityEffect;
  readonly budget: { readonly perMinute: number };
}

export type BrainValidation =
  | { readonly ok: true; readonly args: Record<string, unknown> }
  | { readonly ok: false; readonly error: string };

export interface BrainToolSet {
  readonly ownerId: string;
  readonly sidekick?: string;
  readonly capabilities: readonly BrainCapability[];
  /** Always-on context-pack tool names (e.g. `terrain.*` when dig held). Subset of `capabilities`. */
  readonly contextPack?: readonly string[];
  /** Effects explicitly allowed by the caller before reading any scene picture. */
  readonly allowedEffects?: readonly BrainCapabilityEffect[];
  /** True on `/w/` shared worlds (enforces 39 §9.1 & §9.3 restrictions). */
  readonly sharedWorld?: boolean;
  /** Optional pre-built `@arcward/capabilities` tool search function. */
  readonly search?: (query: string, limit?: number) => readonly BrainCapabilitySummary[];
  /** Optional `@arcward/capabilities` argument validator. */
  readonly validateArgs?: (
    cap: { readonly input: BrainInputSchema },
    raw: unknown,
  ) => BrainValidation;
}

export type SidekickPlanEvent =
  | {
      readonly kind: 'command';
      readonly ownerId: string;
      readonly commandId: string;
      readonly text: string;
      readonly sidekick?: string;
    }
  | {
      readonly kind: 'sim_event';
      readonly ownerId: string;
      readonly sidekick: string;
      readonly taskId: string;
      readonly commandId: string;
      readonly event: 'done' | 'stuck' | 'blocked' | 'refused';
      readonly reason: string;
    };

export interface SidekickPlanImage {
  /** Encoded image bytes (matches `@arcward/core` `RenderToMain` `sidekickCapture.webp`). */
  readonly webp: ArrayBuffer;
  readonly mimeType?: 'image/webp' | 'image/png';
  /** Must be `true` on `/w/` shared worlds (39 §9.1 / #4871) or the picture is omitted. */
  readonly sharedWorldFiltered?: boolean;
}

export interface ToolCall {
  readonly tool: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly ownerId: string;
  readonly commandId?: string;
  readonly effect: BrainCapabilityEffect | 'reply';
}

export interface SidekickPlanOptions {
  readonly signal?: AbortSignal;
  readonly maxRounds?: number;
  readonly maxToolCalls?: number;
}

export interface SidekickBrain {
  availability(): Promise<BuiltinAiAvailability>;
  plan(
    event: SidekickPlanEvent,
    card: string,
    tools: BrainToolSet,
    image?: SidekickPlanImage | null,
    options?: SidekickPlanOptions,
  ): Promise<ToolCall[]>;
  dispose(): void;
}

export interface PromptApiToolDeclaration {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: BrainInputSchema;
}

export interface PromptApiToolCallPart {
  readonly type: 'tool-call';
  readonly id?: string;
  readonly name: string;
  readonly arguments?: unknown;
  readonly args?: unknown;
}

interface PromptApiToolResponsePart {
  readonly type: 'tool-response';
  readonly id?: string;
  readonly name: string;
  readonly content: unknown;
  readonly isError?: boolean;
}

export type PromptApiContentPart =
  | { readonly type: 'text'; readonly value: string }
  | { readonly type: 'image'; readonly value: Blob | ArrayBuffer }
  | PromptApiToolCallPart
  | PromptApiToolResponsePart;

export interface PromptApiMessage {
  readonly role: 'system' | 'user' | 'assistant' | 'tool';
  readonly content: string | readonly PromptApiContentPart[];
}

export type PromptApiResult =
  | string
  | {
      readonly text?: string;
      readonly parts?: readonly PromptApiContentPart[];
      readonly toolCalls?: readonly PromptApiToolCallPart[];
    };

export interface PromptApiCreateOptions extends LanguageModelCreateOptions {
  readonly tools?: readonly PromptApiToolDeclaration[];
  readonly expectedInputs?: readonly { readonly type: 'text' | 'image' | 'audio' }[];
  readonly expectedOutputs?: readonly { readonly type: 'text' }[];
}

export interface PromptApiSessionLike extends Omit<LanguageModelSessionLike, 'prompt'> {
  prompt(
    input: string | readonly PromptApiMessage[],
    options?: {
      readonly signal?: AbortSignal;
      readonly responseConstraint?: unknown;
      readonly omitResponseConstraintInput?: boolean;
    },
  ): Promise<PromptApiResult>;
  measureInputUsage?(
    input: string | readonly PromptApiMessage[],
    options?: { readonly signal?: AbortSignal },
  ): Promise<number>;
  readonly inputUsage?: number;
}

export interface PromptApiModelLike {
  availability?(options?: PromptApiCreateOptions): Promise<string>;
  capabilities?(): Promise<{ readonly available?: string }>;
  create(options?: PromptApiCreateOptions): Promise<PromptApiSessionLike>;
}

export interface BrainObsRecorder {
  begin(name: string): number;
  end(token: number): void;
  hist(name: string): { add(ms: number): void };
  count(name: string, v: number): void;
}

export interface OnDeviceBrainOptions {
  readonly env?: BuiltinAiEnvironment | null;
  readonly onDownloadProgress?: (progress: BuiltinAiDownloadProgress) => void;
  readonly obs?: BrainObsRecorder;
  readonly nowMs?: () => number;
  readonly systemPrompt?: string;
  /** `'auto'` tries native Prompt API tools then falls back to `responseConstraint` JSON. */
  readonly toolCallingMode?: 'auto' | 'native' | 'json';
  /** Optional non-throwing error hook for callers that distinguish model errors from invalid plans. */
  readonly onError?: (err: unknown) => void;
}
