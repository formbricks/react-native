import { z } from "zod";
import { Logger } from "@/lib/common/logger";
import {
  normalizedAppUrl,
  type SdkCoreCopyStore,
  type TStoredCopy,
} from "@/sdk-core/copy-store";
import { originOf } from "@/sdk-core/http";
import { sha256Hex } from "@/sdk-core/sha256";
import {
  PROTOCOL,
  type TSdkCoreLoading,
  type TSdkCoreSource,
} from "@/sdk-core/shell";

interface TLoaderOptions {
  store: SdkCoreCopyStore;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  bundled: TSdkCoreSource;
  sdkVersion: string;
  /** For the manifest and the download together, on a first start. */
  firstStartDeadlineMs?: number;
  /** For each GET. */
  requestTimeoutMs?: number;
}

const MAX_MANIFEST_CHARS = 64 * 1024;
// Below Android AsyncStorage's 2 MB value limit, with room to spare: the file is about 50 kB.
const MAX_FILE_CHARS = 1024 * 1024;

const manifestCopy = z.object({
  protocol: z.number(),
  version: z.string(),
  sha256: z.string().regex(/^[0-9a-fA-F]{64}$/),
  url: z.string(),
});
type TManifestCopy = z.infer<typeof manifestCopy>;

// Plain http only on the device itself, for local development.
const LOOPBACK_HTTP =
  /^http:\/\/(?:localhost|127\.0\.0\.1|[^:]+\.localhost):\d+$/;

/**
 * Only an https app URL may download SDK Core or run a stored download: over http, anyone on the
 * network could plant a copy that is saved and runs again on every later start.
 */
export const mayDownloadFrom = (origin: string): boolean =>
  origin.startsWith("https://") || LOOPBACK_HTTP.test(origin);

/**
 * The Loader (spec section 5): part of the shell, never of SDK Core, because SDK Core can't vouch
 * for itself and a bug in its own update code would block its own fix.
 *
 * - First start (nothing stored): read `<appUrl>/js/sdk/mobile.json`, download the copy for this
 *   shell's protocol, check its SHA-256, store it and run it, all within 10 s. Any failure runs the
 *   bundled copy.
 * - Later starts run the stored copy only if it came from the same app URL, has this shell's
 *   protocol, passes the hash check again and isn't marked bad. Otherwise the bundled copy runs.
 * - After `ready`, unless this start read it already, the manifest is read in the background. A
 *   different hash is downloaded, checked and replaces the stored copy for the next start; there is
 *   no "is it newer?" check, so a rollback is the manifest naming an older copy. A 404 deletes the
 *   stored copy; a network error or any other status deletes nothing.
 * - A copy that fails while starting is deleted and its hash marked bad. The crash guard writes
 *   `starting <hash>` before a downloaded copy runs and clears it on `ready`, or when the shell stops
 *   the copy for a reason of its own (an unmount, an engine that never came up); a note found on the
 *   next start marks that copy bad. The bad hash is never downloaded again; it is forgotten when the
 *   manifest names another hash or the SDK release changes.
 * - A hash mismatch never crashes: the file doesn't run, and an `error` names both hashes and what
 *   runs instead.
 *
 * Trust boundary: the file and its hash both come from the app URL's server over TLS, so the check
 * catches cut-off downloads, stale or mixed CDN copies and corrupted files, not a compromised server.
 * Only the app URL's origin is ever fetched, redirects included.
 */
export class SdkCoreLoader implements TSdkCoreLoading {
  private appUrl: string | undefined;
  // So `ready` doesn't read the manifest a second time.
  private readManifestThisStart = false;
  private readonly logger = Logger.getInstance();

  constructor(private readonly options: TLoaderOptions) {}

  async pickCopy(appUrl: string | undefined): Promise<TSdkCoreSource> {
    const url = appUrl === undefined ? undefined : normalizedAppUrl(appUrl);
    // Left unset when nothing may be downloaded, so no update runs after `ready` either.
    this.appUrl = undefined;
    this.readManifestThisStart = false;
    const origin = url === undefined ? null : originOf(url);
    if (url === undefined || origin === null) return this.bundledCopy();
    if (!mayDownloadFrom(origin)) {
      this.logger.debug(
        `SDK Core is downloaded only over https, and ${origin} is not: the bundled copy runs`,
      );
      return this.bundledCopy();
    }
    this.appUrl = url;
    const { store } = this.options;
    const isLaterStart = (await store.copy(url)) !== null;
    await this.forgetBadCopyFromAnotherRelease(url);
    await this.applyCrashGuard(url);
    if (isLaterStart) {
      return (await this.storedSource(url)) ?? this.bundledCopy();
    }
    return this.firstStart(url);
  }

  bundledCopy(): TSdkCoreSource {
    return this.options.bundled;
  }

  async willStart(source: TSdkCoreSource): Promise<void> {
    if (source.kind === "downloaded" && this.appUrl !== undefined) {
      await this.options.store.setStartingNote(this.appUrl, source.sha256);
    }
  }

  didStart(source: TSdkCoreSource): void {
    const appUrl = this.appUrl;
    if (appUrl === undefined) return;
    if (source.kind === "downloaded")
      void this.options.store.clearStartingNote(appUrl);
    if (this.readManifestThisStart) return;
    this.readManifestThisStart = true;
    void this.update(appUrl, false);
  }

  didFail(source: TSdkCoreSource): void {
    if (source.kind === "downloaded" && this.appUrl !== undefined) {
      void this.markBad(this.appUrl, source.sha256);
    }
  }

  // A component can unmount before `ready`; only a note an app death leaves may count against a copy.
  didStop(source: TSdkCoreSource): void {
    if (source.kind === "downloaded" && this.appUrl !== undefined) {
      void this.options.store.clearStartingNote(this.appUrl);
    }
  }

  private firstStart(appUrl: string): Promise<TSdkCoreSource> {
    const deadlineMs = this.options.firstStartDeadlineMs ?? 10_000;
    this.readManifestThisStart = true;
    return new Promise((resolve) => {
      const deadline = setTimeout(() => {
        this.logger.warn(
          `SDK Core could not be downloaded within ${deadlineMs.toString()} ms; the bundled copy runs instead`,
        );
        resolve(this.bundledCopy());
      }, deadlineMs);
      // A download that lands after the deadline is still stored, for the next start.
      void this.update(appUrl, true).then((downloaded) => {
        clearTimeout(deadline);
        resolve(downloaded ?? this.bundledCopy());
      });
    });
  }

  /** The stored copy, if it may run. One that may not is deleted, so the next update replaces it. */
  private async storedSource(appUrl: string): Promise<TSdkCoreSource | null> {
    const { store } = this.options;
    const stored = await store.copy(appUrl);
    if (!stored) return null;
    const problem = await this.problemWith(stored, appUrl);
    const actual = problem === null ? sha256Hex(stored.code) : null;
    if (problem !== null) {
      this.logger.warn(
        `The stored SDK Core ${stored.version} doesn't run: ${problem}. The bundled copy runs instead.`,
      );
    } else if (actual !== stored.sha256) {
      this.logger.error(
        `The stored SDK Core ${stored.version} failed the hash check: expected ${stored.sha256}, found ${actual ?? ""}. It doesn't run; the bundled copy runs instead.`,
      );
    } else {
      return {
        code: stored.code,
        version: stored.version,
        sha256: stored.sha256,
        kind: "downloaded",
      };
    }
    await store.deleteCopy(appUrl);
    return null;
  }

  private async problemWith(
    stored: TStoredCopy,
    appUrl: string,
  ): Promise<string | null> {
    if (stored.appUrl !== appUrl) return "it came from another app URL";
    if (stored.protocol !== PROTOCOL) {
      return `it speaks protocol ${stored.protocol.toString()}, this shell speaks ${PROTOCOL.toString()}`;
    }
    const bad = await this.options.store.badCopy(appUrl);
    return bad?.sha256 === stored.sha256 ? "it is marked bad" : null;
  }

  private async applyCrashGuard(appUrl: string): Promise<void> {
    const hash = await this.options.store.startingNote(appUrl);
    if (hash === null) return;
    this.logger.warn(
      `SDK Core ${hash.slice(0, 12)} sent no ready on the last start; it counts as bad and doesn't run again`,
    );
    await this.markBad(appUrl, hash);
  }

  private async markBad(appUrl: string, sha256: string): Promise<void> {
    const { store, sdkVersion } = this.options;
    if ((await store.copy(appUrl))?.sha256 === sha256)
      await store.deleteCopy(appUrl);
    await store.setBadCopy(appUrl, { sha256, sdkVersion });
    await store.clearStartingNote(appUrl);
  }

  private async forgetBadCopyFromAnotherRelease(appUrl: string): Promise<void> {
    const { store, sdkVersion } = this.options;
    const bad = await store.badCopy(appUrl);
    if (bad && bad.sdkVersion !== sdkVersion) await store.clearBadCopy(appUrl);
  }

  /**
   * Reads the manifest and stores the copy it names for this shell's protocol, if it is new. The
   * stored copy, or null when nothing new was stored.
   */
  private async update(
    appUrl: string,
    isFirstStart: boolean,
  ): Promise<TSdkCoreSource | null> {
    const { store } = this.options;
    const manifestUrl = `${appUrl}/js/sdk/mobile.json`;
    const manifest = await this.get(manifestUrl, appUrl, MAX_MANIFEST_CHARS);
    // No manifest: a server from before 6.3, or one that withdrew downloads.
    if (manifest?.status === 404 && (await store.copy(appUrl)) !== null) {
      this.logger.info(
        "The server has no SDK Core manifest; removed the stored copy",
      );
      await store.deleteCopy(appUrl);
    }
    if (manifest?.body === undefined) return null;
    const copy = this.readManifest(manifest.body);
    const fileUrl = copy
      ? await this.downloadUrl(copy, appUrl, manifestUrl)
      : null;
    if (!copy || fileUrl === null) return null;

    const file = await this.get(fileUrl, appUrl, MAX_FILE_CHARS);
    const code =
      file?.body === undefined
        ? null
        : await this.checked(file.body, copy, appUrl, isFirstStart);
    if (code === null) return null;
    const info = {
      appUrl,
      protocol: copy.protocol,
      version: copy.version,
      sha256: copy.sha256,
    };
    if (!(await store.saveCopy(info, code))) {
      this.logger.warn(`SDK Core ${copy.version} could not be stored`);
      return null;
    }
    this.logger.debug(`Stored SDK Core ${copy.version}`);
    return {
      code,
      version: copy.version,
      sha256: copy.sha256,
      kind: "downloaded",
    };
  }

  /**
   * A GET on the app URL's origin: the status, with the body of a 2xx answer no longer than
   * `maxChars`; null on a network error or a redirect to another origin. Bodies are never logged.
   */
  private async get(
    url: string,
    appUrl: string,
    maxChars: number,
  ): Promise<{ status: number; body?: string } | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, this.options.requestTimeoutMs ?? 10_000);
    try {
      const response = await this.options.fetch(url, {
        method: "GET",
        signal: controller.signal,
      });
      if (response.url && originOf(response.url) !== originOf(appUrl)) {
        this.logger.warn(`GET ${url} was redirected to another origin`);
        return null;
      }
      this.logger.debug(`GET ${url} → ${response.status.toString()}`);
      if (response.status < 200 || response.status > 299)
        return { status: response.status };
      const body = await response.text();
      if (body.length <= maxChars) return { status: response.status, body };
      this.logger.warn(
        `${url} is larger than ${maxChars.toString()} characters; it isn't used`,
      );
      return { status: response.status };
    } catch {
      this.logger.debug(`GET ${url} → network error`);
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /** The copy for this shell's protocol, hash in lower case. */
  private readManifest(body: string): TManifestCopy | null {
    let copies: unknown;
    try {
      copies = (JSON.parse(body) as { copies?: unknown } | null)?.copies;
    } catch {
      copies = undefined;
    }
    if (!Array.isArray(copies)) {
      this.logger.warn("The SDK Core manifest could not be read");
      return null;
    }
    for (const entry of copies) {
      const parsed = manifestCopy.safeParse(entry);
      if (parsed.success && parsed.data.protocol === PROTOCOL) {
        return { ...parsed.data, sha256: parsed.data.sha256.toLowerCase() };
      }
    }
    this.logger.debug(
      `The SDK Core manifest names no usable copy for protocol ${PROTOCOL.toString()}`,
    );
    return null;
  }

  /**
   * Where to download `copy` from, or null when it is marked bad, stored already or off the app
   * URL's origin. A manifest that names another hash than the bad one clears the mark.
   */
  private async downloadUrl(
    copy: TManifestCopy,
    appUrl: string,
    manifestUrl: string,
  ): Promise<string | null> {
    const { store } = this.options;
    const bad = await store.badCopy(appUrl);
    if (bad?.sha256 === copy.sha256) {
      this.logger.debug(
        `SDK Core ${copy.version} is marked bad; not downloading it again`,
      );
      return null;
    }
    if (bad) await store.clearBadCopy(appUrl);
    if ((await store.copy(appUrl))?.sha256 === copy.sha256) return null;
    const fileUrl = resolveUrl(copy.url, manifestUrl);
    if (originOf(fileUrl) === null || originOf(fileUrl) !== originOf(appUrl)) {
      this.logger.warn(
        `Refused SDK Core ${copy.version} at ${copy.url}: only the app URL's origin is used`,
      );
      return null;
    }
    return fileUrl;
  }

  private async checked(
    code: string,
    copy: TManifestCopy,
    appUrl: string,
    isFirstStart: boolean,
  ): Promise<string | null> {
    const actual = sha256Hex(code);
    if (actual === copy.sha256) return code;
    const stored = isFirstStart ? null : await this.options.store.copy(appUrl);
    let fallback = "the bundled copy runs instead";
    if (!isFirstStart) {
      fallback = stored
        ? `the stored SDK Core ${stored.version} stays in use`
        : "the bundled copy stays in use";
    }
    this.logger.error(
      `SDK Core ${copy.version} failed the hash check: the manifest says ${copy.sha256}, the download is ${actual}. It doesn't run; ${fallback}.`,
    );
    return null;
  }
}

/**
 * `reference` resolved against `base`, as a browser would for the URLs a manifest names. React
 * Native's own `URL` (outside Expo) doesn't resolve relative URLs, so this is done by hand; dot
 * segments are left as they are, as they can't change the origin.
 */
export const resolveUrl = (reference: string, base: string): string => {
  if (/^[a-z][a-z\d+.-]*:/i.test(reference)) return reference;
  const scheme = /^[a-z][a-z\d+.-]*:/i.exec(base)?.[0] ?? "";
  if (reference.startsWith("//")) return `${scheme}${reference}`;
  const origin = /^[a-z][a-z\d+.-]*:\/\/[^/?#]*/i.exec(base)?.[0] ?? "";
  if (reference.startsWith("/")) return `${origin}${reference}`;
  const rest = base.slice(origin.length);
  const queryOrFragment = rest.search(/[?#]/);
  const path = queryOrFragment === -1 ? rest : rest.slice(0, queryOrFragment);
  if (reference.startsWith("?")) return `${origin}${path}${reference}`;
  return `${origin}${path.slice(0, path.lastIndexOf("/") + 1)}${reference}`;
};
