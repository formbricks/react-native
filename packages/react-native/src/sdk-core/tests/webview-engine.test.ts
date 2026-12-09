import { createContext, runInContext } from "node:vm";
import { describe, expect, test, vi } from "vitest";
import type { TEngineListener } from "@/sdk-core/shell";
import { SDK_CORE_PAGE, WebViewSdkCoreEngine } from "@/sdk-core/webview-engine";

/** A stand-in for the page: runs what the engine injects, as the WebView would. */
const fakePage = () => {
  const frames: string[] = [];
  const window: Record<string, unknown> = {
    ReactNativeWebView: {
      postMessage: (frame: string) => {
        frames.push(frame);
      },
    },
  };
  window.window = window;
  const scope = createContext(window);
  const webView = {
    injectJavaScript: vi.fn((script: string) => {
      runInContext(script, scope);
    }),
  };
  return { frames, webView };
};

const listener = (): TEngineListener &
  Record<string, ReturnType<typeof vi.fn>> => ({
  onCodeWillRun: vi.fn(),
  onStarted: vi.fn(),
  onMessage: vi.fn(),
  onThrow: vi.fn(),
  onFailure: vi.fn(),
});

/** A tiny SDK Core: echoes every message back, and throws on "boom". */
const ECHO_CORE = `
globalThis.formbricksSdkCore = { createSdkCore: function (host) {
  return { receive: function (json) {
    if (json === '"boom"') { throw new Error("boom"); }
    host.send(json);
    host.send(42);
  } };
} };`;

describe("WebViewSdkCoreEngine", () => {
  test("the page is blank and allows nothing to load", () => {
    expect(SDK_CORE_PAGE).toContain(
      `<meta http-equiv="Content-Security-Policy" content="default-src 'none'">`,
    );
    expect(SDK_CORE_PAGE).not.toContain("<script");
  });

  test("injects SDK Core once the page is up and the WebView is attached, then reports it started", () => {
    const page = fakePage();
    const engine = new WebViewSdkCoreEngine();
    const events = listener();

    engine.start(ECHO_CORE, events);
    engine.attach(page.webView);
    expect(page.webView.injectJavaScript).not.toHaveBeenCalled();

    engine.onPageLoaded();
    engine.onPageLoaded();
    expect(page.webView.injectJavaScript).toHaveBeenCalledTimes(1);

    for (const frame of page.frames.splice(0)) engine.handleFrame(frame);
    expect(events.onStarted).toHaveBeenCalledTimes(1);
  });

  test("says the code is about to run only once the page is up, right before injecting it", () => {
    const page = fakePage();
    const engine = new WebViewSdkCoreEngine();
    const events = listener();
    vi.mocked(events.onCodeWillRun).mockImplementation(() => {
      expect(page.webView.injectJavaScript).not.toHaveBeenCalled();
    });

    engine.start(ECHO_CORE, events);
    engine.attach(page.webView);
    expect(events.onCodeWillRun).not.toHaveBeenCalled();

    engine.onPageLoaded();
    expect(events.onCodeWillRun).toHaveBeenCalledTimes(1);
    expect(page.webView.injectJavaScript).toHaveBeenCalledTimes(1);
  });

  test("carries messages both ways, unchanged, and drops what is not a string", () => {
    const page = fakePage();
    const engine = new WebViewSdkCoreEngine();
    const events = listener();
    engine.start(ECHO_CORE, events);
    engine.attach(page.webView);
    engine.onPageLoaded();
    for (const frame of page.frames.splice(0)) engine.handleFrame(frame);

    const json = JSON.stringify({
      text: 'quote " \\ \n \u2028 \u2029 ü 😀 </script>',
    });
    engine.send(json);
    for (const frame of page.frames.splice(0)) engine.handleFrame(frame);

    expect(events.onMessage).toHaveBeenCalledTimes(1);
    expect(events.onMessage).toHaveBeenCalledWith(json);
  });

  test("escapes U+2028 and U+2029 in the injected script", () => {
    const page = fakePage();
    const engine = new WebViewSdkCoreEngine();
    engine.start(ECHO_CORE, listener());
    engine.attach(page.webView);
    engine.onPageLoaded();
    for (const frame of page.frames.splice(0)) engine.handleFrame(frame);

    engine.send('"a\u2028b\u2029c"');

    const script = page.webView.injectJavaScript.mock.lastCall?.[0];
    expect(script).toContain(String.raw`a\u2028b\u2029c`);
    expect(script).not.toMatch(/[\u2028\u2029]/);
  });

  test("reports a throw in receive and keeps going", () => {
    const page = fakePage();
    const engine = new WebViewSdkCoreEngine();
    const events = listener();
    engine.start(ECHO_CORE, events);
    engine.attach(page.webView);
    engine.onPageLoaded();
    for (const frame of page.frames.splice(0)) engine.handleFrame(frame);

    engine.send('"boom"');
    engine.send('"ok"');
    for (const frame of page.frames.splice(0)) engine.handleFrame(frame);

    expect(events.onThrow).toHaveBeenCalledWith(
      expect.stringContaining("boom"),
    );
    expect(events.onMessage).toHaveBeenCalledWith('"ok"');
  });

  test("reports a file without createSdkCore as a failure", () => {
    const page = fakePage();
    const engine = new WebViewSdkCoreEngine();
    const events = listener();
    engine.start("var nothing = 1;", events);
    engine.attach(page.webView);
    engine.onPageLoaded();

    for (const frame of page.frames.splice(0)) engine.handleFrame(frame);

    expect(events.onFailure).toHaveBeenCalledWith(
      expect.stringContaining("formbricksSdkCore.createSdkCore"),
    );
    expect(events.onStarted).not.toHaveBeenCalled();
  });

  test("reports a file that throws while it loads as a failure", () => {
    const page = fakePage();
    const engine = new WebViewSdkCoreEngine();
    const events = listener();
    engine.start("throw new Error('no API');", events);
    engine.attach(page.webView);
    engine.onPageLoaded();

    for (const frame of page.frames.splice(0)) engine.handleFrame(frame);

    expect(events.onFailure).toHaveBeenCalledWith(
      expect.stringContaining("no API"),
    );
    expect(events.onStarted).not.toHaveBeenCalled();
  });

  test("each engine has its own key, so each gets a fresh page", () => {
    expect(new WebViewSdkCoreEngine().key).not.toBe(
      new WebViewSdkCoreEngine().key,
    );
  });

  test("sends nothing before SDK Core started, and nothing reaches the listener after close", () => {
    const page = fakePage();
    const engine = new WebViewSdkCoreEngine();
    const events = listener();
    engine.start(ECHO_CORE, events);
    engine.attach(page.webView);

    engine.send('"early"');
    expect(page.webView.injectJavaScript).not.toHaveBeenCalled();

    engine.onPageLoaded();
    for (const frame of page.frames.splice(0)) engine.handleFrame(frame);
    engine.close();
    engine.send('"late"');
    engine.handleFrame('m"late"');
    engine.fail("gone");

    expect(events.onMessage).not.toHaveBeenCalled();
    expect(events.onFailure).not.toHaveBeenCalled();
  });

  test("a WebView that fails ends the engine once", () => {
    const engine = new WebViewSdkCoreEngine();
    const events = listener();
    engine.start(ECHO_CORE, events);

    engine.fail("the web content process ended");
    engine.fail("again");

    expect(events.onFailure).toHaveBeenCalledTimes(1);
    expect(events.onFailure).toHaveBeenCalledWith(
      "the web content process ended",
    );
  });

  test("only the blank page itself may load", () => {
    const engine = new WebViewSdkCoreEngine();

    expect(engine.allowsNavigation("about:blank")).toBe(true);
    expect(engine.allowsNavigation("https://app.formbricks.com")).toBe(false);
    expect(engine.allowsNavigation("javascript:alert(1)")).toBe(false);
  });

  test("ignores frames it does not know", () => {
    const engine = new WebViewSdkCoreEngine();
    const events = listener();
    engine.start(ECHO_CORE, events);

    engine.handleFrame("");
    engine.handleFrame("x-what");

    expect(
      Object.values(events).every((fn) => fn.mock.calls.length === 0),
    ).toBe(true);
  });
});
