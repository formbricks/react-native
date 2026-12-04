import type { JSX } from "react";
import { StyleSheet, View } from "react-native";
import { WebView } from "react-native-webview";
import {
  SDK_CORE_PAGE,
  type WebViewSdkCoreEngine,
} from "@/sdk-core/webview-engine";

/**
 * The 0×0 WebView SDK Core runs in. It must stay mounted: off screen, WebViews slow their timers,
 * and SDK Core relies on them (ENG-7686). Everything it does is the engine's; this only wires it.
 */
export function SdkCoreWebView({
  engine,
}: Readonly<{ engine: WebViewSdkCoreEngine }>): JSX.Element {
  return (
    <View pointerEvents="none" style={styles.hidden}>
      <WebView
        ref={(webView) => {
          engine.attach(webView);
        }}
        style={styles.hidden}
        source={{ html: SDK_CORE_PAGE }}
        // Every URL passes here so none is handed to `Linking`; the engine then allows only the
        // blank page itself.
        originWhitelist={["*"]}
        onShouldStartLoadWithRequest={(request) =>
          engine.allowsNavigation(request.url)
        }
        onLoadEnd={() => {
          engine.onPageLoaded();
        }}
        onMessage={(event) => {
          engine.handleFrame(event.nativeEvent.data);
        }}
        onError={(event) => {
          engine.fail(
            `the page failed to load: ${event.nativeEvent.description}`,
          );
        }}
        onContentProcessDidTerminate={() => {
          engine.fail("the WebView's content process ended");
        }}
        onRenderProcessGone={() => {
          engine.fail("the WebView's render process ended");
        }}
        javaScriptEnabled
        domStorageEnabled={false}
        setSupportMultipleWindows={false}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  hidden: { position: "absolute", top: 0, left: 0, width: 0, height: 0 },
});
