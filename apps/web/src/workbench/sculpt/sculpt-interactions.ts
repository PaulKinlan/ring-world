// Canvas pointer orbit/pan/zoom/pin-picking and local/Nano-Banana file handlers for `/wb/sculpt/` (#5860).
import type { DecodedModel } from '@arcward/core';
import { type SculptCameraState, screenPointToWorldRay } from './camera.ts';
import { createFeedbackPin, type FeedbackPin, pickMeshSurface } from './feedback-pins.ts';
import { decodeSculptGlb } from './glb-codec.ts';
import {
  buildReliefNormalRgbaFromHeights,
  loadImageRgbaPixels,
  type NanoBananaMode,
  requestNanoBananaImage,
} from './nano-banana-client.ts';
import { blobToBase64, type SculptUiHandles } from './sculpt-ui.ts';
import type { SculptGpuViewport } from './viewport-gpu.ts';

interface SculptInteractionHost {
  getCamera(): SculptCameraState;
  setCamera(next: SculptCameraState): void;
  getViewport(): SculptGpuViewport | null;
  getDecoded(): DecodedModel | null;
  isPinMode(): boolean;
  isPointerActive(): boolean;
  setPointerActive(down: boolean): void;
  onPinAdded(pin: FeedbackPin): void;
  onLocalGlbLoaded(name: string, decoded: DecodedModel): Promise<void>;
  onCustomReliefStateChanged?(active: boolean): void;
}

export async function applyStudioImageUrl(
  ui: SculptUiHandles,
  viewport: SculptGpuViewport | null,
  target: 'front' | 'side' | 'relief',
  srcUrl: string,
  alreadyTangentNormal = false,
): Promise<void> {
  const { rgba, width, height } = await loadImageRgbaPixels(srcUrl);
  if (!viewport) return;
  if (target === 'relief') {
    const texBytes = alreadyTangentNormal
      ? new Uint8Array(rgba.buffer, rgba.byteOffset, rgba.byteLength)
      : buildReliefNormalRgbaFromHeights(rgba, width, height, 2.6);
    viewport.setReliefTexture(texBytes, width, height);
    if (Number(ui.sReliefAmt.input.value) === 0) {
      ui.sReliefAmt.input.value = '0.85';
      ui.sReliefAmt.valEl.textContent = '0.85';
    }
    return;
  }
  viewport.setBlueprintTexture(target, rgba, width, height);
  const slider = target === 'front' ? ui.sFrontOp : ui.sSideOp;
  if (Number(slider.input.value) === 0) {
    slider.input.value = '0.35';
    slider.valEl.textContent = '0.35';
  }
}

export function attachCanvasAndMediaHandlers(
  ui: SculptUiHandles,
  host: SculptInteractionHost,
): void {
  ui.btnUploadGlb.addEventListener('click', () => ui.fileGlbInput.click());
  ui.fileGlbInput.addEventListener('change', () => {
    const f = ui.fileGlbInput.files?.[0];
    if (!f) return;
    void f.arrayBuffer().then((buf) => host.onLocalGlbLoaded(f.name, decodeSculptGlb(buf)));
  });

  ui.btnUploadFront.addEventListener('click', () => ui.fileFrontInput.click());
  ui.btnUploadSide.addEventListener('click', () => ui.fileSideInput.click());
  ui.btnUploadRelief.addEventListener('click', () => ui.fileReliefInput.click());
  ui.btnClearRelief.addEventListener('click', () => {
    host.onCustomReliefStateChanged?.(false);
    ui.sReliefAmt.input.value = '0';
    ui.sReliefAmt.valEl.textContent = '0';
  });

  const processOfflineDrop = async (file: File, mode: NanoBananaMode) => {
    const objUrl = URL.createObjectURL(file);
    try {
      if (mode === 'blueprint') {
        await applyStudioImageUrl(ui, host.getViewport(), 'front', objUrl, false);
        ui.nanoStatusLine.textContent = `Loaded local blueprint plate (${file.name}).`;
        return;
      }
      host.onCustomReliefStateChanged?.(true);
      const b64 = await blobToBase64(file);
      const mimeType = file.type || 'image/png';
      const bridgeRes = await requestNanoBananaImage({
        mode,
        subject: file.name.replace(/\.[^.]+$/, ''),
        offlinePlateBase64: b64,
        offlinePlateMimeType: mimeType,
      });
      if (bridgeRes.ok && bridgeRes.imageDataUrl) {
        await applyStudioImageUrl(
          ui,
          host.getViewport(),
          'relief',
          bridgeRes.imageDataUrl,
          Boolean(bridgeRes.alreadyTangentNormal),
        );
        ui.nanoStatusLine.textContent = bridgeRes.seamlessSummary
          ? `Converted offline ${mode} via Design 71 bridge (${bridgeRes.seamlessSummary}).`
          : `Converted offline ${mode} via Design 71 bridge.`;
        return;
      }
      await applyStudioImageUrl(ui, host.getViewport(), 'relief', objUrl, false);
      ui.nanoStatusLine.textContent = `Loaded local relief plate via browser Sobel (${file.name}).`;
    } finally {
      URL.revokeObjectURL(objUrl);
    }
  };

  for (const [inputEl, plane] of [
    [ui.fileFrontInput, 'front'],
    [ui.fileSideInput, 'side'],
    [ui.fileReliefInput, 'relief'],
  ] as const) {
    inputEl.addEventListener('change', () => {
      const f = inputEl.files?.[0];
      if (!f) return;
      if (plane === 'relief') {
        void processOfflineDrop(f, 'pbr-relief');
        return;
      }
      const objUrl = URL.createObjectURL(f);
      void applyStudioImageUrl(ui, host.getViewport(), plane, objUrl, false).finally(() =>
        URL.revokeObjectURL(objUrl),
      );
    });
  }

  ui.nanoDrop.addEventListener('dragover', (e) => e.preventDefault());
  ui.nanoDrop.addEventListener('drop', (e) => {
    e.preventDefault();
    const f = e.dataTransfer?.files?.[0];
    if (!f) return;
    const mode = (ui.selNanoMode.value as NanoBananaMode) || 'pbr-relief';
    void processOfflineDrop(f, mode);
  });

  ui.btnNanoGen.addEventListener('click', () => {
    const mode = (ui.selNanoMode.value as NanoBananaMode) || 'blueprint';
    ui.btnNanoGen.disabled = true;
    void requestNanoBananaImage({ prompt: ui.nanoPrompt.value, subject: ui.selSource.value, mode })
      .then(async (res) => {
        if (!res.ok || !res.imageDataUrl) {
          ui.nanoStatusLine.textContent = `Nano Banana: ${res.error ?? 'offline fallback active'}`;
          return;
        }
        const target = mode === 'blueprint' ? 'front' : 'relief';
        if (target === 'relief') host.onCustomReliefStateChanged?.(true);
        await applyStudioImageUrl(
          ui,
          host.getViewport(),
          target,
          res.imageDataUrl,
          Boolean(res.alreadyTangentNormal),
        );
        ui.nanoStatusLine.textContent = res.seamlessSummary
          ? `Generated ${mode} (${res.seamlessSummary}).`
          : `Generated ${mode} successfully.`;
      })
      .finally(() => {
        ui.btnNanoGen.disabled = false;
      });
  });

  let movedPx = 0;
  let lastPx = 0;
  let lastPy = 0;
  ui.canvas.addEventListener('pointerdown', (e) => {
    host.setPointerActive(true);
    movedPx = 0;
    lastPx = e.clientX;
    lastPy = e.clientY;
    ui.canvas.setPointerCapture(e.pointerId);
  });

  ui.canvas.addEventListener('pointermove', (e) => {
    if (!host.isPointerActive()) return;
    const dx = e.clientX - lastPx;
    const dy = e.clientY - lastPy;
    movedPx += Math.hypot(dx, dy);
    lastPx = e.clientX;
    lastPy = e.clientY;
    const cam = host.getCamera();
    if (e.shiftKey || e.buttons === 2) {
      const scale = cam.distance * 0.0018;
      const cy = Math.cos(cam.yaw);
      const sy = Math.sin(cam.yaw);
      host.setCamera({
        ...cam,
        target: [
          cam.target[0] - dx * scale * cy,
          cam.target[1] + dy * scale,
          cam.target[2] + dx * scale * sy,
        ],
      });
    } else {
      ui.chkTurntable.checked = false;
      host.setCamera({
        ...cam,
        yaw: cam.yaw - dx * 0.007,
        pitch: Math.max(-1.45, Math.min(1.45, cam.pitch + dy * 0.006)),
        autoTurntable: false,
      });
    }
  });

  ui.canvas.addEventListener('pointerup', (e) => {
    host.setPointerActive(false);
    const decoded = host.getDecoded();
    if (movedPx < 4 && decoded && (host.isPinMode() || e.altKey)) {
      const rect = ui.canvas.getBoundingClientRect();
      const cam = host.getCamera();
      const ray = screenPointToWorldRay(
        cam,
        e.clientX - rect.left,
        e.clientY - rect.top,
        rect.width,
        rect.height,
      );
      const hit = pickMeshSurface(decoded, ray.origin, ray.dir, decoded.lods[0]);
      if (hit) {
        host.onPinAdded(createFeedbackPin([], hit, ui.inputPinNote.value, 'three-quarter'));
      }
    }
  });

  ui.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  ui.canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const cam = host.getCamera();
      host.setCamera({
        ...cam,
        distance: Math.max(0.35, Math.min(250, cam.distance * (1 + e.deltaY * 0.001))),
      });
    },
    { passive: false },
  );
}
