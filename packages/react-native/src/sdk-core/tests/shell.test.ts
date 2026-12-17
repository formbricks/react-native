import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Logger } from "@/lib/common/logger";
import { SdkCoreShell, type TAnswer } from "@/sdk-core/shell";
import {
  copyOf,
  FakeEngine,
  fakeLoader,
  fakeStorage,
} from "@/sdk-core/tests/fakes";

const APP_URL = "https://app.formbricks.com";
const host = {};

const setUp = (
  options: {
    saved?: string | null;
    kind?: "bundled" | "downloaded";
    preferredLanguages?: () => readonly string[];
  } = {},
) => {
  const engines: FakeEngine[] = [];
  const storage = fakeStorage(options.saved ?? null);
  const fetch = vi.fn();
  const loader = fakeLoader(copyOf("/* sdk core */", options.kind));
  const shell = new SdkCoreShell({
    loader,
    makeEngine: () => {
      const engine = new FakeEngine();
      engines.push(engine);
      return engine;
    },
    fetch,
    storage,
    sdkVersion: "3.4.0",
    preferredLanguages: options.preferredLanguages,
  });
  shell.appUrl = APP_URL;
  const engine = (): FakeEngine => {
    const last = engines.at(-1);
    if (!last) throw new Error("no engine started");
    return last;
  };
  /** Mounts, and lets the Loader pick the copy and the engine take it. */
  const mount = async (): Promise<void> => {
    shell.mount(host);
    await vi.advanceTimersByTimeAsync(0);
  };
  /** Mounts, lets the code run and SDK Core answer `ready`. */
  const startReady = async (): Promise<FakeEngine> => {
    await mount();
    engine().listener?.onCodeWillRun();
    engine().listener?.onStarted();
    await vi.advanceTimersByTimeAsync(0);
    engine().reply({ type: "ready", protocol: 1, coreVersion: "0.0.1" });
    return engine();
  };
  return { shell, storage, fetch, loader, engines, engine, mount, startReady };
};

/** Lets a started engine run the code and SDK Core answer `ready`. */
const readyUp = async (engine: FakeEngine): Promise<void> => {
  engine.listener?.onCodeWillRun();
  engine.listener?.onStarted();
  await vi.advanceTimersByTimeAsync(0);
  engine.reply({ type: "ready", protocol: 1, coreVersion: "0.0.1" });
};

const commandNames = (engine: FakeEngine): unknown[] =>
  engine.ofType("command").map((command) => command.name);

/** SDK Core answers every command sent so far. */
const answerAll = (engine: FakeEngine): void => {
  for (const command of engine.ofType("command")) {
    engine.reply({ type: "command.result", id: command.id, ok: true });
  }
};

/** Collects a call's answer once it comes. */
const answerOf = (promise: Promise<TAnswer>): { answer: TAnswer | null } => {
  const box: { answer: TAnswer | null } = { answer: null };
  void promise.then((answer) => {
    box.answer = answer;
  });
  return box;
};

describe("SdkCoreShell", () => {
  let logger: Logger;

  beforeEach(() => {
    vi.useFakeTimers();
    Logger.getInstance().resetInstance();
    logger = Logger.getInstance();
    vi.spyOn(logger, "error").mockImplementation(() => undefined);
    vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    vi.spyOn(logger, "info").mockImplementation(() => undefined);
    vi.spyOn(logger, "debug").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe("starting", () => {
    test("runs the picked copy in a new engine when the first host mounts", async () => {
      const { shell, engines, loader } = setUp();

      shell.mount(host);
      shell.mount({});
      await vi.advanceTimersByTimeAsync(0);

      expect(engines).toHaveLength(1);
      expect(engines[0]?.code).toBe("/* sdk core */");
      expect(shell.getView().engine).toBe(engines[0]);
      expect(loader.pickCopy).toHaveBeenCalledTimes(1);
      expect(loader.pickCopy).toHaveBeenCalledWith(APP_URL);
    });

    test("sends the start message pinned by SDK Core's react-native-3.4.0 fixture", async () => {
      const { mount, engine } = setUp({ saved: '{"saved":true}' });

      await mount();
      engine().listener?.onStarted();
      await vi.advanceTimersByTimeAsync(0);

      expect(engine().sent).toEqual([
        {
          type: "start",
          protocol: 1,
          features: ["memory"],
          platform: "react-native",
          sdkVersion: "3.4.0",
          saved: '{"saved":true}',
          logLevel: "error",
          debug: false,
        },
      ]);
    });

    test("sends the device's preferred languages, read at each start", async () => {
      const languages = vi.fn(() => ["fr-CH", "de-CH"]);
      const { mount, engine } = setUp({ preferredLanguages: languages });

      await mount();
      engine().listener?.onStarted();
      await vi.advanceTimersByTimeAsync(0);

      expect(engine().ofType("start")[0]).toMatchObject({
        preferredLanguages: ["fr-CH", "de-CH"],
      });
      expect(languages).toHaveBeenCalledTimes(1);
    });

    test("leaves preferredLanguages out when the device gives none", async () => {
      const { mount, engine } = setUp({ preferredLanguages: () => [] });

      await mount();
      engine().listener?.onStarted();
      await vi.advanceTimersByTimeAsync(0);

      expect(engine().ofType("start")[0]).not.toHaveProperty(
        "preferredLanguages",
      );
    });

    test("asks SDK Core for debug lines when the SDK logs at debug", async () => {
      logger.configure({ logLevel: "debug" });
      const { mount, engine } = setUp();

      await mount();
      engine().listener?.onStarted();
      await vi.advanceTimersByTimeAsync(0);

      expect(engine().ofType("start")[0]).toMatchObject({
        logLevel: "debug",
        debug: false,
      });
    });

    test("logs one info line naming the version, the copy and the protocol", async () => {
      const { startReady } = setUp();

      await startReady();

      expect(logger.info).toHaveBeenCalledWith(
        "SDK Core 0.0.1 (bundled), protocol 1",
      );
    });
  });

  describe("commands", () => {
    test("wait for ready, then go out in order and end with SDK Core's answer", async () => {
      const { shell, mount, engine } = setUp();
      await mount();
      const setup = answerOf(shell.call("setup", { appUrl: APP_URL }));
      const track = answerOf(shell.call("track", { code: "a" }));

      engine().listener?.onStarted();
      await vi.advanceTimersByTimeAsync(0);
      expect(engine().ofType("command")).toEqual([]);

      engine().reply({ type: "ready", protocol: 1, coreVersion: "0.0.1" });
      const commands = engine().ofType("command");
      expect(commands.map((c) => [c.name, c.args])).toEqual([
        ["setup", { appUrl: APP_URL }],
        ["track", { code: "a" }],
      ]);

      engine().reply({ type: "command.result", id: commands[0]?.id, ok: true });
      engine().reply({
        type: "command.result",
        id: commands[1]?.id,
        error: { code: "invalid_input", message: "unknown code" },
      });
      await vi.advanceTimersByTimeAsync(0);

      expect(setup.answer).toEqual({ code: null, message: "" });
      expect(track.answer).toEqual({
        code: "invalid_input",
        message: "unknown code",
      });
    });

    test("keep the newest 100 calls before ready and drop the oldest with a warning", async () => {
      const { shell, mount, engine } = setUp();
      await mount();
      const first = answerOf(shell.call("track", { code: "1" }));
      for (let n = 2; n <= 101; n += 1)
        void shell.call("track", { code: `${n}` });
      await vi.advanceTimersByTimeAsync(0);

      expect(first.answer?.code).toBe("dropped");
      expect(logger.warn).toHaveBeenCalledWith(
        'Dropped "track": 100 calls already wait for SDK Core',
      );

      await readyUp(engine());
      const codes = engine()
        .ofType("command")
        .map((c) => (c.args as { code: string }).code);
      expect(codes).toHaveLength(100);
      expect(codes[0]).toBe("2");
      expect(codes[99]).toBe("101");
    });

    // SDK Core refuses every other call until a setup has run.
    test("never drop a waiting setup: the oldest call after it goes instead", async () => {
      const { shell, mount, engine } = setUp();
      await mount();
      const setup = answerOf(shell.call("setup", { appUrl: APP_URL }));
      const first = answerOf(shell.call("track", { code: "1" }));
      for (let n = 2; n <= 100; n += 1)
        void shell.call("track", { code: `${n}` });
      await vi.advanceTimersByTimeAsync(0);

      expect(first.answer?.code).toBe("dropped");
      expect(setup.answer).toBeNull();

      await readyUp(engine());
      const names = engine()
        .ofType("command")
        .map((c) => c.name);
      expect(names).toHaveLength(100);
      expect(names[0]).toBe("setup");
    });

    // The old SDK ran calls with no component mounted, so an app may await them on such a screen.
    test("resolve at once while no component is mounted, and go out at the next mount", async () => {
      const { shell, startReady } = setUp();
      const early = answerOf(shell.call("track", { code: "a" }));
      await vi.advanceTimersByTimeAsync(0);
      expect(early.answer).toEqual({ code: null, message: "" });

      await vi.advanceTimersByTimeAsync(60_000);
      const engine = await startReady();
      expect(engine.ofType("command").map((c) => c.args)).toEqual([
        { code: "a" },
      ]);
    });

    test("only log SDK Core's later answer to a call made with no component mounted", async () => {
      const { shell, startReady } = setUp();
      void shell.call("track", { code: "a" });
      const engine = await startReady();

      engine.reply({
        type: "command.result",
        id: engine.ofType("command")[0]?.id,
        error: { code: "invalid_input", message: "unknown code" },
      });

      expect(logger.debug).toHaveBeenCalledWith(
        "track failed: invalid_input: unknown code",
      );
    });

    test("a logout with no component mounted clears the saved data at once", async () => {
      const { shell, storage, startReady } = setUp({ saved: "user-1" });
      const logout = answerOf(shell.call("logout"));
      await vi.advanceTimersByTimeAsync(0);

      expect(logout.answer).toEqual({ code: null, message: "" });
      expect(storage.value).toBeNull();
      expect(commandNames(await startReady())).toEqual(["logout"]);
    });

    test("a waiting setup goes out first, since SDK Core refuses anything sent before it", async () => {
      const { shell, startReady } = setUp();
      void shell.call("track", { code: "a" });
      void shell.call("setup", { appUrl: APP_URL });

      expect(commandNames(await startReady())).toEqual(["setup", "track"]);
    });

    test("end as invalid_input when their arguments can't be sent as JSON", async () => {
      const { shell, startReady, engine } = setUp();
      await startReady();

      const bigint = answerOf(shell.call("setAttributes", { n: BigInt(1) }));
      const track = answerOf(shell.call("track", { code: "a" }));
      await vi.advanceTimersByTimeAsync(0);

      expect(bigint.answer?.code).toBe("invalid_input");
      expect(
        engine()
          .ofType("command")
          .map((c) => c.name),
      ).toEqual(["track"]);
      expect(track.answer).toBeNull();
    });

    test("ignore an answer for a call SDK Core never got", async () => {
      const { engine, startReady } = setUp();
      await startReady();

      expect(() =>
        engine().reply({ type: "command.result", id: "nope", ok: true }),
      ).not.toThrow();
    });
  });

  describe("when SDK Core fails", () => {
    test("no ready within 10 s: one error, every call ends as not_setup", async () => {
      const { shell, mount, engine } = setUp();
      await mount();
      const waiting = answerOf(shell.call("track", { code: "a" }));
      engine().listener?.onCodeWillRun();
      engine().listener?.onStarted();

      await vi.advanceTimersByTimeAsync(10_000);

      expect(waiting.answer?.code).toBe("not_setup");
      expect(logger.error).toHaveBeenCalledTimes(1);
      expect(engine().closed).toBe(true);
      expect(shell.getView().engine).toBeNull();

      const later = answerOf(shell.call("track", { code: "b" }));
      await vi.advanceTimersByTimeAsync(0);
      expect(later.answer?.code).toBe("not_setup");
    });

    test("the next setup tries again", async () => {
      const { shell, mount, engines } = setUp();
      await mount();
      await vi.advanceTimersByTimeAsync(30_000);

      void shell.call("setup", { appUrl: APP_URL });
      await vi.advanceTimersByTimeAsync(0);

      expect(engines).toHaveLength(2);
      expect(shell.getView().engine).toBe(engines[1]);
    });

    test("refuses a copy that speaks another protocol", async () => {
      const { shell, mount, engine } = setUp();
      await mount();
      const waiting = answerOf(shell.call("track", { code: "a" }));
      engine().listener?.onStarted();
      await vi.advanceTimersByTimeAsync(0);

      engine().reply({ type: "ready", protocol: 2, coreVersion: "2.0.0" });
      await vi.advanceTimersByTimeAsync(0);

      expect(engine().ofType("stop")).toHaveLength(1);
      expect(engine().ofType("command")).toEqual([]);
      expect(waiting.answer?.code).toBe("not_setup");
      expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining("protocol 2"),
      );
    });

    test("a throw during start breaks the copy; after ready it is only logged", async () => {
      const first = setUp();
      await first.mount();
      first.engine().listener?.onThrow("boom");
      expect(first.shell.getView().engine).toBeNull();

      const second = setUp();
      const engine = await second.startReady();
      engine.listener?.onThrow("later");
      expect(second.shell.getView().engine).toBe(engine);
      expect(logger.error).toHaveBeenCalledWith("SDK Core threw: later");
    });

    test("an engine that dies after ready starts again once, set up as before, and resends an unanswered logout", async () => {
      const { shell, engines, engine, startReady } = setUp();
      const first = await startReady();
      void shell.call("setup", { appUrl: APP_URL });
      answerAll(first);
      const logout = answerOf(shell.call("logout"));

      first.listener?.onFailure("the WebView's content process ended");
      await vi.advanceTimersByTimeAsync(0);
      expect(logout.answer?.code).toBe("not_setup");
      expect(engines).toHaveLength(2);
      await readyUp(engine());
      expect(commandNames(engine())).toEqual(["setup", "logout"]);

      engine().listener?.onFailure("the WebView's content process ended again");
      await vi.advanceTimersByTimeAsync(0);
      expect(shell.getView().engine).toBeNull();
    });

    test("a logout with no SDK Core to run it removes the saved state", async () => {
      const { shell, storage, mount, engine } = setUp({ saved: "user-1" });
      await mount();
      const waiting = answerOf(shell.call("logout"));
      engine().listener?.onFailure("the WebView went away");
      await vi.advanceTimersByTimeAsync(0);
      expect(waiting.answer?.code).toBe("not_setup");
      expect(storage.value).toBeNull();

      storage.value = "user-1";
      const whileBroken = answerOf(shell.call("logout"));
      await vi.advanceTimersByTimeAsync(0);
      expect(whileBroken.answer?.code).toBeNull();
      expect(storage.value).toBeNull();
    });

    test("an engine that fails ends the waiting calls", async () => {
      const { shell, mount, engine } = setUp();
      await mount();
      const waiting = answerOf(shell.call("track", { code: "a" }));

      engine().listener?.onFailure("the WebView went away");
      await vi.advanceTimersByTimeAsync(0);

      expect(waiting.answer?.code).toBe("not_setup");
    });
  });

  describe("with the Loader", () => {
    test("a slow page never counts against the copy: the 10 s for ready start when its code runs", async () => {
      const { shell, mount, engine } = setUp({ kind: "downloaded" });
      await mount();
      await vi.advanceTimersByTimeAsync(9_000);
      engine().listener?.onCodeWillRun();
      engine().listener?.onStarted();
      await vi.advanceTimersByTimeAsync(9_000);

      engine().reply({ type: "ready", protocol: 1, coreVersion: "1.3.0" });

      expect(shell.isReady()).toBe(true);
      expect(logger.info).toHaveBeenCalledWith(
        "SDK Core 1.3.0 (downloaded), protocol 1",
      );
    });

    test("a page that never comes up breaks the shell without blaming the copy", async () => {
      const { mount, loader } = setUp({ kind: "downloaded" });
      await mount();

      await vi.advanceTimersByTimeAsync(30_000);

      expect(loader.didFail).not.toHaveBeenCalled();
      expect(loader.didStop).toHaveBeenCalledTimes(1);
      expect(logger.error).toHaveBeenCalledWith(
        "The engine did not start within 30 s. Surveys stay off until the next setup.",
      );
    });

    test("a slow page load (a cold WebView) still starts SDK Core", async () => {
      const { shell, mount, engine, loader } = setUp({ kind: "downloaded" });
      await mount();

      await vi.advanceTimersByTimeAsync(20_000);
      engine().listener?.onCodeWillRun();
      engine().listener?.onStarted();
      await vi.advanceTimersByTimeAsync(0);
      engine().reply({ type: "ready", protocol: 1, coreVersion: "1.3.0" });

      expect(shell.isReady()).toBe(true);
      expect(loader.didFail).not.toHaveBeenCalled();
      expect(logger.error).not.toHaveBeenCalled();
    });

    test("the copy's code runs only once the crash-guard note is written", async () => {
      const { shell, engines, loader } = setUp({ kind: "downloaded" });
      let written: () => void = () => undefined;
      vi.mocked(loader.willStart).mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            written = resolve;
          }),
      );
      shell.mount(host);
      await vi.advanceTimersByTimeAsync(0);
      expect(engines[0]?.listener).toBeNull();

      written();
      await vi.advanceTimersByTimeAsync(0);
      expect(engines[0]?.listener).not.toBeNull();
    });

    test("tells the Loader the copy started, or stopped when unmounted before ready", async () => {
      const ready = setUp({ kind: "downloaded" });
      await ready.startReady();
      ready.shell.unmount(host);
      expect(ready.loader.didStart).toHaveBeenCalledTimes(1);
      expect(ready.loader.didStop).not.toHaveBeenCalled();

      const early = setUp({ kind: "downloaded" });
      await early.mount();
      early.shell.unmount(host);
      expect(early.loader.didStop).toHaveBeenCalledTimes(1);
      expect(early.loader.didFail).not.toHaveBeenCalled();
    });
  });

  describe("unmounting", () => {
    test("Embedded Data writes the stopped copy never answered go to the next one, in order", async () => {
      const { shell, startReady } = setUp();
      await startReady();
      void shell.call("setEmbeddedData", { data: { plan: "pro" } });
      void shell.call("clearEmbeddedData", { key: "seats" });

      shell.unmount(host);
      await vi.advanceTimersByTimeAsync(0);
      const next = await startReady();

      expect(next.ofType("command").map((c) => [c.name, c.args])).toEqual([
        ["setEmbeddedData", { data: { plan: "pro" } }],
        ["clearEmbeddedData", { key: "seats" }],
      ]);
    });

    test("stops SDK Core; calls it took end as not_setup, waiting ones wait for the next mount", async () => {
      const { shell, engines, startReady } = setUp();
      const engine = await startReady();
      const inFlight = answerOf(shell.call("track", { code: "a" }));

      shell.unmount(host);
      await vi.advanceTimersByTimeAsync(0);
      const waiting = answerOf(shell.call("track", { code: "b" }));

      expect(engine.ofType("stop")).toHaveLength(1);
      expect(engine.closed).toBe(true);
      expect(inFlight.answer?.code).toBe("not_setup");
      expect(waiting.answer).toBeNull();

      const next = await startReady();
      expect(next).toBe(engines[1]);
      expect(next.ofType("command").map((c) => c.args)).toEqual([
        { code: "b" },
      ]);
    });

    test("the last component unmounting resolves the waiting calls and keeps them for the next mount", async () => {
      const { shell, mount, engine } = setUp();
      await mount();
      const waiting = answerOf(shell.call("track", { code: "a" }));

      shell.unmount(host);
      await vi.advanceTimersByTimeAsync(0);
      expect(waiting.answer).toEqual({ code: null, message: "" });

      await mount();
      await readyUp(engine());
      expect(
        engine()
          .ofType("command")
          .map((c) => c.args),
      ).toEqual([{ code: "a" }]);
    });

    test("an unmount and mount in one go (a prop change, StrictMode) keeps the waiting calls", async () => {
      const { shell, mount, engine } = setUp();
      await mount();
      const waiting = answerOf(shell.call("track", { code: "a" }));

      shell.unmount(host);
      shell.mount(host);
      await vi.advanceTimersByTimeAsync(0);
      engine().listener?.onStarted();
      await vi.advanceTimersByTimeAsync(0);
      engine().reply({ type: "ready", protocol: 1, coreVersion: "0.0.1" });

      expect(waiting.answer).toBeNull();
      expect(
        engine()
          .ofType("command")
          .map((c) => c.args),
      ).toEqual([{ code: "a" }]);
    });

    test("only the hosting component stops SDK Core", async () => {
      const { shell, startReady } = setUp();
      const engine = await startReady();
      const other = {};
      shell.mount(other);

      shell.unmount(other);
      await vi.advanceTimersByTimeAsync(0);

      expect(engine.closed).toBe(false);
    });

    test("the next mounted component takes over", async () => {
      const { shell, engines, startReady } = setUp();
      await startReady();
      shell.mount({});

      shell.unmount(host);
      await vi.advanceTimersByTimeAsync(0);

      expect(engines).toHaveLength(2);
    });

    test("a component that takes over sets SDK Core up with the last setup", async () => {
      const { shell, engine, startReady } = setUp();
      const first = await startReady();
      void shell.call("setup", { appUrl: APP_URL, workspaceId: "ws" });
      answerAll(first);

      shell.mount({});
      shell.unmount(host);
      await vi.advanceTimersByTimeAsync(0);
      await readyUp(engine());

      expect(engine().ofType("command")).toEqual([
        expect.objectContaining({
          name: "setup",
          args: { appUrl: APP_URL, workspaceId: "ws" },
        }),
      ]);
    });

    test("a late message from a stopped engine is ignored", async () => {
      const { shell, storage, startReady } = setUp();
      const engine = await startReady();
      shell.unmount(host);
      await vi.advanceTimersByTimeAsync(0);

      engine.reply({ type: "storage.save", value: "late" });

      expect(storage.save).not.toHaveBeenCalled();
    });
  });

  describe("what SDK Core asks for", () => {
    test("storage writes are applied in order", async () => {
      const { storage, startReady } = setUp();
      const engine = await startReady();

      engine.reply({ type: "storage.save", value: "1" });
      engine.reply({ type: "storage.remove" });
      engine.reply({ type: "storage.save", value: "2" });

      expect(storage.save).toHaveBeenNthCalledWith(1, "1");
      expect(storage.remove).toHaveBeenCalledTimes(1);
      expect(storage.value).toBe("2");
    });

    test("a copy started after a remount gets the last memory SDK Core handed over", async () => {
      const { shell, storage, startReady } = setUp();
      const first = await startReady();
      expect(first.ofType("start")[0]).not.toHaveProperty("memory");

      first.reply({ type: "memory.save", value: "1" });
      first.reply({ type: "memory.save", value: "2" });
      shell.unmount(host);
      await vi.advanceTimersByTimeAsync(0);
      const next = await startReady();

      expect(next.ofType("start")[0]).toMatchObject({ memory: "2" });
      expect(storage.save).not.toHaveBeenCalled();
    });

    test("a logout with no component mounted drops the held memory", async () => {
      const { shell, startReady } = setUp();
      const first = await startReady();
      first.reply({ type: "memory.save", value: "bag" });
      shell.unmount(host);
      await vi.advanceTimersByTimeAsync(0);
      const second = await startReady();
      expect(second.ofType("start")[0]).toMatchObject({ memory: "bag" });
      shell.unmount(host);
      await vi.advanceTimersByTimeAsync(0);

      void shell.call("logout");
      await vi.advanceTimersByTimeAsync(0);
      const third = await startReady();

      expect(third.ofType("start")[0]).not.toHaveProperty("memory");
      expect(commandNames(third)).toEqual(["logout"]);
    });

    test("an HTTP call to the app URL's origin is made and answered", async () => {
      const { fetch, startReady } = setUp();
      fetch.mockResolvedValue({
        status: 200,
        url: `${APP_URL}/x`,
        headers: new Headers({ "X-A": "b" }),
        text: () => Promise.resolve("{}"),
      });
      const engine = await startReady();

      engine.reply({
        type: "http.request",
        id: "h1",
        method: "GET",
        url: `${APP_URL}/x`,
        headers: {},
        timeoutMs: 10_000,
      });
      await vi.advanceTimersByTimeAsync(0);

      expect(engine.ofType("http.response")).toEqual([
        {
          type: "http.response",
          id: "h1",
          status: 200,
          headers: { "x-a": "b" },
          body: "{}",
        },
      ]);
    });

    test("an HTTP call to another origin gets a network error", async () => {
      const { fetch, startReady } = setUp();
      const engine = await startReady();

      engine.reply({
        type: "http.request",
        id: "h1",
        method: "GET",
        url: "https://evil.test/",
        headers: {},
        timeoutMs: 10_000,
      });
      await vi.advanceTimersByTimeAsync(0);

      expect(fetch).not.toHaveBeenCalled();
      expect(engine.ofType("http.response")).toEqual([
        { type: "http.response", id: "h1", error: "network" },
      ]);
    });

    test("a setup with another app URL keeps HTTP calls and surveys on the first one while SDK Core runs", async () => {
      const { shell, fetch, mount, engine } = setUp();
      fetch.mockResolvedValue({
        status: 200,
        url: `${APP_URL}/x`,
        headers: new Headers(),
        text: () => Promise.resolve("{}"),
      });
      await mount();
      // A second <Formbricks /> with another app URL, while the first copy is still loading.
      shell.appUrl = "https://other.formbricks.test";
      engine().listener?.onCodeWillRun();
      engine().listener?.onStarted();
      await vi.advanceTimersByTimeAsync(0);
      engine().reply({ type: "ready", protocol: 1, coreVersion: "0.0.1" });

      engine().reply({
        type: "http.request",
        id: "h1",
        method: "GET",
        url: `${APP_URL}/x`,
        headers: {},
        timeoutMs: 10_000,
      });
      await vi.advanceTimersByTimeAsync(0);
      engine().reply({
        type: "survey.show",
        id: "show-1",
        props: { appUrl: APP_URL, survey: { id: "s1" } },
      });

      expect(fetch).toHaveBeenCalledTimes(1);
      expect(engine().ofType("http.response")).toMatchObject([
        { id: "h1", status: 200 },
      ]);
      expect(shell.getView().show?.id).toBe("show-1");
    });

    test("a remount with another app URL keeps the first server until the app restarts", async () => {
      const other = "https://other.formbricks.test";
      const { shell, loader, mount, engine } = setUp();
      void shell.call("setup", { appUrl: APP_URL, workspaceId: "w1" });
      await mount();
      shell.unmount(host);
      await vi.advanceTimersByTimeAsync(0);

      // What <Formbricks /> does when its appUrl prop changes: set it, set up, mount again.
      shell.appUrl = other;
      const setup = answerOf(
        shell.call("setup", { appUrl: other, workspaceId: "w2" }),
      );
      await mount();
      engine().listener?.onStarted();
      await vi.advanceTimersByTimeAsync(0);
      engine().reply({ type: "ready", protocol: 1, coreVersion: "0.0.1" });
      const [command] = engine().ofType("command");
      engine().reply({ type: "command.result", id: command?.id, ok: true });
      await vi.advanceTimersByTimeAsync(0);

      expect(loader.pickCopy).toHaveBeenLastCalledWith(APP_URL);
      expect(command?.args).toEqual({ appUrl: APP_URL, workspaceId: "w1" });
      expect(setup.answer).toEqual({
        code: "invalid_input",
        message: "The app URL changed. Restart the app to use the new server.",
      });
      expect(logger.error).toHaveBeenCalledWith(
        "The app URL changed. Restart the app to use the new server.",
      );
    });

    test("another path on the same origin is taken when SDK Core starts again", async () => {
      const { shell, loader, startReady } = setUp();
      void shell.call("setup", { appUrl: APP_URL });
      await startReady();
      shell.unmount(host);
      await vi.advanceTimersByTimeAsync(0);

      shell.appUrl = `${APP_URL}/formbricks`;
      void shell.call("setup", { appUrl: `${APP_URL}/formbricks` });
      const engine = await startReady();

      expect(loader.pickCopy).toHaveBeenLastCalledWith(`${APP_URL}/formbricks`);
      expect(engine.ofType("command").map((c) => c.args)).toEqual([
        { appUrl: `${APP_URL}/formbricks` },
      ]);
      expect(logger.error).not.toHaveBeenCalled();
    });

    test("log lines go out at their level", async () => {
      const { startReady } = setUp();
      const engine = await startReady();

      engine.reply({ type: "log", level: "error", message: "e" });
      engine.reply({ type: "log", level: "warn", message: "w" });
      engine.reply({ type: "log", level: "info", message: "i" });
      engine.reply({ type: "log", level: "debug", message: "d" });

      expect(logger.error).toHaveBeenCalledWith("e");
      expect(logger.warn).toHaveBeenCalledWith("w");
      expect(logger.info).toHaveBeenCalledWith("i");
      expect(logger.debug).toHaveBeenCalledWith("d");
    });

    test("events, unknown messages and broken JSON are ignored", async () => {
      const { shell, startReady } = setUp();
      const engine = await startReady();

      engine.reply({ type: "event", name: "formbricks_setup_successful" });
      engine.reply({ type: "something.new", value: 1 });
      engine.listener?.onMessage("not json");
      engine.listener?.onMessage("[1]");

      expect(shell.getView().engine).toBe(engine);
      expect(engine.sent.filter((m) => m.type !== "start")).toEqual([]);
    });
  });

  describe("surveys", () => {
    const props = { appUrl: APP_URL, survey: { id: "s1" }, overlay: "none" };

    test("a show is handed to the view; its page events go back to SDK Core", async () => {
      const { shell, startReady } = setUp();
      const engine = await startReady();

      engine.reply({ type: "survey.show", id: "show-1", props });
      const show = shell.getView().show;
      expect(show).toMatchObject({ id: "show-1", props });
      if (!show) throw new Error("no show");

      shell.reportSurvey(show, "survey.displayCreated");
      shell.reportSurvey(show, "survey.responseCreated", { responseId: "r1" });
      shell.reportSurvey(show, "survey.closed");
      shell.reportSurvey(show, "survey.closed");
      shell.reportSurvey(show, "survey.failed", { reason: "late" });
      shell.reportSurvey(show, "survey.finished", { responseId: "r1" });

      expect(engine.sent.filter((m) => m.type !== "start")).toEqual([
        { type: "survey.displayCreated", id: "show-1" },
        { type: "survey.responseCreated", id: "show-1", responseId: "r1" },
        { type: "survey.closed", id: "show-1" },
        { type: "survey.finished", id: "show-1", responseId: "r1" },
      ]);
      expect(shell.getView().show).toBeNull();
    });

    test("a second show while one is open is busy", async () => {
      const { shell, startReady } = setUp();
      const engine = await startReady();

      engine.reply({ type: "survey.show", id: "show-1", props });
      engine.reply({ type: "survey.show", id: "show-2", props });

      expect(engine.ofType("survey.failed")).toEqual([
        { type: "survey.failed", id: "show-2", reason: "busy" },
      ]);
      expect(shell.getView().show?.id).toBe("show-1");
    });

    test("survey.close ends the open show as closed, and only that one", async () => {
      const { shell, startReady } = setUp();
      const engine = await startReady();
      engine.reply({ type: "survey.show", id: "show-1", props });

      engine.reply({ type: "survey.close", id: "other" });
      expect(shell.getView().show?.id).toBe("show-1");

      engine.reply({ type: "survey.close", id: "show-1" });
      expect(shell.getView().show).toBeNull();
      expect(engine.ofType("survey.closed")).toEqual([
        { type: "survey.closed", id: "show-1" },
      ]);
    });

    test("a show whose renderer would load from another origin fails", async () => {
      const { shell, startReady } = setUp();
      const engine = await startReady();

      engine.reply({
        type: "survey.show",
        id: "show-1",
        props: { ...props, appUrl: "https://evil.test" },
      });
      engine.reply({ type: "survey.show", id: "show-2" });

      expect(shell.getView().show).toBeNull();
      expect(engine.ofType("survey.failed").map((m) => m.id)).toEqual([
        "show-1",
        "show-2",
      ]);
    });

    test("events of a show from a stopped engine are dropped", async () => {
      const { shell, startReady } = setUp();
      const first = await startReady();
      first.reply({ type: "survey.show", id: "show-1", props });
      const show = shell.getView().show;
      if (!show) throw new Error("no show");

      shell.unmount(host);
      await vi.advanceTimersByTimeAsync(0);
      const second = await startReady();
      shell.reportSurvey(show, "survey.finished");

      expect(second.ofType("survey.finished")).toEqual([]);
    });

    test("display, response and finish events that come after the close still reach SDK Core; not after a restart", async () => {
      const { shell, startReady } = setUp();
      const first = await startReady();
      first.reply({ type: "survey.show", id: "show-1", props });
      const show = shell.getView().show;
      if (!show) throw new Error("no show");

      shell.reportSurvey(show, "survey.closed");
      shell.reportSurvey(show, "survey.displayCreated");
      shell.reportSurvey(show, "survey.responseCreated", { responseId: "r1" });
      shell.reportSurvey(show, "survey.finished", { responseId: "r1" });

      expect(first.sent.filter((m) => m.type !== "start")).toEqual([
        { type: "survey.closed", id: "show-1" },
        { type: "survey.displayCreated", id: "show-1" },
        { type: "survey.responseCreated", id: "show-1", responseId: "r1" },
        { type: "survey.finished", id: "show-1", responseId: "r1" },
      ]);

      shell.unmount(host);
      await vi.advanceTimersByTimeAsync(0);
      const second = await startReady();
      shell.reportSurvey(show, "survey.displayCreated");
      shell.reportSurvey(show, "survey.responseCreated", { responseId: "r1" });

      expect(
        second.sent.filter((m) => String(m.type).startsWith("survey.")),
      ).toEqual([]);
    });

    test("a show that doesn't render within 15 s fails once; a late close is dropped", async () => {
      const { shell, startReady } = setUp();
      const engine = await startReady();
      engine.reply({ type: "survey.show", id: "show-1", props });
      const show = shell.getView().show;
      if (!show) throw new Error("no show");

      await vi.advanceTimersByTimeAsync(14_999);
      expect(engine.ofType("survey.failed")).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      shell.reportSurvey(show, "survey.closed");

      expect(shell.getView().show).toBeNull();
      expect(
        engine.sent.filter((m) => String(m.type).startsWith("survey.")),
      ).toEqual([
        {
          type: "survey.failed",
          id: "show-1",
          reason: "the survey did not render within 15 s",
        },
      ]);
    });

    test("a rendered survey stays open past 15 s; rendered never reaches SDK Core", async () => {
      const { shell, startReady } = setUp();
      const engine = await startReady();
      engine.reply({ type: "survey.show", id: "show-1", props });
      const show = shell.getView().show;
      if (!show) throw new Error("no show");

      shell.reportSurvey(show, "survey.rendered");
      await vi.advanceTimersByTimeAsync(20_000);

      expect(shell.getView().show).toBe(show);
      expect(
        engine.sent.filter((m) => String(m.type).startsWith("survey.")),
      ).toEqual([]);
    });

    test("subscribers hear about every change of the view", async () => {
      const { shell, startReady } = setUp();
      const listener = vi.fn();
      const unsubscribe = shell.subscribe(listener);

      const engine = await startReady();
      engine.reply({ type: "survey.show", id: "show-1", props });
      unsubscribe();
      engine.reply({ type: "survey.close", id: "show-1" });

      expect(listener).toHaveBeenCalledTimes(2);
    });
  });
});
