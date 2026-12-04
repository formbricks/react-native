import { type JSX, useEffect, useRef, useState } from "react";
import {
  BackHandler,
  Keyboard,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  StyleSheet,
  View,
} from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { createAppearanceSync } from "@/components/utils/appearance-sync";
import { parseSurveyMessage } from "@/components/utils/survey-message";
import { getSurveyScriptUrl } from "@/components/utils/survey-script-url";
import {
  androidKeyboardPadding,
  getPassthroughFrames,
  parseCardRectMessage,
  type TCardState,
} from "@/components/utils/survey-touch-region";
import {
  getAppearance,
  resolveAppearance,
  type TResolvedAppearance,
  watchResolvedAppearance,
} from "@/lib/common/appearance";
import { Logger } from "@/lib/common/logger";

const logger = Logger.getInstance();

/** Switches the open survey's appearance; `undefined` means there is nothing to send. */
const injectAppearance = (
  webView: WebView | null,
  resolved: TResolvedAppearance | undefined,
): void => {
  if (resolved === undefined) return;
  // Optional chaining: an older server's renderer has no setAppearance and stays light.
  webView?.injectJavaScript(
    `window.formbricksSurveys?.setAppearance?.(${JSON.stringify(resolved)}); true;`,
  );
};

/**
 * Reports what the survey page did, as the bridge's `survey.*` message type, or `survey.rendered`,
 * which only the shell hears (it stops the render timer).
 */
export type TSurveyEventReporter = (
  type: string,
  extra?: { responseId?: string; reason?: string },
) => void;

interface SurveyWebViewProps {
  /** SDK Core's `survey.show` props, passed to the renderer unchanged. */
  readonly props: Record<string, unknown>;
  readonly onEvent: TSurveyEventReporter;
}

/**
 * Shows the survey SDK Core asked for and reports what the page does. SDK Core decided everything
 * else (delay, language, styling, Embedded Data); the props go to the renderer as they came, except
 * `appearance`, which the shell resolves (`system` follows the app's own theme).
 */
export function SurveyWebView({
  props,
  onEvent,
}: SurveyWebViewProps): JSX.Element {
  const webViewRef = useRef<WebView>(null);
  /** The no-overlay host area, measured for the Android keyboard padding; never padded itself. */
  const hostRef = useRef<View>(null);
  /**
   * The appearance the survey opens with, frozen at display: it feeds `source`, and a change to
   * `source` reloads the WebView and loses the respondent's answers. Later changes reach the open
   * survey through `injectJavaScript` below instead.
   */
  const [initialAppearance] = useState<TResolvedAppearance>(() =>
    resolveAppearance(getAppearance()),
  );
  /** The card's state as the renderer reports it; see `TCardState` for why it has three values. */
  const [cardState, setCardState] = useState<TCardState>(undefined);
  /** The area a no-overlay survey renders over, so the WebView keeps exactly that size. */
  const [hostSize, setHostSize] = useState({ width: 0, height: 0 });
  /** Android only; see `androidKeyboardPadding`. */
  const [androidKeyboardHeight, setAndroidKeyboardHeight] = useState(0);

  useEffect(() => {
    if (Platform.OS !== "android") return;
    const subscriptions = [
      Keyboard.addListener("keyboardDidShow", (event) => {
        const keyboardTop = event.endCoordinates.screenY;
        hostRef.current?.measureInWindow((_x, y, _width, height) => {
          setAndroidKeyboardHeight(
            androidKeyboardPadding(y + height, keyboardTop),
          );
        });
      }),
      Keyboard.addListener("keyboardDidHide", () => {
        setAndroidKeyboardHeight(0);
      }),
    ];
    return () => {
      for (const subscription of subscriptions) subscription.remove();
    };
  }, []);

  // Switches an open survey in place. The first callback repeats the value the survey opened with;
  // skipped. Changes made before the renderer exists wait for its `onSurveyRendered` message (see
  // `createAppearanceSync`), or they would be dropped and then deduplicated forever.
  const appearanceSyncRef = useRef(createAppearanceSync());

  useEffect(() => {
    const appearanceSync = appearanceSyncRef.current;
    appearanceSync.reset(initialAppearance); // the value baked into the HTML
    return watchResolvedAppearance((resolved) => {
      injectAppearance(webViewRef.current, appearanceSync.onChange(resolved));
    });
  }, [initialAppearance]);

  const appUrl = typeof props.appUrl === "string" ? props.appUrl : "";
  const isPassThrough = (props.overlay ?? "none") === "none";
  const onCloseSurvey = (): void => {
    onEvent("survey.closed");
  };

  const webView = (
    <WebView
      ref={webViewRef}
      testID="formbricks-survey-webview"
      // Every URL passes here, so none reaches `Linking` without `openExternalUrl` deciding.
      originWhitelist={["*"]}
      source={{
        html: renderHtml({
          ...props,
          // The one prop the shell changes: only the shell sees the app's theme, so it resolves
          // `system` to light or dark here.
          appearance: initialAppearance,
          isWebEnvironment: false,
        }),
      }}
      style={styles.webView}
      contentMode="mobile"
      javaScriptEnabled
      domStorageEnabled
      // No `startInLoadingState`: its default loader is an opaque white full-screen view, which
      // flashes over dark apps. The transparent WebView shows nothing until the card paints.
      scrollEnabled={false}
      setSupportMultipleWindows={false}
      onShouldStartLoadWithRequest={(event) => {
        if (isAllowedWebViewNavigation(event.url, appUrl)) {
          return true;
        }

        void openExternalUrl(event.url);
        return false;
      }}
      onError={() => {
        onEvent("survey.failed", { reason: "the survey page failed to load" });
      }}
      // Fires for the main document only, on both platforms.
      onHttpError={(event) => {
        onEvent("survey.failed", {
          reason: `the survey page failed to load (HTTP ${event.nativeEvent.statusCode.toString()})`,
        });
      }}
      onRenderProcessGone={() => {
        onEvent("survey.failed", {
          reason: "the survey WebView's render process ended",
        });
      }}
      onContentProcessDidTerminate={() => {
        onEvent("survey.failed", {
          reason: "the survey WebView's content process ended",
        });
      }}
      onMessage={(event: WebViewMessageEvent) => {
        const message = parseSurveyMessage(event.nativeEvent.data);
        switch (message?.kind) {
          case "rendered":
            onEvent("survey.rendered");
            injectAppearance(
              webViewRef.current,
              appearanceSyncRef.current.onRendered(
                resolveAppearance(getAppearance()),
              ),
            );
            return;
          case "cardRect": {
            const card = parseCardRectMessage(message.data);
            if (card === undefined) {
              logger.error("Error parsing card rect from WebView.");
              return;
            }
            setCardState(card);
            return;
          }
          case "console":
            if (__DEV__) {
              console.info(`[Console] ${JSON.stringify(message.data)}`);
            }
            return;
          case "displayCreated":
            onEvent("survey.displayCreated");
            return;
          case "responseCreated":
            onEvent("survey.responseCreated", {
              responseId: message.responseId,
            });
            return;
          case "finished":
            onEvent("survey.finished", { responseId: message.responseId });
            return;
          case "openUrl":
            void openExternalUrl(message.url);
            return;
          case "close":
            onCloseSurvey();
            return;
          case "loadError":
            onEvent("survey.failed", {
              reason: "the survey renderer failed to load",
            });
            return;
          default:
            logger.error("Error parsing message from WebView.");
        }
      }}
    />
  );

  if (!isPassThrough) {
    return (
      <Modal
        animationType="slide"
        visible
        transparent
        onRequestClose={onCloseSurvey}
      >
        <View style={styles.modalContainer}>
          <KeyboardAvoidingView
            behavior="padding"
            style={styles.keyboardAvoidingView}
          >
            {webView}
          </KeyboardAvoidingView>
        </View>
      </Modal>
    );
  }

  // `overlay: none` renders in the host's own view tree instead of a <Modal>. A Modal is its own
  // native container and takes every touch however transparent it is, so it cannot let any
  // through. Here the WebView sits in a view clipped to the card (see `getPassthroughFrames`), and
  // a touch outside that clip reaches the host app.
  //
  // The tree shape below never changes between states — only styles do. A different shape would
  // remount the WebView, reload the survey and fire onDisplayCreated a second time.
  const frames = getPassthroughFrames(cardState, hostSize);

  // The bottom padding shrinks the measured host area, so the WebView shrinks with it and the
  // renderer re-lays out the card above the keyboard — and reports the new rect, which moves the
  // window with it. KeyboardAvoidingView supplies it on iOS; Android uses its own keyboard height.
  // Android gets no `behavior`: "padding" always writes its own paddingBottom over ours.
  //
  // The outer view is what the Android padding is measured against, so it must never carry the
  // padding itself; `collapsable={false}` stops Android flattening it away, which would leave
  // `measureInWindow` nothing to measure.
  return (
    <View
      ref={hostRef}
      collapsable={false}
      style={StyleSheet.absoluteFill}
      pointerEvents="box-none"
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={[
          StyleSheet.absoluteFill,
          { paddingBottom: androidKeyboardHeight },
        ]}
        pointerEvents="box-none"
      >
        <CloseOnBack onBack={onCloseSurvey} />
        <View
          style={styles.keyboardAvoidingView}
          pointerEvents="box-none"
          onLayout={(event) => {
            const { width, height } = event.nativeEvent.layout;
            setHostSize({ width, height });
          }}
        >
          <View style={frames.window}>
            <View style={frames.webViewFrame}>{webView}</View>
          </View>
        </View>
      </KeyboardAvoidingView>
    </View>
  );
}

/**
 * Back closes a no-overlay survey, as the Modal's `onRequestClose` does on the overlay path.
 * Letting it reach the host instead could navigate away and leave the survey over another screen.
 */
function CloseOnBack({ onBack }: Readonly<{ onBack: () => void }>): null {
  useEffect(() => {
    const subscription = BackHandler.addEventListener(
      "hardwareBackPress",
      () => {
        onBack();
        return true;
      },
    );
    return () => subscription.remove();
  }, [onBack]);
  return null;
}

const isAllowedWebViewNavigation = (
  candidateUrl: string,
  appUrl: string,
): boolean => {
  if (candidateUrl === "about:blank") {
    return true;
  }

  try {
    const allowedOrigin = new URL(appUrl).origin;
    return new URL(candidateUrl).origin === allowedOrigin;
  } catch {
    return false;
  }
};

// Web, mail and phone links open outside; no other scheme does.
const EXTERNAL_PROTOCOLS = new Set(["http:", "https:", "mailto:", "tel:"]);

/** Exported for tests — not re-exported from the package entry point. */
export const openExternalUrl = async (candidateUrl: string): Promise<void> => {
  try {
    const url = new URL(candidateUrl);
    if (!EXTERNAL_PROTOCOLS.has(url.protocol)) {
      logger.error(
        `Blocked unsupported external URL protocol: ${url.protocol}`,
      );
      return;
    }

    await Linking.openURL(url.toString());
  } catch (error) {
    logger.error(`Failed to open external URL: ${error as string}`);
  }
};

const styles = StyleSheet.create({
  modalContainer: {
    flex: 1,
  },
  keyboardAvoidingView: {
    flex: 1,
  },
  webView: {
    flex: 1,
    backgroundColor: "transparent",
  },
});

/** Exported for tests — not re-exported from the package entry point. */
export const renderHtml = (options: Record<string, unknown>): string => {
  const surveyScriptUrl = getSurveyScriptUrl(
    typeof options.appUrl === "string" ? options.appUrl : undefined,
  );

  if (!surveyScriptUrl) {
    return `
  <!doctype html>
  <html>
    <meta name="viewport" content="initial-scale=1.0, maximum-scale=1.0">
    <head>
      <title>Formbricks WebView Survey</title>
    </head>
    <body style="overflow: hidden; height: 100vh; margin: 0;">
    </body>
  </html>
  `;
  }

  // Escape "<" so survey content can't inject "</script>" (or "<script"/"<!--") and break
  // out of the inline <script> below: "<" occurs only inside JSON string values, and the
  // WebView's JS engine decodes the escaped "<" back to a literal "<" when parsing the
  // object literal, so the payload is preserved exactly. See ENG-1813.
  const optionsJson = JSON.stringify(options).replaceAll(
    "<",
    String.raw`\u003c`,
  );

  return `
  <!doctype html>
  <html>
    <meta name="viewport" content="initial-scale=1.0, maximum-scale=1.0">
    <head>
      <title>Formbricks WebView Survey</title>
    </head>
    <body style="overflow: hidden; height: 100vh; margin: 0;">
    </body>

    <script type="text/javascript">
    const consoleLog = (type, log) => window.ReactNativeWebView.postMessage(JSON.stringify({'type': 'Console', 'data': {'type': type, 'log': log}}));
    console = {
        log: (log) => consoleLog('log', log),
        debug: (log) => consoleLog('debug', log),
        info: (log) => consoleLog('info', log),
        warn: (log) => consoleLog('warn', log),
        error: (log) => consoleLog('error', log),
      };

      function onClose() {
        window.ReactNativeWebView.postMessage(JSON.stringify({ onClose: true }));
      };

      function onDisplayCreated() {
        window.ReactNativeWebView.postMessage(JSON.stringify({ onDisplayCreated: true }));
      };

      // Newer renderers pass the server's response id; older ones pass none.
      function onResponseCreated(responseId) {
        window.ReactNativeWebView.postMessage(JSON.stringify({ onResponseCreated: true, responseId: responseId }));
      };

      // Fires once the finished response has been accepted by the backend — the surveys library
      // gates this on \`isResponseSendingFinished\`, and \`getSetIsResponseSendingFinished\` below
      // flips that initial state to false.
      function onFinished(responseId) {
        window.ReactNativeWebView.postMessage(JSON.stringify({ onFinished: true, responseId: responseId }));
      };

      // Where the survey card is, so a no-overlay survey can let touches outside it through.
      // Only newer renderers call this; against an older server it never fires and the survey
      // keeps blocking the host as before.
      function onCardRectChange(rect) {
        window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'CardRect', data: rect }));
      };

      function getSetIsResponseSendingFinished() { /* noop — presence flips initial state to false so loading spinner renders until ResponseQueue resolves */ };
      function getSetIsError() { /* noop */ };

      function loadSurvey() {
        const options = ${optionsJson};
        const surveyProps = {
          ...options,
          onDisplayCreated,
          onResponseCreated,
          onFinished,
          onClose,
          onCardRectChange,
          getSetIsResponseSendingFinished,
          getSetIsError,
        };

        window.formbricksSurveys.renderSurvey(surveyProps);
        window.ReactNativeWebView.postMessage(JSON.stringify({ onSurveyRendered: true }));
      }

      const script = document.createElement("script");
      script.src = ${JSON.stringify(surveyScriptUrl)};
      script.async = true;
      script.onload = () => loadSurvey();
      script.onerror = () => {
        window.ReactNativeWebView.postMessage(JSON.stringify({ onLoadError: true }));
      };

      document.head.appendChild(script);
    </script>
  </html>
  `;
};
