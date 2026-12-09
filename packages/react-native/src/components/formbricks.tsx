import type React from "react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { StyleSheet, View } from "react-native";
import { SdkCoreWebView } from "@/components/sdk-core-web-view";
import { SurveyWebView } from "@/components/survey-web-view";
import { runCommand } from "@/sdk-core/commands";
import { sdkCore } from "@/sdk-core/sdk-core";
import { WebViewSdkCoreEngine } from "@/sdk-core/webview-engine";

export type FormbricksProps = { appUrl: string } & (
  | {
      workspaceId: string;
      environmentId?: never;
    }
  | {
      /** @deprecated Use `workspaceId` instead. Still works as a backward-compatible alias. */
      environmentId: string;
      workspaceId?: never;
    }
);

export function Formbricks({
  appUrl,
  environmentId,
  workspaceId,
}: FormbricksProps): React.JSX.Element | null {
  const [host] = useState(() => ({}));

  // Each mount runs SDK Core afresh from the saved data and sets it up; the set up returns at once
  // when the saved data is still valid.
  useEffect(() => {
    sdkCore.appUrl = appUrl;
    void runCommand("setup", { appUrl, workspaceId, environmentId });
    sdkCore.mount(host);
    return () => {
      sdkCore.unmount(host);
    };
  }, [host, environmentId, workspaceId, appUrl]);

  const { engine, show } = useSyncExternalStore(
    sdkCore.subscribe,
    sdkCore.getView,
  );
  if (!sdkCore.isHost(host)) return null;

  return (
    <>
      {engine instanceof WebViewSdkCoreEngine ? (
        <SdkCoreWebView key={engine.key} engine={engine} />
      ) : null}
      {show ? (
        // Fills the parent: a no-overlay survey renders in the host's view tree (not a Modal) and
        // positions itself against this wrapper, which would otherwise be 0x0. `box-none` fixes
        // Android touch handling.
        <View pointerEvents="box-none" style={styles.layer}>
          <SurveyWebView
            key={show.id}
            props={show.props}
            onEvent={(type, extra) => {
              sdkCore.reportSurvey(show, type, extra);
            }}
          />
        </View>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  // Android draws elevated siblings (Buttons, cards, tab bars) above views without elevation,
  // whatever their order in the tree, so a no-overlay card would sit under them. The layer is
  // transparent, so the elevation casts no shadow. `zIndex` keeps it last on iOS too.
  layer: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 9999,
    elevation: 9999,
  },
});
