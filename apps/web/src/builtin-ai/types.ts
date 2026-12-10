// Shared structural types for Chrome Built-in AI APIs (`Summarizer`, `Translator`,
// `LanguageDetector`, and `LanguageModel` / Prompt API) — zero runtime/DOM side effects (#4801).

export type BuiltinAiAvailability = 'available' | 'downloadable' | 'downloading' | 'unavailable';

export interface BuiltinAiDownloadProgress {
  readonly loaded: number;
  readonly total: number;
}

export interface BuiltinAiDownloadMonitor {
  addEventListener?(
    type: 'downloadprogress',
    listener: (ev: { readonly loaded?: number; readonly total?: number }) => void,
  ): void;
  removeEventListener?(
    type: 'downloadprogress',
    listener: (ev: { readonly loaded?: number; readonly total?: number }) => void,
  ): void;
}

export type BuiltinAiMonitorCallback = (monitor: BuiltinAiDownloadMonitor) => void;

export type SummarizerType = 'tldr' | 'key-points' | 'teaser' | 'headline';
export type SummarizerFormat = 'markdown' | 'plain-text';
export type SummarizerLength = 'short' | 'medium' | 'long';

export interface SummarizerCreateOptions {
  readonly type?: SummarizerType;
  readonly format?: SummarizerFormat;
  readonly length?: SummarizerLength;
  readonly sharedContext?: string;
  readonly expectedInputLanguages?: readonly string[];
  readonly outputLanguage?: string;
  readonly signal?: AbortSignal;
  readonly monitor?: BuiltinAiMonitorCallback;
}

export interface SummarizerSessionLike {
  summarize(
    input: string,
    options?: { readonly context?: string; readonly signal?: AbortSignal },
  ): Promise<string>;
  destroy?(): void;
}

export interface SummarizerApiLike {
  availability?(options?: SummarizerCreateOptions): Promise<string>;
  capabilities?(): Promise<{ readonly available?: string }>;
  create(options?: SummarizerCreateOptions): Promise<SummarizerSessionLike>;
}

export interface TranslatorCreateOptions {
  readonly sourceLanguage: string;
  readonly targetLanguage: string;
  readonly signal?: AbortSignal;
  readonly monitor?: BuiltinAiMonitorCallback;
}

export interface TranslatorSessionLike {
  translate(input: string, options?: { readonly signal?: AbortSignal }): Promise<string>;
  destroy?(): void;
}

export interface TranslatorApiLike {
  availability?(
    options: Pick<TranslatorCreateOptions, 'sourceLanguage' | 'targetLanguage'>,
  ): Promise<string>;
  create(options: TranslatorCreateOptions): Promise<TranslatorSessionLike>;
}

export interface LanguageDetectionCandidate {
  readonly detectedLanguage?: string;
  readonly confidence?: number;
}

export interface LanguageDetectorSessionLike {
  detect(
    input: string,
    options?: { readonly signal?: AbortSignal },
  ): Promise<readonly LanguageDetectionCandidate[]>;
  destroy?(): void;
}

export interface LanguageDetectorApiLike {
  availability?(): Promise<string>;
  create(options?: {
    readonly signal?: AbortSignal;
    readonly monitor?: BuiltinAiMonitorCallback;
  }): Promise<LanguageDetectorSessionLike>;
}

export interface LanguageModelPromptMessage {
  readonly role: 'system' | 'user' | 'assistant';
  readonly content: string;
}

export interface LanguageModelCreateOptions {
  readonly initialPrompts?: readonly LanguageModelPromptMessage[];
  readonly systemPrompt?: string;
  readonly temperature?: number;
  readonly topK?: number;
  readonly signal?: AbortSignal;
  readonly monitor?: BuiltinAiMonitorCallback;
}

export interface LanguageModelSessionLike {
  prompt(
    input: string,
    options?: { readonly signal?: AbortSignal; readonly responseConstraint?: unknown },
  ): Promise<string>;
  destroy?(): void;
}

export interface LanguageModelApiLike {
  availability?(options?: LanguageModelCreateOptions): Promise<string>;
  capabilities?(): Promise<{ readonly available?: string }>;
  create(options?: LanguageModelCreateOptions): Promise<LanguageModelSessionLike>;
}

export interface BuiltinAiEnvironment {
  readonly Summarizer?: SummarizerApiLike;
  readonly Translator?: TranslatorApiLike;
  readonly LanguageDetector?: LanguageDetectorApiLike;
  readonly LanguageModel?: LanguageModelApiLike;
  readonly ai?: {
    readonly summarizer?: SummarizerApiLike;
    readonly languageModel?: LanguageModelApiLike;
  };
}

export interface BuiltinAiCapabilities {
  readonly supported: boolean;
  readonly anyUsable: boolean;
  readonly summarizer: BuiltinAiAvailability;
  readonly translator: BuiltinAiAvailability;
  readonly languageDetector: BuiltinAiAvailability;
  readonly languageModel: BuiltinAiAvailability;
}
