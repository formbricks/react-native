import { AsyncStorage } from "@/lib/common/storage";

/** What the Loader knows about the stored copy: where it came from and what the manifest said. */
export interface TStoredCopy {
  appUrl: string;
  protocol: number;
  version: string;
  sha256: string;
}

/** The one hash the Loader never downloads again, and the SDK release that marked it. */
export interface TBadCopy {
  sha256: string;
  sdkVersion: string;
}

/** The app URL without trailing slashes, so `https://x.test` and `https://x.test/` share a copy. */
export const normalizedAppUrl = (appUrl: string): string => {
  // A loop, not `/\/+$/`: that pattern backtracks badly on a string with many slashes.
  let end = appUrl.length;
  while (end > 0 && appUrl[end - 1] === "/") end--;
  return appUrl.slice(0, end);
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/**
 * The Loader's AsyncStorage keys, one set per app URL (spec section 5), all under the SDK's own
 * `formbricks-sdk-core:` prefix: the stored copy with its code (`:copy`), the bad hash (`:bad`) and
 * the crash-guard note (`:starting`). React Native has no SDK-owned folder without a native module,
 * so these sit next to the SDK's existing `formbricks-react-native` key.
 *
 * The copy and its details are one value, so replacing it is one write: an interrupted save leaves
 * the last good copy. Every read and write runs in the order it was asked for, and a value that
 * can't be read or written counts as missing.
 */
export class SdkCoreCopyStore {
  private queue: Promise<unknown> = Promise.resolve();

  /** The stored copy and its code, if there is one. */
  copy(appUrl: string): Promise<(TStoredCopy & { code: string }) | null> {
    return this.readJson(appUrl, "copy", (value) =>
      typeof value.appUrl === "string" &&
      typeof value.protocol === "number" &&
      typeof value.version === "string" &&
      typeof value.sha256 === "string" &&
      typeof value.code === "string"
        ? {
            appUrl: value.appUrl,
            protocol: value.protocol,
            version: value.version,
            sha256: value.sha256,
            code: value.code,
          }
        : null,
    );
  }

  /** Replaces the stored copy; false when it can't. */
  saveCopy(info: TStoredCopy, code: string): Promise<boolean> {
    return this.write(info.appUrl, "copy", JSON.stringify({ ...info, code }));
  }

  deleteCopy(appUrl: string): Promise<void> {
    return this.remove(appUrl, "copy");
  }

  badCopy(appUrl: string): Promise<TBadCopy | null> {
    return this.readJson(appUrl, "bad", (value) =>
      typeof value.sha256 === "string" && typeof value.sdkVersion === "string"
        ? { sha256: value.sha256, sdkVersion: value.sdkVersion }
        : null,
    );
  }

  /** Not remembered when it can't be written: at worst the copy is downloaded and fails once more. */
  async setBadCopy(appUrl: string, bad: TBadCopy): Promise<void> {
    await this.write(appUrl, "bad", JSON.stringify(bad));
  }

  clearBadCopy(appUrl: string): Promise<void> {
    return this.remove(appUrl, "bad");
  }

  /** The hash of the stored copy that was starting and has not sent `ready` since. */
  startingNote(appUrl: string): Promise<string | null> {
    return this.run(
      async () => (await AsyncStorage.getItem(key(appUrl, "starting"))) ?? null,
      null,
    );
  }

  /** Without it a crash goes unnoticed once; the ready timeout still applies. */
  async setStartingNote(appUrl: string, sha256: string): Promise<void> {
    await this.write(appUrl, "starting", sha256);
  }

  clearStartingNote(appUrl: string): Promise<void> {
    return this.remove(appUrl, "starting");
  }

  private readJson<T>(
    appUrl: string,
    name: string,
    parse: (value: Record<string, unknown>) => T | null,
  ): Promise<T | null> {
    return this.run(async () => {
      const value: unknown = JSON.parse(
        (await AsyncStorage.getItem(key(appUrl, name))) ?? "null",
      );
      return isRecord(value) ? parse(value) : null;
    }, null);
  }

  private write(appUrl: string, name: string, value: string): Promise<boolean> {
    return this.run(async () => {
      await AsyncStorage.setItem(key(appUrl, name), value);
      return true;
    }, false);
  }

  private async remove(appUrl: string, name: string): Promise<void> {
    await this.run(async () => {
      await AsyncStorage.removeItem(key(appUrl, name));
    }, undefined);
  }

  private run<T>(task: () => Promise<T>, fallback: T): Promise<T> {
    const result = this.queue.then(task).catch(() => fallback);
    this.queue = result;
    return result;
  }
}

const key = (url: string, name: string): string =>
  `formbricks-sdk-core:${normalizedAppUrl(url)}:${name}`;
