// Public contracts for `ui-world-screen-surface` (#4897, design 44: Screens in the world).
// Experimental HTML-in-canvas API details stay confined inside `./html-in-canvas.ts`; consumers talk
// only to `WorldScreenHandle`, `WorldScreenTextureSource`, and `uploadWorldScreenFrame`.

/** URL flag enabling W4 world screens in apps/web (`?flags=world-screens`). */
export const WORLD_SCREENS_FLAG = 'world-screens' as const;

/** Frame update budget per updated 512x384 world screen (ms, design 44 / task Step 4). */
export const WORLD_SCREEN_UPDATE_BUDGET_MS = 0.3;

export type WorldScreenRoute =
  | 'webgpu-element-image'
  | 'webgpu-direct'
  | '2d-bitmap-bridge'
  | 'panel-fallback';

export type WorldScreenApiVariant =
  | 'chrome-155-draw'
  | 'chrome-150-copy'
  | 'chrome-legacy-copy'
  | '2d-draw-element-image'
  | 'none';

export type WorldScreenPointerEventType = 'move' | 'down' | 'up' | 'click' | 'enter' | 'leave';

export interface WorldScreenSupportInfo {
  readonly supported: boolean;
  readonly apiVariant: WorldScreenApiVariant;
  readonly workerCapable: boolean;
  readonly route: WorldScreenRoute;
  readonly reason: string;
}

export interface WorldScreenTransferElementImagePayload {
  readonly kind: 'element-image';
  readonly image: Transferable;
  readonly apiVariant: Extract<
    WorldScreenApiVariant,
    'chrome-155-draw' | 'chrome-150-copy' | 'chrome-legacy-copy'
  >;
}

export interface WorldScreenTransferBitmapPayload {
  readonly kind: 'bitmap';
  readonly bitmap: ImageBitmap;
  readonly apiVariant: '2d-draw-element-image';
}

export type WorldScreenTransferPayload =
  | WorldScreenTransferElementImagePayload
  | WorldScreenTransferBitmapPayload;

export interface WorldScreenTransferFrame {
  readonly screenId: string;
  readonly version: number;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly captureMs: number;
  readonly payload: WorldScreenTransferPayload;
  readonly transferables: readonly Transferable[];
}

export interface WorldScreenUpdate {
  readonly screenId: string;
  readonly version: number;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly updateCostMs: number;
  readonly route: WorldScreenRoute;
}

export interface WorldScreenPointerOptions {
  readonly button?: number;
  readonly buttons?: number;
  readonly pointerId?: number;
  readonly pointerType?: 'mouse' | 'pen' | 'touch';
  readonly shiftKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly altKey?: boolean;
  readonly metaKey?: boolean;
}

export interface WorldScreenGeometryTransform {
  readonly canvasTransform?: DOMMatrixInit;
  readonly canvasClip?: DOMRectInit;
  readonly preserveHitTestOrder?: boolean;
}

/**
 * Live texture source produced when HTML-in-canvas is supported (`supported === true`).
 * Safe for both direct main-thread GPU upload (`drawToTexture`) and Render Worker transfer
 * (`captureFrame()` -> `uploadWorldScreenFrame(...)`).
 */
export interface WorldScreenTextureSource {
  readonly screenId: string;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly route: Exclude<WorldScreenRoute, 'panel-fallback'>;
  readonly apiVariant: Exclude<WorldScreenApiVariant, 'none'>;
  readonly workerCapable: boolean;
  readonly version: number;
  readonly lastUpdateCostMs: number;
  drawToTexture(queue: GPUQueue, texture: GPUTexture): boolean;
  captureFrame(): WorldScreenTransferFrame | null;
  onUpdate(listener: (update: WorldScreenUpdate) => void): () => void;
}

export interface WorldScreenOptions {
  /** Live HTML subtree to draw into a texture or show inside the fallback panel. */
  readonly element: HTMLElement;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly id?: string;
  readonly title?: string;
  /** Target WebGPU / OffscreenCanvas `<canvas>` element; if omitted, auto-discovers first `<canvas>` if present. */
  readonly canvas?: HTMLCanvasElement | null;
  /** Host element where `openAsPanel()` appends its fallback panel (defaults to `element.ownerDocument.body`). */
  readonly panelHost?: HTMLElement | null;
  /** Automatically call `openAsPanel()` when HTML-in-canvas is unsupported (defaults to `true`). */
  readonly autoOpenPanel?: boolean;
  readonly prefersReducedMotion?: boolean;
  readonly forcedColors?: boolean;
  /** Test / flag escape hatch to force plain-panel fallback cleanly. */
  readonly forcedUnsupported?: boolean;
  readonly onUpdate?: (update: WorldScreenUpdate) => void;
  readonly onPanelChange?: (open: boolean) => void;
  readonly onFocusChange?: (focused: boolean) => void;
}

export interface WorldScreenHandle {
  readonly id: string;
  readonly supported: boolean;
  readonly route: WorldScreenRoute;
  readonly apiVariant: WorldScreenApiVariant;
  readonly textureSource: WorldScreenTextureSource | null;
  readonly panelOpen: boolean;
  readonly disposed: boolean;
  pointerAt(
    u: number,
    v: number,
    type: WorldScreenPointerEventType,
    options?: WorldScreenPointerOptions,
  ): HTMLElement | null;
  focus(): boolean;
  blur(): boolean;
  openAsPanel(): HTMLElement | null;
  closePanel(): void;
  paintNow(): void;
  updateSize(widthPx: number, heightPx: number): void;
  syncGeometry(options: WorldScreenGeometryTransform): void;
  dispose(): void;
}
