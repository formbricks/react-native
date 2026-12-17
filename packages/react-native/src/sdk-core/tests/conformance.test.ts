import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createContext, runInContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Logger } from "@/lib/common/logger";
import {
  SdkCoreShell,
  type TAnswer,
  type TEngineListener,
  type TSdkCoreEngine,
} from "@/sdk-core/shell";
import { copyOf, fakeLoader, fakeStorage } from "@/sdk-core/tests/fakes";

/**
 * SDK Core's conformance script (assets/sdk-core/conformance.umd.cjs, from the monorepo's
 * packages/sdk-core) against this shell, following the runs in its README. The engine here is a
 * bare Node `vm` context with only the two timers; the device run in apps/playground does the same
 * in the real hidden WebView.
 */

const CONFORMANCE = readFileSync(
  resolve(__dirname, "../../../assets/sdk-core/conformance.umd.cjs"),
  "utf8",
);
const APP_URL = "http://127.0.0.1:3000";
const OTHER_ORIGIN = "http://localhost:3000";
const PREFIX = "[formbricks-conformance] ";

/** SDK Core in a bare engine: the JS language plus `setTimeout` and `clearTimeout`. */
class VmEngine implements TSdkCoreEngine {
  private core: { receive: (json: string) => void } | null = null;
  private closed = false;

  start(code: string, listener: TEngineListener): void {
    const scope = createContext({
      setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
      clearTimeout: (id: ReturnType<typeof setTimeout>) => {
        clearTimeout(id);
      },
    });
    // V8 puts its own `console` in every context; a bare engine has none.
    runInContext("delete globalThis.console", scope);
    listener.onCodeWillRun();
    runInContext(code, scope);
    const api = runInContext("formbricksSdkCore", scope) as {
      createSdkCore: (host: { send: (json: string) => void }) => {
        receive: (json: string) => void;
      };
    };
    this.core = api.createSdkCore({
      send: (json) => {
        if (!this.closed) listener.onMessage(json);
      },
    });
    setTimeout(() => {
      listener.onStarted();
    }, 0);
  }

  // Like `injectJavaScript`, a message arrives on a later turn.
  send(json: string): void {
    setTimeout(() => {
      if (!this.closed) this.core?.receive(json);
    }, 0);
  }

  close(): void {
    this.closed = true;
  }
}

/** The harness's test server as a stub transport; it answers both origins. */
const server = (url: string, init: RequestInit): Promise<Response> => {
  const path = url.replace(/^https?:\/\/[^/]+/, "");
  const headers = new Headers(init.headers as Record<string, string>);
  if (path === "/conformance/config") {
    return Promise.resolve(
      new Response(JSON.stringify({ otherOrigin: OTHER_ORIGIN }), {
        status: 200,
      }),
    );
  }
  if (path === "/conformance/echo" && init.method === "POST") {
    return Promise.resolve(
      new Response(init.body as string, {
        status: 201,
        headers: { "X-Conformance": headers.get("x-conformance") ?? "" },
      }),
    );
  }
  return Promise.resolve(new Response("", { status: 404 }));
};

interface TRecord {
  kind: string;
  run?: string;
  check?: string;
  ok?: boolean;
  message?: string;
}

describe("the conformance script", () => {
  const records: TRecord[] = [];

  beforeEach(() => {
    vi.useFakeTimers();
    Logger.getInstance().resetInstance();
    const logger = Logger.getInstance();
    const collect = (line: string): void => {
      if (line.startsWith(PREFIX)) {
        records.push(JSON.parse(line.slice(PREFIX.length)) as TRecord);
      }
    };
    vi.spyOn(logger, "info").mockImplementation(collect);
    vi.spyOn(logger, "error").mockImplementation(collect);
    vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    vi.spyOn(logger, "debug").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  test("passes every check in a bare engine", async () => {
    const storage = fakeStorage();
    const shell = new SdkCoreShell({
      loader: fakeLoader(copyOf(CONFORMANCE)),
      makeEngine: () => new VmEngine(),
      fetch: server,
      storage,
      sdkVersion: "3.4.0",
    });
    shell.appUrl = APP_URL;
    const host = {};

    const advanceUntil = async (done: () => boolean): Promise<void> => {
      for (let ms = 0; !done() && ms < 120_000; ms += 50) {
        await vi.advanceTimersByTimeAsync(50);
      }
    };
    const hasRun = (run: string): boolean =>
      records.some((r) => r.kind === "run" && r.run === run);
    /** A restart: the component mounts again, which sets up again. */
    const restart = async (): Promise<void> => {
      shell.unmount(host);
      await vi.advanceTimersByTimeAsync(1_000);
      void shell.call("setup", { appUrl: APP_URL, workspaceId: "ws" });
      shell.mount(host);
    };
    const track = async (code: string): Promise<TAnswer | null> => {
      let answer: TAnswer | null = null;
      void shell.call("track", { code }).then((result) => {
        answer = result;
      });
      await advanceUntil(() => answer !== null);
      return answer;
    };
    const checks = new Map<string, boolean>();

    // 1. main
    await restart();
    await track("conformance:main");
    // 2. restart, 3. removed
    await restart();
    await track("conformance:restart");
    await restart();
    await track("conformance:removed");
    // 4. clear storage and arm the queue run; 5. 105 calls before ready
    storage.value = null;
    await track("conformance:arm:queue");
    await restart();
    for (let n = 1; n <= 105; n += 1)
      void shell.call("track", { code: `conformance:queue:${n}` });
    await advanceUntil(() => hasRun("queue"));
    // 6, 7. protocol mismatch
    storage.value = null;
    await restart();
    await track("conformance:arm:protocol-mismatch");
    await restart();
    const before = records.length;
    const mismatch = await track("conformance:after-mismatch");
    checks.set(
      "protocol.mismatch",
      mismatch?.code === "not_setup" && records.length === before,
    );
    // 8, 9. never ready
    storage.value = null;
    await restart();
    await track("conformance:arm:never-ready");
    await restart();
    const started = Date.now();
    const answers = await Promise.all([
      track("conformance:never-ready"),
      track("conformance:never-ready"),
      track("conformance:never-ready"),
    ]);
    checks.set(
      "queue.notSetup",
      answers.every((a) => a?.code === "not_setup") &&
        Date.now() - started <= 11_000,
    );

    for (const record of records) {
      if (record.kind === "check" && record.check) {
        checks.set(
          record.check,
          (checks.get(record.check) ?? true) && record.ok === true,
        );
      }
    }
    expect(Object.fromEntries(checks)).toEqual({
      "baseline.timers": true,
      "baseline.globals": true,
      "start.preferredLanguages": true,
      "http.roundTrip": true,
      "http.status": true,
      "http.otherOrigin": true,
      "messages.unknown": true,
      "survey.oneEnd": true,
      "survey.busy": true,
      "storage.order": true,
      "storage.saved": true,
      "storage.removed": true,
      "queue.order": true,
      "protocol.mismatch": true,
      "queue.notSetup": true,
    });
  }, 60_000);
});
