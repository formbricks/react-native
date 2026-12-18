import { Logger } from "@/lib/common/logger";
import { answerHttpRequest, originOf } from "@/sdk-core/http";
import type { SdkCoreStorage } from "@/sdk-core/storage";

/** The protocol this shell speaks: SDK Core's major version. It runs only copies of it. */
export const PROTOCOL = 1;
const QUEUE_LIMIT = 100;
/** How long a shown survey gets to report it rendered, as in the Flutter shell. */
const SURVEY_RENDER_TIMEOUT_MS = 15_000;
/**
 * How long the hidden WebView gets to load its page, before any SDK Core code runs. Longer than the
 * ready limit: a cold WebView on a slow device can take most of 10 s, and missing it leaves surveys
 * off until the next mount.
 */
const PAGE_LOAD_TIMEOUT_MS = 30_000;
/** How long a copy gets to send `ready` once its code runs. */
const READY_TIMEOUT_MS = 10_000;
const APP_URL_CHANGED =
  "The app URL changed. Restart the app to use the new server.";

const RESENT_AFTER_RESTART = new Set([
  "logout",
  "setEmbeddedData",
  "clearEmbeddedData",
]);

const hasLogout = (calls: Iterable<{ name: string }>): boolean =>
  [...calls].some((call) => call.name === "logout");

/** How SDK Core answered a call: `code` is null when it finished. */
const seconds = (ms: number): string => (ms / 1000).toString();

export interface TAnswer {
  code: string | null;
  message: string;
}

/** What an engine reports back. */
export interface TEngineListener {
  /** The copy's code is about to run: the engine itself came up. */
  onCodeWillRun: () => void;
  /** SDK Core is loaded and listening. */
  onStarted: () => void;
  /** A message SDK Core sent with `host.send`. */
  onMessage: (json: string) => void;
  /** `receive` or a timer threw. SDK Core keeps running. */
  onThrow: (message: string) => void;
  /** The engine broke, or the copy could not start. */
  onFailure: (reason: string) => void;
}

/** One copy of SDK Core running in a JavaScript engine: `start`, any number of `send`, `close`. */
export interface TSdkCoreEngine {
  start: (code: string, listener: TEngineListener) => void;
  send: (json: string) => void;
  close: () => void;
}

/** A copy of SDK Core the shell can run, and where it came from. */
export interface TSdkCoreSource {
  /** The UMD file, which defines `formbricksSdkCore.createSdkCore`. */
  code: string;
  version: string;
  /** The SHA-256 it was published with, in lower-case hex. */
  sha256: string;
  kind: "bundled" | "downloaded";
}

/** Picks which copy the shell runs (the Loader), and hears how it went. */
export interface TSdkCoreLoading {
  /** The copy to start for `appUrl`; the bundled copy without one. Never rejects. */
  pickCopy: (appUrl: string | undefined) => Promise<TSdkCoreSource>;
  /** The copy shipped in the SDK, for when a picked copy fails. */
  bundledCopy: () => TSdkCoreSource;
  /** Before the copy's code runs: the crash-guard note is written once this resolves. */
  willStart: (source: TSdkCoreSource) => Promise<void>;
  /** The copy sent `ready` and speaks this shell's protocol. */
  didStart: (source: TSdkCoreSource) => void;
  /** The copy's code ran and failed: it threw, sent no `ready`, or speaks another protocol. */
  didFail: (source: TSdkCoreSource) => void;
  /** The shell stopped the copy before `ready` for a reason of its own: not the copy's fault. */
  didStop: (source: TSdkCoreSource) => void;
}

/** A survey SDK Core asked the shell to show. */
export interface TSurveyShow {
  readonly id: string;
  readonly props: Record<string, unknown>;
  readonly generation: number;
}

/** What the `<Formbricks />` component renders: the engine's WebView and the open survey. */
export interface TShellView {
  engine: TSdkCoreEngine | null;
  show: TSurveyShow | null;
}

interface TShellOptions {
  loader: TSdkCoreLoading;
  makeEngine: () => TSdkCoreEngine;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  storage: SdkCoreStorage;
  sdkVersion: string;
  /** The device's languages, most preferred first, read at each start. */
  preferredLanguages?: () => readonly string[];
  /** How long the copy gets to send `ready` once its code runs. */
  timeoutMs?: number;
  /** How long the engine gets to load its page, before the copy's code runs. */
  pageLoadTimeoutMs?: number;
}

interface TCall {
  id: string;
  name: string;
  args: unknown;
  finish: (answer: TAnswer) => void;
}

type TState = "idle" | "loading" | "ready" | "broken";

/**
 * The React Native shell around SDK Core (spec sections 3, 5 and 7). SDK Core runs in an engine the
 * mounted `<Formbricks />` hosts, and the shell does only what SDK Core asks: save a string, hold
 * one in memory for the next copy, make an HTTP call to the app URL's origin, show a survey and
 * write a log line.
 *
 * - Each mount starts SDK Core afresh from the saved string, in the copy the Loader picks;
 *   unmounting sends `stop`. Calls wait for `ready`, up to 100 (the oldest is dropped with a
 *   warning, never a `setup`). With no `<Formbricks />` mounted they resolve at once and wait for the next mount; a waiting
 *   `setup` goes out first on `ready`.
 * - The engine gets 30 s to load its page, and the copy then 10 s to send `ready`.
 * - A shown survey that doesn't render within 15 s ends as `survey.failed`.
 * - A downloaded copy that throws during start, sends no `ready` within 10 s of its code running,
 *   speaks another protocol or fails once its code runs gives way to the bundled copy in the same
 *   session; the Loader deletes it and marks its hash bad.
 * - An engine that fails before the code runs, or the bundled copy failing, breaks the shell: one
 *   error is logged, every call ends as `not_setup`, no survey shows, and the next `setup` tries
 *   again.
 */
export class SdkCoreShell {
  /** The app URL the latest `setup` was given. The next start of SDK Core takes it if it's on the run's origin. */
  appUrl: string | undefined;
  // The app URL SDK Core runs with: HTTP calls and the renderer are allowed on its origin only.
  // Another path on the same origin moves it; another origin never does in this run of the app.
  private runAppUrl: string | undefined;
  // SDK Core keeps one server per run of the app, but each remount starts a fresh SDK Core that
  // would take any app URL. So the shell holds the first origin for the whole run, and the last
  // setup it let through, to set a fresh SDK Core up again when a setup for another origin comes.
  private runOrigin: string | null = null;
  private acceptedSetup: unknown;
  // A `<Formbricks />` that takes over as host, or an engine started again, gets no `setup` of its
  // own: its was sent to the engine before. Then the next `ready` sends `acceptedSetup` first.
  private setUpAgain = false;
  // Calls SDK Core took but never answered before its engine went, whose effect lives only in its
  // state: a `logout` (or the next start would bring the user back) and Embedded Data writes (SDK
  // Core sends `memory.save` before it answers one). The next engine gets them again, in order.
  private resend: { name: string; args: unknown }[] = [];
  // An engine that dies after `ready` starts again once per load.
  private mayRestart = true;
  // The last `memory.save` from SDK Core: what it keeps only in memory, such as Embedded Data. The
  // shell never reads it and never writes it to disk; each new copy gets it back in `start`.
  private memory: string | null = null;

  private state: TState = "idle";
  private readonly hosts: object[] = [];
  private view: TShellView = { engine: null, show: null };
  private readonly listeners = new Set<() => void>();
  // Bumped whenever an engine starts or goes away, so anything late from an earlier one is dropped.
  private generation = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private surveyTimer: ReturnType<typeof setTimeout> | undefined;
  private source: TSdkCoreSource | null = null;
  // Only once the copy's code runs does a failure count against the copy.
  private codeIsRunning = false;
  private nextId = 0;
  private readonly waiting: TCall[] = [];
  private readonly inFlight = new Map<string, TCall>();
  private readonly logger = Logger.getInstance();

  constructor(private readonly options: TShellOptions) {}

  getView = (): TShellView => this.view;

  isReady(): boolean {
    return this.state === "ready";
  }

  /** Whether calls wait for SDK Core to be ready. */
  hasWaitingCalls(): boolean {
    return this.waiting.length > 0;
  }

  isHost(host: object): boolean {
    return this.hosts[0] === host;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** A `<Formbricks />` mounted. The first one starts SDK Core. */
  mount(host: object): void {
    this.hosts.push(host);
    if (this.hosts.length === 1) this.load();
  }

  /** A `<Formbricks />` unmounted. If it hosted SDK Core, the next mounted one starts it again. */
  unmount(host: object): void {
    const wasHost = this.hosts[0] === host;
    const index = this.hosts.indexOf(host);
    if (index >= 0) this.hosts.splice(index, 1);
    if (!wasHost) return;
    this.post({ type: "stop" });
    if (this.source && this.state === "loading")
      this.options.loader.didStop(this.source);
    this.keepUnanswered();
    this.tearDown();
    this.state = "idle";
    this.failInFlight("The Formbricks component unmounted");
    if (this.hosts.length > 0) {
      this.setUpAgain = true;
      this.load();
      return;
    }
    this.setUpAgain = false;
    // Checked a tick later: React unmounts and mounts again in one go on a prop change or in
    // StrictMode, and those calls must still go out.
    const waiting = [...this.waiting];
    void Promise.resolve().then(() => {
      if (this.hosts.length > 0) return;
      if (hasLogout(this.resend)) this.forgetSavedState();
      for (const call of waiting) {
        if (this.waiting.includes(call)) this.answerWithoutHost(call);
      }
    });
  }

  /** Sends a command; resolves with SDK Core's answer once it has really finished. */
  call(name: string, args: unknown = {}): Promise<TAnswer> {
    if (name !== "setup") return this.enqueue(name, args);
    if (this.isRunOrigin((args as { appUrl?: string } | null)?.appUrl)) {
      this.acceptedSetup = args;
      return this.enqueue(name, args);
    }
    this.logger.error(APP_URL_CHANGED);
    const refused: TAnswer = {
      code: "invalid_input",
      message: APP_URL_CHANGED,
    };
    if (this.acceptedSetup === undefined) return Promise.resolve(refused);
    return this.enqueue(name, this.acceptedSetup).then(() => refused);
  }

  /** Whether `appUrl` is on this run's server. The first one with an origin decides it. */
  private isRunOrigin(appUrl: string | undefined): boolean {
    const origin = originOf(appUrl);
    // A missing or malformed app URL is SDK Core's to refuse.
    if (origin === null) return true;
    this.runOrigin ??= origin;
    return origin === this.runOrigin;
  }

  private enqueue(name: string, args: unknown): Promise<TAnswer> {
    return new Promise((resolve) => {
      this.nextId += 1;
      const call: TCall = {
        id: `call-${this.nextId.toString()}`,
        name,
        args,
        finish: resolve,
      };
      if (name === "setup" && this.state === "broken") this.load();
      if (this.state === "broken" && name === "logout") {
        this.forgetSavedState();
        resolve({ code: null, message: "" });
      } else if (this.state === "broken") {
        resolve({ code: "not_setup", message: "SDK Core didn't load" });
      } else if (this.state === "ready") {
        this.send(call);
      } else {
        this.waiting.push(call);
        if (this.hosts.length === 0) this.answerWithoutHost(call);
        if (this.waiting.length > QUEUE_LIMIT) {
          // Never a `setup`: SDK Core refuses every other call until one has run.
          const oldest = this.waiting.findIndex((c) => c.name !== "setup");
          const [dropped] = this.waiting.splice(Math.max(oldest, 0), 1);
          this.logger.warn(
            `Dropped "${dropped?.name ?? ""}": ${QUEUE_LIMIT.toString()} calls already wait for SDK Core`,
          );
          dropped?.finish({
            code: "dropped",
            message: "Too many calls waited for SDK Core",
          });
        }
      }
    });
  }

  /**
   * What the survey page did for `show`. Exactly one `survey.closed` or `survey.failed` ends it.
   * `survey.rendered` is the shell's own: it stops the render timer and never reaches SDK Core.
   */
  reportSurvey(
    show: TSurveyShow,
    type: string,
    extra: { responseId?: string; reason?: string } = {},
  ): void {
    if (show.generation !== this.generation) return;
    const isOpen = this.view.show === show;
    if (type === "survey.rendered") {
      if (isOpen) clearTimeout(this.surveyTimer);
    } else if (type === "survey.closed" || type === "survey.failed") {
      if (isOpen) this.endShow(type, extra.reason);
    } else {
      // `displayCreated`, `responseCreated` and `finished` may come just after the close, once
      // the save returns; SDK Core still counts them.
      this.post({ type, id: show.id, responseId: extra.responseId });
    }
  }

  // Only ever called with a component mounted: `broken` needs one, and unmounting ends it.
  private load(): void {
    this.tearDown();
    this.state = "loading";
    this.mayRestart = true;
    if (this.isRunOrigin(this.appUrl)) this.runAppUrl = this.appUrl;
    const generation = this.generation;
    const { loader } = this.options;
    void loader
      .pickCopy(this.runAppUrl)
      .catch(() => loader.bundledCopy())
      .then((source) => {
        if (generation === this.generation) this.run(source);
      });
  }

  private run(source: TSdkCoreSource): void {
    this.tearDown();
    this.state = "loading";
    const generation = this.generation;
    this.source = source;
    this.codeIsRunning = false;
    const engine = this.options.makeEngine();
    this.setView({ engine, show: null });
    const name = `SDK Core ${source.version} (${source.kind})`;
    const ifCurrent = (task: () => void): void => {
      if (generation === this.generation) task();
    };
    const pageLoadMs = this.options.pageLoadTimeoutMs ?? PAGE_LOAD_TIMEOUT_MS;
    this.arm(() => {
      this.breakDown(
        `The engine did not start within ${seconds(pageLoadMs)} s`,
      );
    }, pageLoadMs);
    const listener: TEngineListener = {
      // The ready timer starts only now, so a slow page load never counts against the copy.
      onCodeWillRun: () => {
        ifCurrent(() => {
          this.codeIsRunning = true;
          this.arm(() => {
            this.post({ type: "stop" });
            this.copyFailed(
              `${name} sent no ready within ${seconds(this.readyMs())} s`,
            );
          }, this.readyMs());
        });
      },
      onStarted: () => {
        ifCurrent(() => {
          void this.options.storage.read().then((saved) => {
            ifCurrent(() => {
              this.post(this.startMessage(saved));
            });
          });
        });
      },
      onMessage: (json) => {
        ifCurrent(() => {
          this.handle(json);
        });
      },
      onThrow: (message) => {
        ifCurrent(() => {
          if (this.state === "loading") {
            this.copyFailed(`${name} threw during start: ${message}`);
          } else {
            this.logger.error(`SDK Core threw: ${message}`);
          }
        });
      },
      // Before the code ran it is the engine's failure, not the copy's.
      onFailure: (reason) => {
        ifCurrent(() => {
          const failure = `${name} stopped: ${reason}`;
          if (this.state === "ready") {
            this.engineDied(failure, source);
          } else if (this.codeIsRunning) {
            this.copyFailed(failure);
          } else {
            this.breakDown(failure);
          }
        });
      },
    };
    // The crash-guard note is written before the code runs.
    void this.options.loader.willStart(source).then(() => {
      ifCurrent(() => {
        engine.start(source.code, listener);
      });
    });
  }

  /**
   * A call that waits while no `<Formbricks />` is mounted resolves at once and stays queued for
   * the next mount: the old SDK ran calls with no component mounted, so an app may await them on a
   * screen without one. Its real answer is only logged. A `logout` clears the saved data now too,
   * so the user is logged out even if the app stops before the next mount.
   */
  private answerWithoutHost(call: TCall): void {
    const { name, finish } = call;
    if (name === "logout") this.forgetSavedState();
    finish({ code: null, message: "" });
    call.finish = (answer) => {
      if (answer.code !== null) {
        this.logger.debug(`${name} failed: ${answer.code}: ${answer.message}`);
      }
    };
  }

  private arm(onTimeout: () => void, ms: number): void {
    clearTimeout(this.timer);
    const generation = this.generation;
    this.timer = setTimeout(() => {
      if (generation === this.generation && this.state === "loading")
        onTimeout();
    }, ms);
  }

  /** The copy failed before `ready`: a downloaded one gives way to the bundled one. */
  private copyFailed(reason: string): void {
    const failed = this.source;
    if (failed?.kind !== "downloaded") {
      this.breakDown(reason);
      return;
    }
    this.logger.error(
      `${reason}. It is removed; the bundled copy starts instead.`,
    );
    this.tearDown();
    this.options.loader.didFail(failed);
    this.run(this.options.loader.bundledCopy());
  }

  private readyMs(): number {
    return this.options.timeoutMs ?? READY_TIMEOUT_MS;
  }

  private startMessage(saved: string | null): Record<string, unknown> {
    // Pinned by SDK Core's fixture `shell-starts/react-native-3.4.0.json`: SDK Core never sends a
    // message a shell didn't list in `features`. `preferredLanguages` goes out only when known.
    const preferredLanguages = this.options.preferredLanguages?.() ?? [];
    return {
      type: "start",
      protocol: PROTOCOL,
      features: ["memory"],
      platform: "react-native",
      sdkVersion: this.options.sdkVersion,
      saved,
      ...(this.memory !== null && { memory: this.memory }),
      logLevel: this.logger.getLogLevel() === "debug" ? "debug" : "error",
      debug: false,
      ...(preferredLanguages.length > 0 && {
        preferredLanguages: [...preferredLanguages],
      }),
    };
  }

  /**
   * The copy ran fine until its engine went (iOS ends a hidden WebView's process to get memory
   * back, Android kills its renderer): run it again, once, set up as before.
   */
  private engineDied(failure: string, source: TSdkCoreSource): void {
    if (!this.mayRestart) {
      this.breakDown(failure);
      return;
    }
    this.mayRestart = false;
    this.logger.error(`${failure}. SDK Core starts again.`);
    this.setUpAgain = true;
    this.keepUnanswered();
    this.failInFlight(failure);
    this.run(source);
  }

  private breakDown(reason: string): void {
    this.logger.error(`${reason}. Surveys stay off until the next setup.`);
    const logoutLost =
      hasLogout(this.resend) ||
      hasLogout(this.waiting) ||
      hasLogout(this.inFlight.values());
    if (logoutLost) this.forgetSavedState();
    if (this.source) this.options.loader.didStop(this.source);
    this.tearDown();
    this.state = "broken";
    for (const call of this.waiting) {
      call.finish({ code: "not_setup", message: reason });
    }
    this.waiting.length = 0;
    this.failInFlight(reason);
  }

  /**
   * A `logout` with no SDK Core to run it. 2.3 cleared the user at once; the saved string is
   * SDK Core's and the shell can't take the user out of it alone, so all of it goes, with the held
   * memory, and the next setup fetches the workspace again.
   */
  private forgetSavedState(): void {
    // What a lost logout would have cleared; writes made after it stay.
    const lastLogout = this.resend
      .map((call) => call.name)
      .lastIndexOf("logout");
    this.resend = this.resend.slice(lastLogout + 1);
    this.memory = null;
    this.options.storage.remove();
  }

  private keepUnanswered(): void {
    for (const { name, args } of this.inFlight.values()) {
      if (RESENT_AFTER_RESTART.has(name)) this.resend.push({ name, args });
    }
  }

  private failInFlight(message: string): void {
    for (const call of this.inFlight.values()) {
      call.finish({ code: "not_setup", message });
    }
    this.inFlight.clear();
  }

  private tearDown(): void {
    this.generation += 1;
    clearTimeout(this.timer);
    clearTimeout(this.surveyTimer);
    this.source = null;
    this.view.engine?.close();
    if (this.view.engine || this.view.show)
      this.setView({ engine: null, show: null });
  }

  private setView(view: TShellView): void {
    this.view = view;
    for (const listener of this.listeners) listener();
  }

  private send(call: TCall): void {
    let json: string;
    try {
      json = JSON.stringify({
        type: "command",
        id: call.id,
        name: call.name,
        args: call.args,
      });
    } catch (error) {
      // A BigInt or a cycle in the arguments: the call ends here instead of throwing.
      call.finish({ code: "invalid_input", message: String(error) });
      return;
    }
    this.inFlight.set(call.id, call);
    this.view.engine?.send(json);
  }

  private post(message: Record<string, unknown>): void {
    this.view.engine?.send(JSON.stringify(message));
  }

  private handle(json: string): void {
    let message: unknown;
    try {
      message = JSON.parse(json);
    } catch {
      return;
    }
    if (
      typeof message !== "object" ||
      message === null ||
      Array.isArray(message)
    )
      return;
    const record = message as Record<string, unknown>;
    switch (record.type) {
      case "ready":
        this.onReady(record);
        return;
      case "storage.save":
        if (typeof record.value === "string")
          this.options.storage.save(record.value);
        return;
      case "storage.remove":
        this.options.storage.remove();
        return;
      case "memory.save":
        if (typeof record.value === "string") this.memory = record.value;
        return;
      case "http.request":
        this.answerHttp(record);
        return;
      case "command.result":
        this.settle(record);
        return;
      case "survey.show":
        this.show(record);
        return;
      case "survey.close":
        if (record.id === this.view.show?.id) this.endShow("survey.closed");
        return;
      case "log":
        this.log(record);
        return;
      default:
      // `survey.update`: the shell resolves the appearance itself. `event`: React Native has no
      // host events. Anything newer is ignored, as the bridge's add-only rules want.
    }
  }

  private onReady(message: Record<string, unknown>): void {
    if (this.state !== "loading") return;
    clearTimeout(this.timer);
    const version =
      typeof message.coreVersion === "string" ? message.coreVersion : "unknown";
    const source = this.source;
    const kind = source?.kind ?? "unknown";
    if (message.protocol !== PROTOCOL) {
      this.post({ type: "stop" });
      this.copyFailed(
        `Refused SDK Core ${version} (${kind}): protocol ${String(message.protocol)}, this shell speaks ${PROTOCOL.toString()}`,
      );
      return;
    }
    this.state = "ready";
    this.logger.info(
      `SDK Core ${version} (${kind}), protocol ${PROTOCOL.toString()}`,
    );
    if (source) this.options.loader.didStart(source);
    const setupWaits = this.waiting.some((call) => call.name === "setup");
    const replay: [string, unknown][] = [];
    if (this.setUpAgain && this.acceptedSetup !== undefined && !setupWaits) {
      replay.push(["setup", this.acceptedSetup]);
    }
    this.setUpAgain = false;
    for (const { name, args } of this.resend) replay.push([name, args]);
    this.resend = [];
    for (const [name, args] of replay) {
      this.nextId += 1;
      this.send({
        id: `call-${this.nextId.toString()}`,
        name,
        args,
        finish: () => undefined,
      });
    }
    // SDK Core answers `not_setup` to anything sent before its setup, and calls made while no
    // `<Formbricks />` was mounted wait ahead of the next mount's setup.
    const waiting = this.waiting.splice(0);
    for (const call of waiting) if (call.name === "setup") this.send(call);
    for (const call of waiting) if (call.name !== "setup") this.send(call);
  }

  private answerHttp(request: Record<string, unknown>): void {
    const generation = this.generation;
    void answerHttpRequest(request, {
      appUrl: this.runAppUrl,
      fetch: this.options.fetch,
      warn: (message) => {
        this.logger.warn(message);
      },
    }).then((response) => {
      if (generation === this.generation) this.post(response);
    });
  }

  private settle(message: Record<string, unknown>): void {
    const call =
      typeof message.id === "string"
        ? this.inFlight.get(message.id)
        : undefined;
    if (!call) return;
    this.inFlight.delete(call.id);
    if (message.ok === true) {
      call.finish({ code: null, message: "" });
      return;
    }
    const error = (message.error ?? {}) as {
      code?: unknown;
      message?: unknown;
    };
    call.finish({
      code: typeof error.code === "string" ? error.code : "unknown",
      message:
        typeof error.message === "string"
          ? error.message
          : "SDK Core sent no message",
    });
  }

  private show(message: Record<string, unknown>): void {
    const { id, props } = message;
    if (typeof id !== "string") return;
    let failure: string | undefined;
    if (this.view.show) {
      failure = "busy";
    } else if (typeof props !== "object" || props === null) {
      failure = "survey.show carried no props";
    } else if (
      originOf((props as { appUrl?: string }).appUrl) === null ||
      originOf((props as { appUrl?: string }).appUrl) !==
        originOf(this.runAppUrl)
    ) {
      // The page loads the renderer from this appUrl, so it must stay on the app URL's origin.
      failure = "the survey's appUrl is not on the app URL's origin";
    }
    if (failure) {
      this.post({ type: "survey.failed", id, reason: failure });
      return;
    }
    const show: TSurveyShow = {
      id,
      props: props as Record<string, unknown>,
      generation: this.generation,
    };
    this.setView({ engine: this.view.engine, show });
    clearTimeout(this.surveyTimer);
    this.surveyTimer = setTimeout(() => {
      if (this.view.show === show)
        this.endShow("survey.failed", "the survey did not render within 15 s");
    }, SURVEY_RENDER_TIMEOUT_MS);
  }

  private endShow(type: string, reason?: string): void {
    const show = this.view.show;
    if (!show) return;
    clearTimeout(this.surveyTimer);
    this.setView({ engine: this.view.engine, show: null });
    this.post({ type, id: show.id, reason });
  }

  private log(message: Record<string, unknown>): void {
    if (typeof message.message !== "string") return;
    switch (message.level) {
      case "error":
        this.logger.error(message.message);
        return;
      case "warn":
        this.logger.warn(message.message);
        return;
      case "info":
        this.logger.info(message.message);
        return;
      default:
        this.logger.debug(message.message);
    }
  }
}
