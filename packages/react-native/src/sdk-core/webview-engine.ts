import type { TEngineListener, TSdkCoreEngine } from "@/sdk-core/shell";

/** The blank page SDK Core runs in: nothing may load into it, and `fetch` is refused. */
export const SDK_CORE_PAGE = `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'"></head><body></body></html>`;

const DELIVER = "__formbricksSdkCoreDeliver";
let nextKey = 0;

/** What the engine needs from the WebView: its `ref`. */
export interface TInjectable {
  injectJavaScript: (script: string) => void;
}

/**
 * SDK Core inside one function, so the helpers never become globals. Each frame starts with a
 * character saying what it carries: `m` a message, `e` a throw, `s` started, `f` failed.
 */
const script = (code: string): string => `(function () {
  var bridge = window.ReactNativeWebView;
  var core = null;
  function post(frame) { bridge.postMessage(frame); }
  function describe(error) {
    try { return error && error.stack ? String(error.stack) : String(error); }
    catch (ignored) { return "unknown error"; }
  }
  Object.defineProperty(window, "${DELIVER}", { value: function (frame) {
    if (!core) { return; }
    try { core.receive(frame); } catch (error) { post("e" + describe(error)); }
  } });
  try {
${code}
;
    var api = globalThis.formbricksSdkCore;
    if (!api || typeof api.createSdkCore !== "function") {
      throw new Error("the file does not define formbricksSdkCore.createSdkCore");
    }
    core = api.createSdkCore({ send: function (json) {
      if (typeof json === "string") { post("m" + json); }
    } });
    post("s");
  } catch (error) {
    post("f" + describe(error));
  }
})();
true;`;

/**
 * SDK Core in the 0×0 WebView that `<Formbricks />` renders (`SdkCoreWebView`), which hands this
 * engine its ref, page load, messages and failures. SDK Core goes in with one `injectJavaScript`
 * once the blank page is up: Hermes never runs it. The page follows no navigation, and nothing
 * app-wide (cache, cookies, storage) is touched.
 */
export class WebViewSdkCoreEngine implements TSdkCoreEngine {
  /** A React key: each engine needs a fresh page, since a page runs only one copy. */
  readonly key: number;
  private code = "";
  private listener: TEngineListener | null = null;
  private webView: TInjectable | null = null;
  private pageLoaded = false;
  private injected = false;
  private started = false;

  constructor() {
    nextKey += 1;
    this.key = nextKey;
  }

  start(code: string, listener: TEngineListener): void {
    this.code = code;
    this.listener = listener;
    this.inject();
  }

  attach(webView: TInjectable | null): void {
    this.webView = webView;
    this.inject();
  }

  onPageLoaded(): void {
    this.pageLoaded = true;
    this.inject();
  }

  allowsNavigation(url: string): boolean {
    return url === "about:blank";
  }

  handleFrame(frame: string): void {
    const listener = this.listener;
    if (!listener || frame.length === 0) return;
    const body = frame.slice(1);
    switch (frame[0]) {
      case "m":
        listener.onMessage(body);
        return;
      case "e":
        listener.onThrow(body);
        return;
      case "s":
        this.started = true;
        listener.onStarted();
        return;
      case "f":
        this.fail(`SDK Core could not start in the WebView: ${body}`);
        return;
      default:
    }
  }

  fail(reason: string): void {
    const listener = this.listener;
    this.close();
    listener?.onFailure(reason);
  }

  send(json: string): void {
    if (!this.started || !this.listener) return;
    // JSON leaves U+2028 and U+2029 as they are; escaped, they can't end a line in the script.
    const frame = JSON.stringify(json)
      .replaceAll("\u2028", String.raw`\u2028`)
      .replaceAll("\u2029", String.raw`\u2029`);
    this.webView?.injectJavaScript(`window.${DELIVER}(${frame}); true;`);
  }

  close(): void {
    this.listener = null;
  }

  private inject(): void {
    if (!this.listener || !this.webView || !this.pageLoaded || this.injected)
      return;
    this.injected = true;
    this.listener.onCodeWillRun();
    this.webView.injectJavaScript(script(this.code));
  }
}
