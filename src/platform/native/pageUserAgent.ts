/**
 * How the Android app introduces itself to the websites whose pages it reads: as the
 * browser engine it is, with no more about the device than Chrome tells. On the other
 * targets the browser sees to that by itself.
 *
 * A WebView's own `User-Agent` names the phone's model, its build and the fact that an app
 * is asking; Chrome on the same phone has long replaced all of it by a fixed text (its
 * "User-Agent reduction"). Opening a story in the browser would send that, so reading the
 * page for the user sends the same. The name of this app would be worse in both ways: it
 * tells the site which app is used, and many refuse whatever isn't a browser.
 */
export function pageUserAgent(webView: string, platform: string): string {
  return webView
    .replace(/\([^()]*(?:\([^()]*\)[^()]*)*\)/, `(${platform})`) // the first bracket: the device
    .replace(/ Version\/[\d.]+/, "")
    .replace(/(Chrome\/\d+)[\d.]*/, "$1.0.0.0");
}
