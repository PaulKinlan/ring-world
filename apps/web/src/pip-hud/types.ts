// Types for the lazy, feature-detected Document Picture-in-Picture HUD Pop-out
// (`docs/design/38-chrome-capabilities.md`, Refs #4800).
import type { RingPos } from '@arcward/core';

/** Options forwarded to Chrome's `window.documentPictureInPicture.requestWindow()`. */
export interface DocumentPictureInPictureRequestOptions {
  readonly width?: number;
  readonly height?: number;
  readonly disallowReturnToOpener?: boolean;
  readonly preferInitialWindowPlacement?: boolean;
}

/** Minimal W3C Document Picture-in-Picture Window surface (browser or unit-test mock). */
export interface PipWindowLike {
  readonly document: Document;
  readonly closed?: boolean;
  close(): void;
  focus?(): void;
  addEventListener?(
    type: string,
    listener: EventListener,
    options?: AddEventListenerOptions | boolean,
  ): void;
  removeEventListener?(
    type: string,
    listener: EventListener,
    options?: EventListenerOptions | boolean,
  ): void;
  requestAnimationFrame?(cb: FrameRequestCallback): number;
  cancelAnimationFrame?(id: number): void;
}

/** Minimal W3C `window.documentPictureInPicture` API surface. */
export interface DocumentPictureInPictureLike {
  readonly window?: PipWindowLike | null;
  requestWindow(options?: DocumentPictureInPictureRequestOptions): Promise<PipWindowLike>;
  addEventListener?(type: 'enter', listener: EventListener): void;
  removeEventListener?(type: 'enter', listener: EventListener): void;
}

/** Opener window surface accepted by `isDocumentPipSupported` and `createPipHudController`. */
export interface PipOpenerWindowLike {
  readonly documentPictureInPicture?: DocumentPictureInPictureLike | null;
  readonly document?: Document | null;
  focus?(): void;
  addEventListener?(
    type: string,
    listener: EventListener,
    options?: AddEventListenerOptions | boolean,
  ): void;
  removeEventListener?(
    type: string,
    listener: EventListener,
    options?: EventListenerOptions | boolean,
  ): void;
  requestAnimationFrame?(cb: FrameRequestCallback): number;
  cancelAnimationFrame?(id: number): void;
}

/** Lifecycle state of the Document Picture-in-Picture telemetry HUD. */
export type PipHudState = 'unsupported' | 'closed' | 'opening' | 'open';

/** Reason passed to `onRestore` when the PiP mini-HUD returns to the opener tab. */
export type PipHudRestoreReason = 'user-close' | 'programmatic' | 'opener-hide' | 'dispose';

/** Live Telemetry / Compass / Ring Coordinates snapshot displayed inside the PiP mini-HUD. */
export interface PipHudTelemetrySnapshot {
  readonly ringName: string;
  readonly ringClass: string;
  readonly habitatLabel: string;
  readonly sectorWord: string;
  readonly headingDeg: number;
  readonly cardinal: string;
  readonly ringDirection: string;
  readonly altitudeM: number;
  readonly speedMps: number;
  readonly modeLabel: string;
  readonly localTimeLabel: string;
  readonly solarPhase: string;
  readonly arcDeg: number;
  readonly rimOffsetKm: number;
}

/** Internal previous pose sample used to derive seam-wrapped speed across updates. */
export interface PipPoseHistory {
  readonly pos: RingPos;
  readonly wallMs: number;
}

/** Configuration for `createPipHudController`. */
export interface PipHudOptions {
  /** Override opener `window` (defaults to global `window`). */
  readonly win?: PipOpenerWindowLike | null;
  /** Override opener `document` (defaults to `win.document` or global `document`). */
  readonly doc?: Document | null;
  /** Initial PiP window width in CSS pixels (clamped `[260, 640]`, default `340`). */
  readonly width?: number;
  /** Initial PiP window height in CSS pixels (clamped `[200, 520]`, default `260`). */
  readonly height?: number;
  /** Live telemetry refresh cadence in ms while PiP is open (default `250`, `0` disables polling). */
  readonly intervalMs?: number;
  /** Passed to `requestWindow({ disallowReturnToOpener })` (default `false`). */
  readonly disallowReturnToOpener?: boolean;
  /** Passed to `requestWindow({ preferInitialWindowPlacement })`. */
  readonly preferInitialWindowPlacement?: boolean;
  /**
   * Optional opener DOM container. When provided, closing the PiP window cleanly moves the
   * mini-HUD root node back into `restoreHost` instead of discarding it.
   */
  readonly restoreHost?: HTMLElement | null;
  /** Optional deterministic wall-clock function for tests (defaults to `performance.now`). */
  readonly nowMs?: () => number;
  /** Invoked whenever `state` transitions (`closed` / `opening` / `open`). */
  readonly onStateChange?: (state: PipHudState) => void;
  /** Invoked exactly once per open session when the PiP window closes or restores. */
  readonly onRestore?: (reason: PipHudRestoreReason) => void;
  /** Invoked if `requestWindow()` rejects (e.g. missing user activation). */
  readonly onError?: (err: unknown) => void;
}

/** Controller managing the Document Picture-in-Picture Telemetry / Compass mini-HUD. */
export interface PipHudHandle {
  /** `true` iff `'documentPictureInPicture' in window` with callable `requestWindow`. */
  readonly supported: boolean;
  /** Current lifecycle state (`'unsupported' | 'closed' | 'opening' | 'open'`). */
  readonly state: PipHudState;
  /** Active PiP `Window` while open, otherwise `null`. */
  readonly pipWindow: PipWindowLike | null;
  /**
   * Opens the Document PiP mini-HUD. Must be invoked directly from a user gesture so
   * `documentPictureInPicture.requestWindow()` runs synchronously inside user activation.
   */
  open(): Promise<boolean>;
  /** Closes the active PiP window cleanly and restores the mini-HUD state. */
  close(): void;
  /** Opens the PiP mini-HUD if closed, or closes it if open. */
  toggle(): Promise<boolean>;
  /** Samples current app telemetry (with optional overrides) and updates the DOM in place. */
  update(overrides?: Partial<PipHudTelemetrySnapshot>): PipHudTelemetrySnapshot;
  /** Permanently closes any open PiP window, detaches all listeners, and stops polling. Idempotent. */
  dispose(): void;
}

/** Configuration for the progressive `createPipHudTrigger` button helper. */
export interface PipHudTriggerOptions extends PipHudOptions {
  /** Optional parent container to append the progressive pop-out button into. */
  readonly host?: HTMLElement | null;
  /** Button label while PiP is closed (default `'Pop out HUD'`). */
  readonly labelOpen?: string;
  /** Button label while PiP is open (default `'Return HUD'`). */
  readonly labelClose?: string;
  /** Optional existing controller to share instead of creating one internally. */
  readonly controller?: PipHudHandle;
}

/** Progressive trigger button returned by `createPipHudTrigger`, or `null` when unsupported. */
export interface PipHudTriggerHandle {
  readonly button: HTMLButtonElement;
  readonly controller: PipHudHandle;
  dispose(): void;
}
