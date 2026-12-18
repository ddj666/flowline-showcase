export const routeAssetErrorEvent = 'vite:preloadError'
const preloadErrors = new WeakSet<object>()

export function watchRouteAssets() {
  window.addEventListener(routeAssetErrorEvent, (event) => {
    const { payload } = event as Event & { payload?: unknown }
    if (typeof payload === 'object' && payload !== null) preloadErrors.add(payload)
  })
}

export function isRouteAssetError(error: unknown) {
  return typeof error === 'object' && error !== null && preloadErrors.has(error)
}
