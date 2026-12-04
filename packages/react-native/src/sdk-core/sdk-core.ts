import { Logger } from "@/lib/common/logger";
import { EmbeddedDataStore } from "@/lib/survey/embedded-data";
import { SdkCoreShell } from "@/sdk-core/shell";
import { SdkCoreStorage } from "@/sdk-core/storage";
import { WebViewSdkCoreEngine } from "@/sdk-core/webview-engine";
import bundledCode from "../../assets/sdk-core/mobile.umd.cjs?raw";

Logger.getInstance().configure({ logLevel: __DEV__ ? "debug" : "error" });

export const sdkCoreStorage = new SdkCoreStorage();

/** SDK Core keeps Embedded Data in memory only, so a copy started on a remount gets it back first. */
export const replayEmbeddedData = (): [string, unknown][] => {
  const bag = EmbeddedDataStore.getInstance().getSnapshot();
  return Object.keys(bag).length > 0
    ? [["setEmbeddedData", { data: bag }]]
    : [];
};

/**
 * The one shell every public method and `<Formbricks />` go through. It always runs the bundled
 * copy, `assets/sdk-core/mobile.umd.cjs`, whose `{version, sha256}` CI checks
 * (`scripts/sdk-core/update-bundled-sdk-core.sh`).
 */
export const sdkCore = new SdkCoreShell({
  source: { code: bundledCode },
  makeEngine: () => new WebViewSdkCoreEngine(),
  fetch: (url, init) => fetch(url, init),
  storage: sdkCoreStorage,
  sdkVersion: __FORMBRICKS_SDK_VERSION__,
  replay: replayEmbeddedData,
});
