import { Logger } from "@/lib/common/logger";
import { SdkCoreCopyStore } from "@/sdk-core/copy-store";
import { SdkCoreLoader } from "@/sdk-core/loader";
import { readPreferredLanguages } from "@/sdk-core/preferred-languages";
import { SdkCoreShell } from "@/sdk-core/shell";
import { SdkCoreStorage } from "@/sdk-core/storage";
import { WebViewSdkCoreEngine } from "@/sdk-core/webview-engine";
import bundledCode from "../../assets/sdk-core/mobile.umd.cjs?raw";
import bundledBuild from "../../assets/sdk-core/mobile-build.json?raw";

Logger.getInstance().configure({ logLevel: __DEV__ ? "debug" : "error" });

export const sdkCoreStorage = new SdkCoreStorage();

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
 *
 * Support window: the bundled copy exists for servers before 6.3, which serve no SDK Core to download.
 * It also covers a first start without network and a downloaded copy that fails. Refresh it at SDK
 * releases, not after every SDK Core change. Planned removal: Formbricks 7.0, when servers before 6.3
 * are no longer supported.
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
  preferredLanguages: () => readPreferredLanguages(),
});
