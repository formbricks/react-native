// The Loader against a fake server (spec section 5, Testing Decision 9): a real Node HTTP server on
// the loopback, the real store over an in-memory AsyncStorage and the real shell, so each case
// checks what actually starts and what the `info` line says. The copies are `fakeCopy` scripts,
// played by `ScriptedEngine`.

import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Logger } from "@/lib/common/logger";
import { SdkCoreCopyStore } from "@/sdk-core/copy-store";
import { mayDownloadFrom, SdkCoreLoader } from "@/sdk-core/loader";
import {
  SdkCoreShell,
  type TEngineListener,
  type TSdkCoreEngine,
  type TSdkCoreSource,
} from "@/sdk-core/shell";
import { fakeStorage } from "@/sdk-core/tests/fakes";

const SDK_VERSION = "3.4.0";
const BUNDLED_VERSION = "0.0.1-bundled";

type TOnStart = "ready" | "throws" | "silent" | "fails";

interface TFakeCopy {
  version: string;
  protocol: number;
  code: string;
  sha256: string;
  /** The manifest's `url`, relative to the manifest. */
  fileName: string;
}

/** A copy of SDK Core for `ScriptedEngine`: its code says what it does. */
const fakeCopy = (
  version: string,
  options: {
    protocol?: number;
    readyProtocol?: number;
    onStart?: TOnStart;
  } = {},
): TFakeCopy => {
  const code = `//${JSON.stringify({
    version,
    readyProtocol: options.readyProtocol ?? 1,
    onStart: options.onStart ?? "ready",
  })}`;
  const sha256 = nodeSha256(code);
  return {
    version,
    protocol: options.protocol ?? 1,
    code,
    sha256,
    fileName: `mobile.umd.cjs?v=${sha256.slice(0, 12)}`,
  };
};

const nodeSha256 = (text: string): string =>
  createHash("sha256").update(text, "utf8").digest("hex");

/**
 * Plays a `fakeCopy`: `ready` with its protocol, a throw during `start`, no `ready` at all, or a
 * failure once its code runs. Every command is `ok`. `engineFailure` fails before the code runs.
 */
class ScriptedEngine implements TSdkCoreEngine {
  private listener: TEngineListener | null = null;
  private script: {
    version: string;
    readyProtocol: number;
    onStart: TOnStart;
  } = { version: "", readyProtocol: 1, onStart: "ready" };

  constructor(
    private readonly onStart: (code: string) => void,
    private readonly engineFailure?: string,
  ) {}

  start(code: string, listener: TEngineListener): void {
    this.onStart(code);
    this.listener = listener;
    this.script = JSON.parse(code.slice(2)) as typeof this.script;
    setTimeout(() => {
      if (!this.listener) return;
      if (this.engineFailure) {
        listener.onFailure(this.engineFailure);
        return;
      }
      listener.onCodeWillRun();
      if (this.script.onStart === "fails") {
        listener.onFailure("createSdkCore threw");
        return;
      }
      listener.onStarted();
    }, 0);
  }

  send(json: string): void {
    const message = JSON.parse(json) as { type: string; id?: string };
    setTimeout(() => {
      const listener = this.listener;
      if (!listener) return;
      if (message.type === "start") {
        if (this.script.onStart === "throws") listener.onThrow("boom");
        if (this.script.onStart !== "ready") return;
        listener.onMessage(
          JSON.stringify({
            type: "ready",
            protocol: this.script.readyProtocol,
            coreVersion: this.script.version,
          }),
        );
      } else if (message.type === "command") {
        listener.onMessage(
          JSON.stringify({ type: "command.result", id: message.id, ok: true }),
        );
      }
    }, 0);
  }

  close(): void {
    this.listener = null;
  }
}

interface TAnswer {
  status: number;
  body?: string;
  delayMs?: number;
  location?: string;
}

/** The app's server: what it answers, and the paths it was asked for. */
const startServer = async () => {
  const requests: string[] = [];
  let answer: (path: string) => TAnswer | "offline" = () => ({ status: 404 });
  const server: Server = createServer((request: IncomingMessage, response) => {
    const path = request.url ?? "";
    requests.push(path);
    const reply = answer(path);
    if (reply === "offline") {
      request.socket.destroy();
      return;
    }
    setTimeout(() => {
      response.writeHead(
        reply.status,
        reply.location ? { Location: reply.location } : {},
      );
      response.end(reply.body ?? "");
    }, reply.delayMs ?? 0);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port.toString()}`,
    port,
    requests,
    answerWith: (next: (path: string) => TAnswer | "offline") => {
      answer = next;
    },
    /** A manifest naming `copy`, and the file it names. */
    serve: (
      copy: TFakeCopy,
      options: { fileBody?: string; fileDelayMs?: number; url?: string } = {},
    ) => {
      answer = (path) => {
        if (path.endsWith("/js/sdk/mobile.json")) {
          const entry = {
            protocol: copy.protocol,
            version: copy.version,
            sha256: copy.sha256,
            url: options.url ?? copy.fileName,
          };
          return { status: 200, body: JSON.stringify({ copies: [entry] }) };
        }
        if (path.endsWith(`/js/sdk/${copy.fileName}`)) {
          return {
            status: 200,
            body: options.fileBody ?? copy.code,
            delayMs: options.fileDelayMs,
          };
        }
        return { status: 404 };
      };
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  };
};

describe("SdkCoreLoader", () => {
  let server: Awaited<ReturnType<typeof startServer>>;
  let appUrl: string;
  let memory: Map<string, string>;
  let failWrites: (key: string) => boolean;
  let bundled: TSdkCoreSource;
  let engineFailure: string | undefined;
  /** The crash-guard note as it was when each engine got its code. */
  let notesAtStart: (string | undefined)[];
  let lines: { level: string; text: string }[];
  let running: { shell: SdkCoreShell; host: object }[];
  /** Every URL the Loader fetched. */
  let fetched: string[];

  const store = () => new SdkCoreCopyStore();
  const noteKey = () => `formbricks-sdk-core:${appUrl}:starting`;

  beforeEach(async () => {
    server = await startServer();
    appUrl = server.url;
    memory = new Map();
    failWrites = () => false;
    engineFailure = undefined;
    notesAtStart = [];
    running = [];
    fetched = [];
    const asBundled = fakeCopy(BUNDLED_VERSION);
    bundled = { ...asBundled, kind: "bundled" };
    vi.mocked(AsyncStorage.getItem).mockImplementation((key) =>
      Promise.resolve(memory.get(key) ?? null),
    );
    vi.mocked(AsyncStorage.setItem).mockImplementation((key, value) => {
      if (failWrites(key)) return Promise.reject(new Error("disk full"));
      memory.set(key, value);
      return Promise.resolve();
    });
    vi.mocked(AsyncStorage.removeItem).mockImplementation((key) => {
      memory.delete(key);
      return Promise.resolve();
    });

    Logger.getInstance().resetInstance();
    const logger = Logger.getInstance();
    lines = [];
    for (const level of ["debug", "info", "warn", "error"] as const) {
      vi.spyOn(logger, level).mockImplementation((text: string) => {
        lines.push({ level, text });
      });
    }
  });

  const quit = (): void => {
    for (const { shell, host } of running) shell.unmount(host);
    running = [];
  };

  afterEach(async () => {
    quit();
    vi.restoreAllMocks();
    await server.close();
  });

  const logged = (level: string): string[] =>
    lines.filter((line) => line.level === level).map((line) => line.text);
  const infoLines = (): string[] =>
    logged("info").filter((line) => line.startsWith("SDK Core "));
  const info = (version: string, kind: string): string =>
    `SDK Core ${version} (${kind}), protocol 1`;
  const bundledInfo = info(BUNDLED_VERSION, "bundled");

  const waitUntil = async (
    what: string,
    done: () => boolean | Promise<boolean>,
  ) => {
    const end = Date.now() + 4_000;
    while (!(await done())) {
      if (Date.now() > end) throw new Error(`Timed out waiting until ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };

  /** Starts a shell, as an app launch mounting `<Formbricks />` does. */
  const start = (
    options: { readyTimeoutMs?: number; firstStartDeadlineMs?: number } = {},
  ): SdkCoreShell => {
    const shell = new SdkCoreShell({
      loader: new SdkCoreLoader({
        store: store(),
        fetch: (url, init) => {
          fetched.push(url);
          return fetch(url, init);
        },
        bundled,
        sdkVersion: SDK_VERSION,
        firstStartDeadlineMs: options.firstStartDeadlineMs,
      }),
      makeEngine: () =>
        new ScriptedEngine(() => {
          notesAtStart.push(memory.get(noteKey()));
        }, engineFailure),
      fetch: vi.fn(),
      storage: fakeStorage(),
      sdkVersion: SDK_VERSION,
      timeoutMs: options.readyTimeoutMs,
    });
    shell.appUrl = appUrl;
    const host = {};
    running.push({ shell, host });
    shell.mount(host);
    return shell;
  };

  /** `start`, then waits for `ready`. */
  const launch = async (
    options: { readyTimeoutMs?: number; firstStartDeadlineMs?: number } = {},
  ): Promise<SdkCoreShell> => {
    const shell = start(options);
    await waitUntil("ready", () => shell.isReady());
    return shell;
  };

  /** Downloads `copy` on a first start and quits, leaving it stored. */
  const storeCopy = async (copy: TFakeCopy): Promise<void> => {
    server.serve(copy);
    await launch();
    await waitUntil(
      "the copy is stored",
      async () => (await store().copy(appUrl))?.sha256 === copy.sha256,
    );
    quit();
    server.requests.length = 0;
    lines.length = 0;
  };

  const track = async (shell: SdkCoreShell): Promise<string | null> =>
    (await shell.call("track", { code: "a" })).code;

  const storedHash = async (url = appUrl): Promise<string | undefined> =>
    (await store().copy(url))?.sha256;

  describe("first start", () => {
    test("runs the downloaded copy and stores it", async () => {
      const copy = fakeCopy("1.3.0");
      server.serve(copy);
      const shell = start();
      // A call made while the copy downloads waits for it.
      expect(await track(shell)).toBeNull();

      expect(infoLines()).toEqual([info("1.3.0", "downloaded")]);
      await new Promise((resolve) => setTimeout(resolve, 100));
      // One manifest read per start.
      expect(server.requests).toEqual([
        "/js/sdk/mobile.json",
        `/js/sdk/${copy.fileName}`,
      ]);
      expect(await store().copy(appUrl)).toMatchObject({
        appUrl,
        protocol: 1,
        version: "1.3.0",
        sha256: copy.sha256,
        code: copy.code,
      });
      expect(await store().startingNote(appUrl)).toBeNull();
    });

    test("keeps a path in the app URL for the manifest and the file", async () => {
      appUrl = `${server.url}/formbricks/`;
      const copy = fakeCopy("1.3.0");
      server.serve(copy);
      await launch();

      expect(server.requests).toEqual([
        "/formbricks/js/sdk/mobile.json",
        `/formbricks/js/sdk/${copy.fileName}`,
      ]);
      expect(infoLines()).toEqual([info("1.3.0", "downloaded")]);
    });

    test("offline: runs the bundled copy and stores nothing", async () => {
      server.answerWith(() => "offline");
      await launch();

      expect(infoLines()).toEqual([bundledInfo]);
      expect(await storedHash()).toBeUndefined();
    });

    test("a server without a manifest (before 6.3) runs the bundled copy", async () => {
      server.answerWith(() => ({ status: 404 }));
      await launch();

      expect(infoLines()).toEqual([bundledInfo]);
      expect(server.requests).toEqual(["/js/sdk/mobile.json"]);
    });

    test("a 5xx runs the bundled copy", async () => {
      server.answerWith(() => ({ status: 503 }));
      await launch();

      expect(infoLines()).toEqual([bundledInfo]);
      expect(logged("debug")).toContain(
        `GET ${appUrl}/js/sdk/mobile.json → 503`,
      );
    });

    test("a manifest it cannot use runs the bundled copy", async () => {
      const copy = fakeCopy("1.3.0");
      const entry = {
        protocol: 1,
        version: "1.3.0",
        sha256: copy.sha256,
        url: copy.fileName,
      };
      const manifests: Record<string, string> = {
        "not JSON": "oops",
        "no copies": "{}",
        "only another protocol": JSON.stringify({
          copies: [{ ...entry, protocol: 2 }],
        }),
        "a protocol as a string": JSON.stringify({
          copies: [{ ...entry, protocol: "1" }],
        }),
        "no valid hash": JSON.stringify({
          copies: [{ ...entry, sha256: "abc" }],
        }),
      };
      for (const [name, manifest] of Object.entries(manifests)) {
        server.answerWith(() => ({ status: 200, body: manifest }));
        lines.length = 0;
        await launch();
        expect(infoLines(), name).toEqual([bundledInfo]);
        quit();
      }
      expect(server.requests.filter((r) => r.includes("umd.cjs"))).toEqual([]);
      expect(await storedHash()).toBeUndefined();
    });

    test("past the 10 s budget: the bundled copy runs, and the late download is kept for the next start", async () => {
      const copy = fakeCopy("1.3.0");
      server.serve(copy, { fileDelayMs: 600 });
      await launch({ firstStartDeadlineMs: 150 });

      expect(infoLines()).toEqual([bundledInfo]);
      expect(logged("warn")).toContain(
        "SDK Core could not be downloaded within 150 ms; the bundled copy runs instead",
      );

      await waitUntil(
        "the late download is stored",
        async () => (await storedHash()) === copy.sha256,
      );
      quit();
      server.answerWith(() => "offline");
      await launch();
      expect(infoLines().at(-1)).toBe(info("1.3.0", "downloaded"));
    });

    test("a download that fails the hash check never runs", async () => {
      const copy = fakeCopy("1.3.0");
      const cutOff = copy.code.slice(0, 20);
      server.serve(copy, { fileBody: cutOff });
      await launch();

      expect(infoLines()).toEqual([bundledInfo]);
      expect(logged("error")).toEqual([
        `SDK Core 1.3.0 failed the hash check: the manifest says ${copy.sha256}, the download is ${nodeSha256(cutOff)}. It doesn't run; the bundled copy runs instead.`,
      ]);
      expect(await storedHash()).toBeUndefined();
    });

    test("a file on another origin is never fetched", async () => {
      const port = server.port.toString();
      const urls = [
        "https://elsewhere.test/mobile.umd.cjs",
        "//elsewhere.test/mobile.umd.cjs",
        `http://localhost:${port}/mobile.umd.cjs`,
        `https://127.0.0.1:${port}/mobile.umd.cjs`,
      ];
      for (const url of urls) {
        server.requests.length = 0;
        server.serve(fakeCopy("1.3.0"), { url });
        await launch();
        expect(infoLines().at(-1), url).toBe(bundledInfo);
        expect(server.requests, url).toEqual(["/js/sdk/mobile.json"]);
        quit();
      }
      expect(
        logged("warn").filter((l) => l.includes("only the app URL's origin")),
      ).toHaveLength(urls.length);
    });

    test("a download redirected to another origin is refused", async () => {
      const copy = fakeCopy("1.3.0");
      server.serve(copy);
      const serveCopy = server.answerWith;
      serveCopy((path) =>
        path.endsWith("/js/sdk/mobile.json")
          ? {
              status: 200,
              body: JSON.stringify({
                copies: [
                  {
                    protocol: 1,
                    version: "1.3.0",
                    sha256: copy.sha256,
                    url: copy.fileName,
                  },
                ],
              }),
            }
          : path.startsWith("/moved")
            ? { status: 200, body: copy.code }
            : {
                status: 302,
                location: `http://localhost:${server.port.toString()}/moved`,
              },
      );
      await launch();

      expect(infoLines()).toEqual([bundledInfo]);
      expect(logged("warn")).toContain(
        `GET ${appUrl}/js/sdk/${copy.fileName} was redirected to another origin`,
      );
      expect(await storedHash()).toBeUndefined();
    });

    test("a copy that cannot be stored runs the bundled copy", async () => {
      failWrites = (key) => key.endsWith(":copy");
      server.serve(fakeCopy("1.3.0"));
      await launch();

      expect(infoLines()).toEqual([bundledInfo]);
      expect(logged("warn")).toContain("SDK Core 1.3.0 could not be stored");
    });
  });

  describe("over http", () => {
    test("an app URL that is not https never downloads and runs the bundled copy", async () => {
      appUrl = "http://app.formbricks.test";
      await launch();
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(fetched).toEqual([]);
      expect(infoLines()).toEqual([bundledInfo]);
      expect(logged("debug")).toContainEqual(
        expect.stringContaining("only over https"),
      );
      expect(await storedHash()).toBeUndefined();
    });

    test("a stored copy is not used for an app URL that is not https", async () => {
      appUrl = "http://app.formbricks.test";
      const copy = fakeCopy("1.3.0");
      await store().saveCopy(
        { appUrl, protocol: 1, version: "1.3.0", sha256: copy.sha256 },
        copy.code,
      );
      await launch();

      expect(infoLines()).toEqual([bundledInfo]);
      expect(fetched).toEqual([]);
    });

    test("only https, or http on the device itself, may download", () => {
      for (const origin of [
        "https://app.formbricks.com:443",
        "http://localhost:3000",
        "http://127.0.0.1:80",
        "http://app.localhost:3000",
      ]) {
        expect(mayDownloadFrom(origin)).toBe(true);
      }
      for (const origin of [
        "http://app.formbricks.com:80",
        "http://localhost.evil.test:80",
        "http://127.0.0.2:80",
        "http://10.0.2.2:3000",
      ]) {
        expect(mayDownloadFrom(origin)).toBe(false);
      }
    });

    test("http on localhost still downloads, for local development", async () => {
      appUrl = `http://localhost:${server.port.toString()}`;
      const copy = fakeCopy("1.3.0");
      server.serve(copy);
      await launch();

      expect(infoLines()).toEqual([info("1.3.0", "downloaded")]);
      expect(fetched[0]).toBe(`${appUrl}/js/sdk/mobile.json`);
    });
  });

  describe("later starts", () => {
    test("run the stored copy without waiting for the network", async () => {
      await storeCopy(fakeCopy("1.3.0"));
      server.answerWith(() => "offline");
      await launch();

      expect(infoLines()).toEqual([info("1.3.0", "downloaded")]);
    });

    test("a stored copy that fails the hash check on the device runs the bundled copy", async () => {
      const copy = fakeCopy("1.3.0");
      await storeCopy(copy);
      const tampered = "//{}";
      const key = `formbricks-sdk-core:${appUrl}:copy`;
      const record = JSON.parse(memory.get(key) ?? "{}") as { code: string };
      memory.set(key, JSON.stringify({ ...record, code: tampered }));

      server.answerWith(() => "offline");
      await launch();

      expect(infoLines()).toEqual([bundledInfo]);
      expect(logged("error")).toEqual([
        `The stored SDK Core 1.3.0 failed the hash check: expected ${copy.sha256}, found ${nodeSha256(tampered)}. It doesn't run; the bundled copy runs instead.`,
      ]);
      // The next update replaces it.
      expect(await storedHash()).toBeUndefined();
    });

    test("a stored copy of another protocol does not run", async () => {
      const copy = fakeCopy("2.0.0", { protocol: 2, readyProtocol: 2 });
      await store().saveCopy(
        { appUrl, protocol: 2, version: "2.0.0", sha256: copy.sha256 },
        copy.code,
      );
      await launch();

      expect(infoLines()).toEqual([bundledInfo]);
      expect(logged("warn")).toContainEqual(
        expect.stringContaining("speaks protocol 2"),
      );
      expect(await storedHash()).toBeUndefined();
    });

    test("a stored copy from another app URL does not run", async () => {
      await storeCopy(fakeCopy("1.3.0"));
      // Its record names another app URL than the key it sits under.
      const key = `formbricks-sdk-core:${appUrl}:copy`;
      memory.set(
        key,
        (memory.get(key) ?? "").replace(appUrl, "https://other.test"),
      );
      server.answerWith(() => "offline");
      await launch();

      expect(infoLines()).toEqual([bundledInfo]);
      expect(logged("warn")).toContainEqual(
        expect.stringContaining("it came from another app URL"),
      );
    });

    test("a stored copy marked bad does not run", async () => {
      const copy = fakeCopy("1.3.0");
      await storeCopy(copy);
      await store().setBadCopy(appUrl, {
        sha256: copy.sha256,
        sdkVersion: SDK_VERSION,
      });
      server.answerWith(() => "offline");
      await launch();

      expect(infoLines()).toEqual([bundledInfo]);
      expect(logged("warn")).toContainEqual(
        expect.stringContaining("it is marked bad"),
      );
    });

    test("each app URL has its own stored copy", async () => {
      const copy = fakeCopy("1.3.0");
      await storeCopy(copy);
      const first = appUrl;
      appUrl = `${server.url}/other`;
      server.answerWith(() => "offline");
      await launch();

      expect(infoLines()).toEqual([bundledInfo]);
      expect(await storedHash(first)).toBe(copy.sha256);
      expect(await storedHash(`${first}/`)).toBe(copy.sha256);
    });
  });

  describe("updates after ready", () => {
    test("run from the next start, and a rollback is just another update", async () => {
      const first = fakeCopy("1.3.0");
      const second = fakeCopy("1.4.0");
      await storeCopy(first);

      server.serve(second);
      await launch();
      // The stored copy runs this start.
      expect(infoLines().at(-1)).toBe(info("1.3.0", "downloaded"));
      await waitUntil(
        "1.4.0 replaces the stored copy",
        async () => (await storedHash()) === second.sha256,
      );
      expect(server.requests).toEqual([
        "/js/sdk/mobile.json",
        `/js/sdk/${second.fileName}`,
      ]);
      quit();

      // Rollback: the manifest names the older copy again.
      server.serve(first);
      await launch();
      expect(infoLines().at(-1)).toBe(info("1.4.0", "downloaded"));
      await waitUntil(
        "1.3.0 is back",
        async () => (await storedHash()) === first.sha256,
      );
      quit();

      server.answerWith(() => "offline");
      await launch();
      expect(infoLines().at(-1)).toBe(info("1.3.0", "downloaded"));
    });

    test("the same hash is not downloaded again", async () => {
      const copy = fakeCopy("1.3.0");
      await storeCopy(copy);
      server.serve(copy);
      await launch();
      await waitUntil("the manifest is read", () =>
        server.requests.includes("/js/sdk/mobile.json"),
      );
      await new Promise((resolve) => setTimeout(resolve, 100));

      expect(server.requests).toEqual(["/js/sdk/mobile.json"]);
    });

    test("an update that fails the hash check keeps the stored copy", async () => {
      const stored = fakeCopy("1.3.0");
      const next = fakeCopy("1.4.0");
      await storeCopy(stored);

      server.serve(next, { fileBody: "mixed CDN copy" });
      await launch();
      await waitUntil("the hash check fails", () => logged("error").length > 0);

      expect(logged("error")).toEqual([
        `SDK Core 1.4.0 failed the hash check: the manifest says ${next.sha256}, the download is ${nodeSha256("mixed CDN copy")}. It doesn't run; the stored SDK Core 1.3.0 stays in use.`,
      ]);
      expect(await storedHash()).toBe(stored.sha256);
    });

    test("a manifest 404 deletes the stored copy", async () => {
      await storeCopy(fakeCopy("1.3.0"));
      server.answerWith(() => ({ status: 404 }));
      await launch();

      expect(infoLines()).toEqual([info("1.3.0", "downloaded")]);
      await waitUntil(
        "the stored copy is deleted",
        async () => (await storedHash()) === undefined,
      );
      expect(logged("info")).toContain(
        "The server has no SDK Core manifest; removed the stored copy",
      );
    });

    test("a 5xx or a network error deletes nothing", async () => {
      const copy = fakeCopy("1.3.0");
      await storeCopy(copy);

      server.answerWith(() => ({ status: 503 }));
      await launch();
      await waitUntil("the manifest answers 503", () =>
        logged("debug").some((l) => l.endsWith("/js/sdk/mobile.json → 503")),
      );
      expect(await storedHash()).toBe(copy.sha256);
      quit();

      server.answerWith(() => "offline");
      await launch();
      await waitUntil("the manifest read fails", () =>
        logged("debug").some((l) =>
          l.endsWith("/js/sdk/mobile.json → network error"),
        ),
      );
      expect(await storedHash()).toBe(copy.sha256);
    });
  });

  describe("a bad copy", () => {
    /** The bundled copy ran in the same session; the downloaded copy is deleted and marked bad. */
    const expectGaveWay = async (
      copy: TFakeCopy,
      shell: SdkCoreShell,
      reason: string,
    ): Promise<void> => {
      expect(infoLines()).toEqual([bundledInfo]);
      expect(await track(shell)).toBeNull();
      const errors = logged("error");
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain(reason);
      expect(errors[0]).toMatch(
        /It is removed; the bundled copy starts instead\.$/,
      );
      await waitUntil(
        "the copy is marked bad",
        async () => (await store().badCopy(appUrl))?.sha256 === copy.sha256,
      );
      expect(await storedHash()).toBeUndefined();
      expect(await store().startingNote(appUrl)).toBeNull();
    };

    test("that throws during start gives way to the bundled copy, and is not downloaded again", async () => {
      const broken = fakeCopy("1.3.0", { onStart: "throws" });
      server.serve(broken);
      const shell = await launch();
      await expectGaveWay(
        broken,
        shell,
        "SDK Core 1.3.0 (downloaded) threw during start: boom",
      );

      quit();
      server.requests.length = 0;
      await launch();
      await waitUntil("the manifest is read", () =>
        logged("debug").includes(
          "SDK Core 1.3.0 is marked bad; not downloading it again",
        ),
      );
      expect(server.requests).toEqual(["/js/sdk/mobile.json"]);
      expect(infoLines().at(-1)).toBe(bundledInfo);
    });

    test("that sends no ready in time gives way", async () => {
      const silent = fakeCopy("1.3.0", { onStart: "silent" });
      server.serve(silent);
      const shell = await launch({ readyTimeoutMs: 300 });
      await expectGaveWay(
        silent,
        shell,
        "SDK Core 1.3.0 (downloaded) sent no ready within 0.3 s",
      );
    });

    test("that reports another protocol gives way", async () => {
      const other = fakeCopy("1.3.0", { readyProtocol: 2 });
      server.serve(other);
      const shell = await launch();
      await expectGaveWay(
        other,
        shell,
        "Refused SDK Core 1.3.0 (downloaded): protocol 2, this shell speaks 1",
      );
    });

    test("that fails once its code runs gives way", async () => {
      const failing = fakeCopy("1.3.0", { onStart: "fails" });
      server.serve(failing);
      const shell = await launch();
      await expectGaveWay(failing, shell, "createSdkCore threw");
    });

    test("then the bundled copy failing breaks the shell", async () => {
      bundled = {
        ...fakeCopy("0.0.1", { onStart: "throws" }),
        kind: "bundled",
      };
      server.serve(fakeCopy("1.3.0", { onStart: "throws" }));
      const shell = start();

      expect(await track(shell)).toBe("not_setup");
      expect(logged("error").at(-1)).toMatch(
        /^SDK Core 0\.0\.1 \(bundled\) threw during start/,
      );
    });

    test("the crash guard: a copy that was starting when the app died is bad on the next start", async () => {
      const hanging = fakeCopy("1.3.0", { onStart: "silent" });
      server.serve(hanging);
      start();
      await waitUntil("the copy starts", () => notesAtStart.length > 0);
      // The note is on disk before the code runs.
      expect(notesAtStart).toEqual([hanging.sha256]);

      // The app dies before `ready`: nothing clears the note. The next launch is a new session on
      // the same device, so the old shell is stopped and the disk put back as it was.
      const atDeath = new Map(memory);
      quit();
      await waitUntil(
        "the old shell is gone",
        async () => (await store().startingNote(appUrl)) === null,
      );
      memory = atDeath;
      server.answerWith(() => "offline");
      await launch();

      expect(infoLines().at(-1)).toBe(bundledInfo);
      expect(logged("warn")).toContain(
        `SDK Core ${hanging.sha256.slice(0, 12)} sent no ready on the last start; it counts as bad and doesn't run again`,
      );
      expect((await store().badCopy(appUrl))?.sha256).toBe(hanging.sha256);
      expect(await storedHash()).toBeUndefined();
      expect(await store().startingNote(appUrl)).toBeNull();
    });

    test("a component that unmounts before ready leaves the copy good", async () => {
      const copy = fakeCopy("1.3.0", { onStart: "silent" });
      server.serve(copy);
      start();
      await waitUntil("the copy starts", () => notesAtStart.length > 0);

      quit();
      await waitUntil(
        "the note is cleared",
        async () => (await store().startingNote(appUrl)) === null,
      );
      expect(await storedHash()).toBe(copy.sha256);
      expect(await store().badCopy(appUrl)).toBeNull();
    });

    test("an engine that cannot start never counts against the stored copy", async () => {
      const copy = fakeCopy("1.3.0");
      await storeCopy(copy);
      engineFailure = "no WebView";
      server.answerWith(() => "offline");
      const shell = start();
      expect(await track(shell)).toBe("not_setup");
      await waitUntil(
        "the note is cleared",
        async () => (await store().startingNote(appUrl)) === null,
      );
      expect(await storedHash()).toBe(copy.sha256);
      expect(await store().badCopy(appUrl)).toBeNull();
      quit();

      engineFailure = undefined;
      await launch();
      expect(infoLines().at(-1)).toBe(info("1.3.0", "downloaded"));
    });

    test("its hash is forgotten when the manifest names another", async () => {
      await store().setBadCopy(appUrl, {
        sha256: "a".repeat(64),
        sdkVersion: SDK_VERSION,
      });
      server.serve(fakeCopy("1.3.1"));
      await launch();

      expect(infoLines()).toEqual([info("1.3.1", "downloaded")]);
      expect(await store().badCopy(appUrl)).toBeNull();
    });

    test("its hash is forgotten when the SDK release changes", async () => {
      const copy = fakeCopy("1.3.0");
      await store().setBadCopy(appUrl, {
        sha256: copy.sha256,
        sdkVersion: "3.3.0",
      });
      server.serve(copy);
      await launch();

      expect(infoLines()).toEqual([info("1.3.0", "downloaded")]);
      expect(await store().badCopy(appUrl)).toBeNull();
    });
  });

  test("without an app URL the bundled copy runs and nothing is fetched", async () => {
    const shell = new SdkCoreShell({
      loader: new SdkCoreLoader({
        store: store(),
        fetch: (url, init) => fetch(url, init),
        bundled,
        sdkVersion: SDK_VERSION,
      }),
      makeEngine: () => new ScriptedEngine(() => undefined),
      fetch: vi.fn(),
      storage: fakeStorage(),
      sdkVersion: SDK_VERSION,
    });
    const host = {};
    running.push({ shell, host });
    shell.mount(host);
    await waitUntil("ready", () => shell.isReady());

    expect(infoLines()).toEqual([bundledInfo]);
    expect(server.requests).toEqual([]);
  });
});
