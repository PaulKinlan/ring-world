self.onmessage = async (e) => {
  const out = { got: e.data.img ? Object.prototype.toString.call(e.data.img) : null,
    gpu_draw: typeof GPUQueue?.prototype.drawElementImageToTexture,
    oc2d_draw: typeof OffscreenCanvasRenderingContext2D?.prototype.drawElementImage, log: [] };
  try {
    const adapter = await navigator.gpu.requestAdapter();
    const device = await adapter.requestDevice();
    const tex = device.createTexture({ size: [512,384], format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST|GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.COPY_SRC });
    if (e.data.img) {
      const t0 = performance.now();
      try { device.queue.drawElementImageToTexture({ source: e.data.img }, { texture: tex, size: { width: 512, height: 384 } });
        out.workerGpuMs = performance.now() - t0; } catch (err) { out.log.push('worker gpu draw: ' + err.message); }
      try { const oc = new OffscreenCanvas(512,384); const ctx = oc.getContext('2d');
        const t1 = performance.now(); ctx.drawElementImage(e.data.img, 0, 0); out.worker2dMs = performance.now() - t1;
        const t2 = performance.now(); const bmp = oc.transferToImageBitmap();
        device.queue.copyExternalImageToTexture({ source: bmp }, { texture: tex }, [512,384]); out.bitmapBridgeMs = performance.now() - t2;
      } catch (err) { out.log.push('worker 2d: ' + err.message); }
    }
  } catch (err) { out.log.push('worker: ' + err.message); }
  self.postMessage(out);
};
