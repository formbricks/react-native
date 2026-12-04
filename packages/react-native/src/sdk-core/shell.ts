import { Logger } from "@/lib/common/logger";
import { answerHttpRequest, originOf } from "@/sdk-core/http";
import type { SdkCoreStorage } from "@/sdk-core/storage";

/** The protocol this shell speaks: SDK Core's major version. It runs only copies of it. */
export const PROTOCOL = 1;
const QUEUE_LIMIT = 100;

/** How SDK Core answered a call: `code` is null when it finished. */
export interface TAnswer {
  code: string | null;
  message: string;
}

/** What an engine reports back. */
export interface TEngineListener {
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
  source: { code: string };
  makeEngine: () => TSdkCoreEngine;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  storage: SdkCoreStorage;
  sdkVersion: string;
  /** Commands every new copy gets first, for what SDK Core keeps only in memory. */
  replay?: () => [string, unknown][];
  timeoutMs?: number;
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
 * mounted `<Formbricks />` hosts, and the shell does only what SDK Core asks: save a string, make
 * an HTTP call to the app URL's origin, show a survey and write a log line.
 *
 * - Each mount starts SDK Core afresh from the saved string; unmounting sends `stop`. Calls wait for
 *   `ready`, up to 100 (the oldest is dropped with a warning).
 * - A copy that throws during start, sends no `ready` within 10 s, speaks another protocol or whose
 *   engine fails breaks the shell: one error is logged, every call ends as `not_setup`, no survey
 *   shows, and the next `setup` tries again.
 */
export class SdkCoreShell {
  /** The app URL `setup` was given: HTTP calls and the renderer are allowed on its origin only. */
  appUrl: string | undefined;

  private state: TState = "idle";
  private readonly hosts: object[] = [];
  private view: TShellView = { engine: null, show: null };
  private readonly listeners = new Set<() => void>();
  // Bumped whenever an engine starts or goes away, so anything late from an earlier one is dropped.
  private generation = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private nextId = 0;
  private readonly waiting: TCall[] = [];
  private readonly inFlight = new Map<string, TCall>();
  private readonly logger = Logger.getInstance();

  constructor(private readonly options: TShellOptions) {}

  getView = (): TShellView => this.view;

  isReady(): boolean {
    return this.state === "ready";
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
    this.tearDown();
    this.state = "idle";
    for (const call of this.inFlight.values()) {
      call.finish({
        code: "not_setup",
        message: "The Formbricks component unmounted",
      });
    }
    this.inFlight.clear();
    if (this.hosts.length > 0) this.load();
  }

  /** Sends a command; resolves with SDK Core's answer once it has really finished. */
  call(name: string, args: unknown = {}): Promise<TAnswer> {
    return new Promise((resolve) => {
      this.nextId += 1;
      const call: TCall = {
        id: `call-${this.nextId.toString()}`,
        name,
        args,
        finish: resolve,
      };
      if (name === "setup" && this.state === "broken") this.load();
      if (this.state === "broken") {
        resolve({ code: "not_setup", message: "SDK Core didn't load" });
      } else if (this.state === "ready") {
        this.send(call);
      } else {
        this.waiting.push(call);
        if (this.waiting.length > QUEUE_LIMIT) {
          const dropped = this.waiting.shift();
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

  /** What the survey page did for `show`. Exactly one `survey.closed` or `survey.failed` ends it. */
  reportSurvey(
    show: TSurveyShow,
    type: string,
    extra: { responseId?: string; reason?: string } = {},
  ): void {
    if (show.generation !== this.generation) return;
    const isOpen = this.view.show === show;
    if (type === "survey.closed" || type === "survey.failed") {
      if (isOpen) this.endShow(type, extra.reason);
    } else if (isOpen || type === "survey.finished") {
      // `finished` may come just after the close; SDK Core still counts it.
      this.post({ type, id: show.id, responseId: extra.responseId });
    }
  }

  // Only ever called with a component mounted: `broken` needs one, and unmounting ends it.
  private load(): void {
    this.tearDown();
    this.state = "loading";
    const generation = this.generation;
    const engine = this.options.makeEngine();
    this.setView({ engine, show: null });
    const ifCurrent = (task: () => void): void => {
      if (generation === this.generation) task();
    };
    this.timer = setTimeout(() => {
      ifCurrent(() => {
        this.post({ type: "stop" });
        this.breakDown(
          `SDK Core sent no ready within ${this.timeoutSeconds()} s`,
        );
      });
    }, this.options.timeoutMs ?? 10_000);
    engine.start(this.options.source.code, {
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
            this.breakDown(`SDK Core threw during start: ${message}`);
          } else {
            this.logger.error(`SDK Core threw: ${message}`);
          }
        });
      },
      onFailure: (reason) => {
        ifCurrent(() => {
          this.breakDown(`SDK Core stopped: ${reason}`);
        });
      },
    });
  }

  private timeoutSeconds(): string {
    return ((this.options.timeoutMs ?? 10_000) / 1000).toString();
  }

  private startMessage(saved: string | null): Record<string, unknown> {
    // Pinned by SDK Core's fixture `shell-starts/react-native-3.4.0.json`: SDK Core never sends a
    // message a shell didn't list in `features`.
    return {
      type: "start",
      protocol: PROTOCOL,
      features: [],
      platform: "react-native",
      sdkVersion: this.options.sdkVersion,
      saved,
      logLevel: this.logger.getLogLevel() === "debug" ? "debug" : "error",
      debug: false,
    };
  }

  private breakDown(reason: string): void {
    this.logger.error(`${reason}. Surveys stay off until the next setup.`);
    this.tearDown();
    this.state = "broken";
    for (const call of [...this.waiting, ...this.inFlight.values()]) {
      call.finish({ code: "not_setup", message: reason });
    }
    this.waiting.length = 0;
    this.inFlight.clear();
  }

  private tearDown(): void {
    this.generation += 1;
    clearTimeout(this.timer);
    this.view.engine?.close();
    if (this.view.engine || this.view.show)
      this.setView({ engine: null, show: null });
  }

  private setView(view: TShellView): void {
    this.view = view;
    for (const listener of this.listeners) listener();
  }

  private send(call: TCall): void {
    this.inFlight.set(call.id, call);
    this.post({
      type: "command",
      id: call.id,
      name: call.name,
      args: call.args,
    });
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
    if (message.protocol !== PROTOCOL) {
      this.post({ type: "stop" });
      this.breakDown(
        `Refused SDK Core ${version} (bundled): protocol ${String(message.protocol)}, this shell speaks ${PROTOCOL.toString()}`,
      );
      return;
    }
    this.state = "ready";
    this.logger.info(
      `SDK Core ${version} (bundled), protocol ${PROTOCOL.toString()}`,
    );
    for (const [name, args] of this.options.replay?.() ?? []) {
      this.nextId += 1;
      this.send({
        id: `call-${this.nextId.toString()}`,
        name,
        args,
        finish: () => undefined,
      });
    }
    for (const call of this.waiting.splice(0)) this.send(call);
  }

  private answerHttp(request: Record<string, unknown>): void {
    const generation = this.generation;
    void answerHttpRequest(request, {
      appUrl: this.appUrl,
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
      originOf((props as { appUrl?: string }).appUrl) !== originOf(this.appUrl)
    ) {
      // The page loads the renderer from this appUrl, so it must stay on the app URL's origin.
      failure = "the survey's appUrl is not on the app URL's origin";
    }
    if (failure) {
      this.post({ type: "survey.failed", id, reason: failure });
      return;
    }
    this.setView({
      engine: this.view.engine,
      show: {
        id,
        props: props as Record<string, unknown>,
        generation: this.generation,
      },
    });
  }

  private endShow(type: string, reason?: string): void {
    const show = this.view.show;
    if (!show) return;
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
