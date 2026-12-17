// Playwright needs consecutive frames to verify a stable click target. Keep both
// players on the desktop layout but shade a quarter of the pixels on SwiftShader.
export function smokeDisplay(url: URL, launch: { headless?: boolean; args?: readonly string[] }) {
  const viewport = { width: 1280, height: 800 };
  if (
    launch.headless &&
    launch.args?.includes('--use-vulkan=swiftshader') &&
    !url.searchParams.has('q') &&
    !url.searchParams.has('quality')
  ) {
    url.searchParams.set('q', 'low');
    return { viewport, deviceScaleFactor: 0.5 };
  }
  return { viewport };
}
