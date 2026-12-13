// Shared contracts and error types for Arcward's dev-only Gemini Nano Banana 3 studio bridge.
import type { FaunaRoughnessProfile, FaunaSkinSeamlessMetrics } from '../fauna-skins.ts';

export type NanoBananaStudioMode = 'blueprint' | 'pbr-relief' | 'relief-stamp';

export const NANO_BANANA_STUDIO_MODES: readonly NanoBananaStudioMode[] = [
  'blueprint',
  'pbr-relief',
  'relief-stamp',
];

export type BlueprintViewAngle = 'front' | 'side' | 'back' | 'three-quarter' | 'turnaround-sheet';

export type NanoBananaAspectRatio = '1:1' | '16:9' | '9:16' | '4:3' | '3:4' | '3:2' | '2:3';

export type NanoBananaImageSize = '1K' | '2K' | '4K';

/**
 * Default Gemini image-generation model ID (`ARCWARD_NANO_BANANA_MODEL` overrides).
 * Matches Google's current Gemini native image preview model ("Nano Banana 3" studio bridge).
 */
export const DEFAULT_NANO_BANANA_MODEL = 'gemini-3.1-flash-image-preview';

export const GEMINI_API_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';

export const DEFAULT_NANO_BANANA_TIMEOUT_MS = 60_000;

export class NanoBananaError extends Error {
  readonly code:
    | 'INVALID_INPUT'
    | 'IP_HYGIENE'
    | 'UNCONFIGURED'
    | 'HTTP_ERROR'
    | 'BLOCKED'
    | 'EMPTY_IMAGE'
    | 'DECODE_ERROR'
    | 'SEAM_GATE'
    | 'TILT_GATE'
    | 'PATH_VIOLATION';

  constructor(code: NanoBananaError['code'], message: string) {
    super(message);
    this.name = 'NanoBananaError';
    this.code = code;
  }
}

export interface NanoBananaClientConfig {
  readonly apiKey: string | null;
  readonly keySource: 'GEMINI_API_KEY' | 'GOOGLE_API_KEY' | 'none';
  readonly model: string;
  readonly baseUrl: string;
  readonly timeoutMs: number;
}

export interface NanoBananaStatus {
  readonly configured: boolean;
  readonly offlineFallback: true;
  readonly model: string;
  readonly modes: readonly NanoBananaStudioMode[];
  readonly keySource: 'GEMINI_API_KEY' | 'GOOGLE_API_KEY' | 'none';
}

export interface StudioPromptOptions {
  readonly mode: NanoBananaStudioMode;
  readonly subject: string;
  readonly details?: string;
  readonly view?: BlueprintViewAngle;
  readonly aspectRatio?: NanoBananaAspectRatio;
  readonly imageSize?: NanoBananaImageSize;
  readonly seamless?: boolean;
  readonly rejectDisallowedIp?: boolean;
}

export interface BuiltStudioPrompt {
  readonly mode: NanoBananaStudioMode;
  readonly prompt: string;
  readonly aspectRatio: NanoBananaAspectRatio;
  readonly imageSize: NanoBananaImageSize;
  readonly technicalSuffix: string;
}

export interface GenerateWithNanoBananaRequest {
  readonly mode: NanoBananaStudioMode;
  readonly subject?: string;
  readonly prompt?: string;
  readonly details?: string;
  readonly view?: BlueprintViewAngle;
  readonly aspectRatio?: NanoBananaAspectRatio;
  readonly imageSize?: NanoBananaImageSize;
  readonly offlinePlateBytes?: Uint8Array;
  readonly offlinePlateMimeType?: string;
  readonly offlinePlatePath?: string;
  readonly referenceImageBytes?: Uint8Array;
  readonly referenceImageMimeType?: string;
}

export interface GenerateWithNanoBananaResult {
  readonly ok: boolean;
  readonly configured: boolean;
  readonly offlineFallback: true;
  readonly offline: boolean;
  readonly model: string;
  readonly mode: NanoBananaStudioMode;
  readonly prompt: string;
  readonly aspectRatio: NanoBananaAspectRatio;
  readonly imageSize: NanoBananaImageSize;
  readonly mimeType?: string;
  readonly imageBytes?: Uint8Array;
  readonly imageSha256?: string;
  readonly textNotes?: readonly string[];
  readonly error?: string;
  readonly errorCode?: NanoBananaError['code'];
}

export interface PbrReliefConversionOptions {
  readonly size?: number;
  readonly normalStrength?: number;
  readonly heightInvert?: boolean;
  readonly repairSeam?: boolean;
  readonly allowSeamFailure?: boolean;
  readonly enforceTiltGate?: boolean;
  readonly roughnessProfile?: FaunaRoughnessProfile;
  readonly sourceMimeType?: string;
}

export interface PbrReliefConversionResult {
  readonly size: number;
  readonly fallbackSize: number;
  readonly heightU8: Uint8Array;
  readonly heightPng: Uint8Array;
  readonly normalPng: Uint8Array;
  readonly mrPng: Uint8Array;
  readonly normalKtx2: Uint8Array;
  readonly mrKtx2: Uint8Array;
  readonly seamless: FaunaSkinSeamlessMetrics;
  readonly rawTilt: number;
  readonly postTilt: number;
  readonly repaired: boolean;
  readonly normalPsnrDb: number;
  readonly mrPsnrDb: number;
  readonly meanNx: number;
  readonly meanNy: number;
}

export interface ReliefStampConversionOptions {
  readonly size?: number;
  readonly heightInvert?: boolean;
  readonly featherFraction?: number;
  readonly sourceMimeType?: string;
}

export interface ReliefStampConversionResult {
  readonly size: number;
  readonly heightU8: Uint8Array;
  readonly heightF32: Float32Array;
  readonly stampPng: Uint8Array;
  readonly min: number;
  readonly max: number;
  readonly mean: number;
}

export interface Rule5ProvenanceInput {
  readonly id: string;
  readonly kind: 'blueprint' | 'surface' | 'fauna-skin' | 'relief-stamp' | 'prop';
  readonly generatorModel: string;
  readonly generatedDate?: string;
  readonly licence?: string;
  readonly prompt: string;
  readonly sourceSha256: string;
  readonly resolution: readonly [number, number];
  readonly command: string;
  readonly mode: NanoBananaStudioMode;
  readonly view?: BlueprintViewAngle;
  readonly normalStrength?: number;
  readonly heightInvert?: boolean;
  readonly repairSeam?: boolean;
  readonly roughnessProfile?: FaunaRoughnessProfile;
  readonly seamlessMetrics?: FaunaSkinSeamlessMetrics;
}

export interface Rule5ProvenancePromptJson {
  readonly id: string;
  readonly kind: Rule5ProvenanceInput['kind'];
  readonly mode: NanoBananaStudioMode;
  readonly view?: BlueprintViewAngle;
  readonly generatorModel: string;
  readonly generatedDate: string;
  readonly licence: string;
  readonly prompt: string;
  readonly sourceSha256: string;
  readonly resolution: readonly [number, number];
  readonly converter?: {
    readonly tool: string;
    readonly normalStrength: number;
    readonly heightInvert: boolean;
    readonly repairSeam: boolean;
    readonly roughnessProfile?: FaunaRoughnessProfile;
  };
  readonly seamlessMetrics?: FaunaSkinSeamlessMetrics;
}

export interface Rule5ProvenanceBundle {
  readonly promptJson: Rule5ProvenancePromptJson;
  readonly promptJsonText: string;
  readonly sourceMdText: string;
}

export interface StudioBridgeJobRequest extends GenerateWithNanoBananaRequest {
  readonly id?: string;
  readonly size?: number;
  readonly normalStrength?: number;
  readonly heightInvert?: boolean;
  readonly repairSeam?: boolean;
  readonly allowSeamFailure?: boolean;
  readonly featherFraction?: number;
  readonly roughnessProfile?: FaunaRoughnessProfile;
  readonly outDir?: string;
  readonly generatedDate?: string;
  readonly command?: string;
}

export interface StudioBridgeJobResult {
  readonly ok: boolean;
  readonly configured: boolean;
  readonly offlineFallback: true;
  readonly offline: boolean;
  readonly mode: NanoBananaStudioMode;
  readonly model: string;
  readonly prompt: string;
  readonly aspectRatio: NanoBananaAspectRatio;
  readonly imageSize: NanoBananaImageSize;
  readonly mimeType?: string;
  readonly rawImageBytes?: Uint8Array;
  readonly rawImageSha256?: string;
  readonly textNotes?: readonly string[];
  readonly pbrRelief?: PbrReliefConversionResult;
  readonly reliefStamp?: ReliefStampConversionResult;
  readonly provenance?: Rule5ProvenanceBundle;
  readonly writtenFiles?: readonly string[];
  readonly error?: string;
  readonly errorCode?: NanoBananaError['code'];
}
