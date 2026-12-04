import { Logger } from "@/lib/common/logger";
import { EmbeddedDataStore } from "@/lib/survey/embedded-data";
import { SdkCoreCopyStore } from "@/sdk-core/copy-store";
import { SdkCoreLoader } from "@/sdk-core/loader";
import { SdkCoreShell } from "@/sdk-core/shell";
import { SdkCoreStorage } from "@/sdk-core/storage";
import { WebViewSdkCoreEngine } from "@/sdk-core/webview-engine";
import bundledCode from "../../assets/sdk-core/mobile.umd.cjs?raw";
import bundledBuild from "../../assets/sdk-core/mobile-build.json?raw";

Logger.getInstance().configure({ logLevel: __DEV__ ? "debug" : "error" });

export const sdkCoreStorage = new SdkCoreStorage();

/** SDK Core keeps Embedded Data in memory only, so a copy started on a remount gets it back first. */
export const replayEmbeddedData = (): [string, unknown][] => {
  const bag = EmbeddedDataStore.getInstance().getSnapshot();
  return Object.keys(bag).length > 0
    ? [["setEmbeddedData", { data: bag }]]
    : [];
};

const fetchFromApp = (url: string, init: RequestInit): Promise<Response> =>
  fetch(url, init);

const { version, sha256 } = JSON.parse(bundledBuild) as {
  version: string;
  sha256: string;
};

/**
 * The one shell every public method and `<Formbricks />` go through. Its Loader runs the copy the
 * app URL's server names, or the bundled one, `assets/sdk-core/mobile.umd.cjs`, whose
 * `{version, sha256}` CI checks (`scripts/sdk-core/update-bundled-sdk-core.sh`).
 */
export const sdkCore = new SdkCoreShell({
  loader: new SdkCoreLoader({
    store: new SdkCoreCopyStore(),
    fetch: fetchFromApp,
    bundled: { code: bundledCode, version, sha256, kind: "bundled" },
    sdkVersion: __FORMBRICKS_SDK_VERSION__,
  }),
  makeEngine: () => new WebViewSdkCoreEngine(),
  fetch: fetchFromApp,
  storage: sdkCoreStorage,
  sdkVersion: __FORMBRICKS_SDK_VERSION__,
  replay: replayEmbeddedData,
});
