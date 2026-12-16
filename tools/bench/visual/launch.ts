export type VisualMode = 'software' | 'hardware';

/** Match setup-webgpu's SwiftShader wrapper only on explicitly software Linux runs.
 * Dawn and the compositor must use the same Vulkan backend to share the rendered frame (#333).
 * Linux headless Chromium can also select SwiftShader without an explicit request. Serialize
 * both paths so two pages never race to compile shaders against the same first-frame budget.
 */
export function visualLaunchSettings(
  mode: VisualMode,
  platform: string = process.platform,
  software = process.env.ARCWARD_WEBGPU_SOFTWARE,
) {
  const requested = (software ?? '').trim().toLowerCase();
  const linuxSoftware = mode === 'software' && platform === 'linux';
  const swiftShader = linuxSoftware && !['', '0', 'false'].includes(requested);
  return {
    args: swiftShader ? ['--use-vulkan=swiftshader', '--enable-unsafe-swiftshader'] : [],
    concurrency: linuxSoftware ? 1 : undefined,
    requireSoftware: swiftShader,
  };
}
