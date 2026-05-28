/**
 * The stay-cool page (chrome-extension://<id>/new-tab.html) is what a
 * blank/idle visit shows. It's a UI fallback, not a "view" the user
 * wants counted or surfaced — so we hide it from the bubble count and
 * replace the URL bar text with a friendlier prompt.
 *
 * The extension id varies per build/install; match on the path suffix
 * and the chrome-extension scheme only.
 */
export function isStayCoolPage(url: string | null | undefined): boolean {
  if (!url) return true // no url = blank = stay-cool spirit
  if (url === 'about:blank') return true
  return url.startsWith('chrome-extension://') && url.endsWith('/new-tab.html')
}
