# Android: where did WebGPU startup stop?

Browser-side audit for [#7280](https://github.com/PaulKinlan/ring-world/issues/7280)
and [#7279](https://github.com/PaulKinlan/ring-world/issues/7279), Arcward `821ab1c60`.

**First split Samsung reports by GPU, not handset brand.** A Galaxy with Snapdragon/Adreno,
Exynos/Mali and Exynos/Xclipse represents three different cases. Chromium explicitly
blocks Samsung Xclipse in the [Android vendor switch](https://github.com/chromium/chromium/blob/main/gpu/config/webgpu_blocklist_impl.cc#L107-L176).
That can exclude the adapter even when the API exists. It does **not** explain a
Mali or Adreno failure. The report so far is “no graphics adapter” with `navigator.gpu`
present; no paired phone traces, driver versions or confirmed cause yet. The
[earlier compatibility sample](../questions/2026-12-18-compat-level.md) has no such pairing either.

## Version matrix — expectations, not device measurements

Read across each row on stock settings, secure top-level page, full (core) request.
Every physical cell is **unmeasured**. E = passes this OS/vendor gate only; B =
blocked by the cited upstream rule; P = before published API support, not expected
by default; ? = verify actual product/provider, not infer from Chromium. Test
both Exynos and non-Exynos Mali where available. Skip impossible hardware/OS pairs
as N/A, not failures. Record the actual installed version for each repeat.

| Browser/provider version | Android | Snapdragon Adreno | Arm Mali (incl. Exynos) | Exynos Xclipse |
| --- | --- | --- | --- | --- |
| Chrome 120 or earlier | 12+ | P | P | P |
| Chrome 121 launch | 12+ | E | E | outside launch set |
| Chrome 131.0.6778.85 | 10–11 | B | B | N/A |
| Chrome 131.0.6778.85 | 12–14 | E | E | B |
| Chrome 146.0.7680.80 | 10–11 | B (Vulkan) | B (Vulkan) | N/A |
| Chrome 146.0.7680.80 | 12–16 | E | E | B |
| Samsung Internet ≤24 | 12+ | P | P | P |
| Samsung Internet 25.0 and current stable separately | 10–11 | ? | ? | N/A |
| Samsung Internet 25.0 and current stable separately | 12–16 | ? | ? | ? |
| Android WebView ≤120 | 12+ | P | P | P |
| Android WebView 121 and 146 separately | 10–11 | ? | ? | N/A |
| Android WebView 121 and 146 separately | 12–16 | ? | ? | ? |

- [Chrome 121 launch](https://developer.chrome.com/blog/new-in-webgpu-121),
  [131 source](https://github.com/chromium/chromium/blob/131.0.6778.85/gpu/config/webgpu_blocklist_impl.cc#L53-L68)
  and [146 source](https://github.com/chromium/chromium/blob/146.0.7680.80/gpu/config/webgpu_blocklist_impl.cc#L112-L153):
  Android 12 is the Vulkan floor here for Arm/Qualcomm. Samsung vendor falls
  through to limited support in those tags. [146 compatibility](https://developer.chrome.com/blog/new-in-webgpu-146)
  can use OpenGL ES 3.1; that is neither core support nor a forced fallback adapter.
- [MDN BCD 8.1.14](https://cdn.jsdelivr.net/npm/@mdn/browser-compat-data@8.1.14/data.json),
  `api.Navigator.gpu` and `api.GPU.requestAdapter`, lists Chrome Android 121,
  Samsung Internet 25.0 and WebView 121. The latter two are [mirrored entries](https://github.com/mdn/browser-compat-data/blob/main/api/GPU.json),
  not verification that the embedder enables WebGPU. Check installed stable first;
  historical rows are source controls, not instructions to downgrade.

## Collect one paired report

1. On the **same phone**, try Chrome, Samsung Internet and an authorized test
   WebView loading the same public Arcward build. Record Android major and browser
   version/channel from About; for WebView use the active provider version from
   Android settings, not installed Chrome. Note host hardware acceleration and JS
   enabled/disabled/unknown. Keep power mode and browser flags constant.
2. Locally inspect `chrome://gpu` in Chrome (equivalent product diagnostics if
   available; otherwise unknown). Compare Graphics Feature Status **WebGPU** and
   **Vulkan** separately, Problems Detected (blocklist/command line, GPU process
   failure or none), Dawn adapter backend if listed, GPU family and driver version.
   Vulkan compositor status alone does not tell you Dawn's backend. Record exact
   versions privately; compare before/after an official update one variable at a
   time. Note default vs modified WebGPU/Vulkan/graphics acceleration flags or
   managed restrictions. Never bypass a blocklist or turn off protection to test.
   [Chrome troubleshooting](https://developer.chrome.com/docs/web-platform/webgpu/troubleshooting-tips).
3. Open `https://arcward.app/` directly, then compare the failing launch context.
   Check `isSecureContext` in the actual frame (including ancestor effects),
   document response Permissions-Policy, parent iframe `allow`/sandbox and console
   policy violations. [Production headers](../../apps/collector/src/headers.ts)
   normally enforce CSP `frame-ancestors 'none'`: a refused frame never ran the
   game. There is no `webgpu` directive in [Chromium 146's policy list](https://github.com/chromium/chromium/blob/146.0.7680.80/services/network/public/cpp/permissions_policy/permissions_policy_features.json5);
   don't interpret an unknown token as denial or recommend `allow="webgpu"`.
   A top-level WebView is not necessarily an iframe.
4. Record normal startup **before** probing. On builds containing [#7283](https://github.com/PaulKinlan/ring-world/pull/7283)
   compare `?gpu-trace=1` worker stages. For an independent control, a developer
   can [inspect a consenting test device](https://developer.chrome.com/docs/devtools/remote-debugging/)
   from a trusted computer, select the relevant page/frame, review and run the
   snippet below in DevTools, then disconnect and revoke debugging. Don't enable
   debugging in a production WebView. If inaccessible mark untested. No console
   access needed to report the symptom.

### Local control (window, fresh adapter per option, no network or storage)

Start with **no** optional features or raised limits. Repeat with `firstAttempt`
set to `true` to compare the renderer's initial feature/limit request (not its
retry ladder). Keep the short feature list local. This uses a detached canvas,
not the game's. `ok` means configure returned without scoped validation
error or observed early loss, not that a frame rendered. A hanging request is
pending, not null; rerun just that option after reload if needed.

```js
(async () => {
  const firstAttempt = false;
  const gpu = navigator.gpu;
  const rows = [{ secure: isSecureContext, framed: self !== top, gpu: !!gpu }];
  if (!gpu) return rows;
  for (const [option, options] of Object.entries({
    high: { powerPreference: 'high-performance' },
    normal: {}, low: { powerPreference: 'low-power' },
    fallback: { forceFallbackAdapter: true },
  })) {
    const row = { option, result: 'reject' };
    rows.push(row);
    let device, context, closing = false;
    try {
      const a = await gpu.requestAdapter(options);
      if (!a) { row.result = 'null'; continue; }
      row.result = 'metadata';
      const vendor = a.info?.vendor;
      row.vendor = ['arm', 'qualcomm', 'samsung'].includes(vendor) ? vendor : 'other/unknown';
      row.fallback = a.info?.isFallbackAdapter ?? a.isFallbackAdapter ?? 'unknown';
      row.layers = Math.min(2048, a.limits.maxTextureArrayLayers);
      row.requiredFeatures = firstAttempt ? [
        'timestamp-query', 'texture-compression-bc', 'shader-f16', 'subgroups',
        'texture-compression-astc', 'uniform-buffer-standard-layout',
        'texture-formats-tier1', 'texture-formats-tier2',
      ].filter(f => a.features.has(f)) : [];
      row.requiredLimits = firstAttempt && row.layers > 256
        ? { maxTextureArrayLayers: row.layers } : {};
      row.result = 'device';
      device = await a.requestDevice({
        requiredFeatures: row.requiredFeatures, requiredLimits: row.requiredLimits,
      });
      device.lost.then(() => { if (!closing) row.lost = true; });
      row.result = 'context';
      context = document.createElement('canvas').getContext('webgpu');
      if (!context) continue;
      row.result = 'format';
      const format = gpu.getPreferredCanvasFormat();
      row.result = 'configure';
      device.pushErrorScope('validation');
      context.configure({ device, format });
      row.result = await device.popErrorScope() ? 'validation' : 'ok';
    } catch { /* retain stage only, never exception text */ }
    finally {
      closing = true;
      try { context?.unconfigure(); } finally { device?.destroy(); }
      console.log(option, row.result);
    }
  }
  return rows;
})()
```

## Route the evidence

- **Before renderer requests:** insecure context, blocked navigation, JS disabled
  or missing API. [Fallback boot](../../apps/web/src/fallback/boot.ts) can also
  be forced with `preview-fallback`. API presence proves none of the next steps.
- **Adapter selection:** distinguish null from throw/rejection. Compare high with
  normal and low (preferences are hints). Only high failing repeatedly suggests
  an option-sensitive path; all three failing also outside the worker points to
  browser/environment investigation, not device limits. Forced fallback null alone
  is not a failure of core. [Quality probing](../../apps/web/src/quality.ts) is
  not worker success; [compat-request](../../apps/web/src/compat-request/probe.ts)
  is a separate diagnostic, not a renderer retry.
- **Device:** [createGpu](../../packages/render/src/device/device.ts) requests high,
  no forced fallback. Compare the bare control with each worker attempt. Record
  the [feature rung](../../packages/render/src/device/capabilities.ts): supported
  timestamp-query/texture-compression-bc base, shader-f16, subgroups, then supported
  extensions (ASTC, uniform-buffer-standard-layout, texture-formats-tier1/2).
  Attempts strip extensions, subgroups, f16, then base. `maxTextureArrayLayers`
  is requested at the capped `layers` above only if >256; a non-loss rejection
  can retry without the raised limit. Record rejection vs loss separately. Bare
  success narrows the comparison, not proof of a bad feature: realm and timing differ.
- **Canvas or later:** compare worker OffscreenCanvas context and [output configuration](../../packages/render/src/frame/output.ts)
  separately. A device followed by context null, validation error, loss or boot
  failure is not a missing adapter. Compare actual stages, not [help wording](../../apps/web/src/gpu-help/classify.ts).

Please post **only a hand-checked summary** on [#7279](https://github.com/PaulKinlan/ring-world/issues/7279),
one row per run, including successful controls. Unknown is useful. Omit exact
versions beyond major, raw adapter info, feature/limit dumps, UA, model/IDs,
URLs, account data, logs and screenshots. Do not upload diagnostic pages.

```text
browser/provider major | Android major | SoC/GPU family | driver major or unknown
secure? top/frame/WebView | policy refusal? | flags default/modified/unknown
WebGPU/Vulkan status | block reason category | navigator.gpu page/worker
high/normal/low/forced results + fallback bit | worker feature rung + layers raised/default
worker device/loss/context/configure | first failing stage | repeat count
```
