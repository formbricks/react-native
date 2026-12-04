import { beforeEach, describe, expect, test, vi } from "vitest";
import { EmbeddedDataStore } from "@/lib/survey/embedded-data";

const { mockLogger } = vi.hoisted(() => ({
  mockLogger: { error: vi.fn(), debug: vi.fn() },
}));

// The guards log errors and the success trace logs at debug; mocked so refused inputs don't spray
// the test output, and a stable instance lets the trace tests below assert on what was written.
vi.mock("@/lib/common/logger", () => ({
  Logger: { getInstance: vi.fn(() => mockLogger) },
}));

type TSetInput = Parameters<EmbeddedDataStore["setEmbeddedData"]>[0];

describe("EmbeddedDataStore", () => {
  let store: EmbeddedDataStore;

  beforeEach(() => {
    store = EmbeddedDataStore.getInstance();
    store.clearEmbeddedData();
  });

  test("merges instead of replacing: setting one key keeps the others", () => {
    store.setEmbeddedData({ plan: "pro", screen: "product" });
    store.setEmbeddedData({ screen: "checkout" });

    expect(store.getSnapshot()).toEqual({ plan: "pro", screen: "checkout" });
  });

  test("null drops the key", () => {
    store.setEmbeddedData({ plan: "pro", screen: "product" });
    store.setEmbeddedData({ screen: null });

    expect(store.getSnapshot()).toEqual({ plan: "pro" });
  });

  // One keystroke away from `null` and the opposite behavior: a host that builds the object from
  // its own state passes every field unconditionally, so a key absent on the current screen
  // arrives as `undefined` and must not clear what a previous screen set.
  test("undefined is a no-op — does not set, does not drop", () => {
    store.setEmbeddedData({ plan: "pro" });
    store.setEmbeddedData({ plan: undefined, screen: undefined });

    expect(store.getSnapshot()).toEqual({ plan: "pro" });
  });

  test("clearEmbeddedData(key) removes one key, clearEmbeddedData() removes everything", () => {
    store.setEmbeddedData({ plan: "pro", screen: "product", seats: 4 });

    store.clearEmbeddedData("screen");
    expect(store.getSnapshot()).toEqual({ plan: "pro", seats: 4 });

    store.clearEmbeddedData();
    expect(store.getSnapshot()).toEqual({});
  });

  test("last write wins per key", () => {
    store.setEmbeddedData({ plan: "free" });
    store.setEmbeddedData({ plan: "pro" });

    expect(store.getSnapshot()).toEqual({ plan: "pro" });
  });

  test("snapshot is a detached copy: later writes do not reach an earlier snapshot", () => {
    // The freeze that "a value set after a survey is displayed does not change that response"
    // rests on — `SurveyWebView` holds exactly this object for the life of the survey.
    store.setEmbeddedData({ plan: "pro" });
    const snapshot = store.getSnapshot();

    store.setEmbeddedData({ plan: "enterprise", extra: "later" });

    expect(snapshot).toEqual({ plan: "pro" });
  });

  test("booleans survive and dates serialize to ISO 8601, which the ingest contract accepts", () => {
    store.setEmbeddedData({
      isTrial: true,
      signedUpAt: new Date("2026-08-20T10:00:00.000Z"),
    });

    expect(store.getSnapshot()).toEqual({
      isTrial: true,
      signedUpAt: "2026-08-20T10:00:00.000Z",
    });
  });

  test("an invalid Date is refused rather than costing the survey", () => {
    // THE guard: `toISOString()` throws a RangeError on an invalid Date, and `getSnapshot` runs
    // inside the effect that displays the survey — so storing one would mean no survey at all,
    // not a missing field.
    store.setEmbeddedData({ plan: "pro" });

    store.setEmbeddedData({ signedUpAt: new Date("not a date") });

    expect(store.getSnapshot()).toEqual({ plan: "pro" });
    expect(() => store.getSnapshot()).not.toThrow();
  });

  test("a valid Date alongside an invalid one still lands", () => {
    store.setEmbeddedData({
      good: new Date("2026-08-20T10:00:00.000Z"),
      bad: new Date(Number.NaN),
    });

    expect(store.getSnapshot()).toEqual({ good: "2026-08-20T10:00:00.000Z" });
  });

  test("a __proto__ key is stored as data, not swallowed by the prototype", () => {
    store.setEmbeddedData({ ["__proto__"]: "value" });

    const snapshot = store.getSnapshot();
    // Read through the descriptor rather than the dot: it proves the key landed as an own DATA
    // property, which `snapshot.__proto__` cannot distinguish from the inherited accessor.
    expect(Object.getOwnPropertyDescriptor(snapshot, "__proto__")?.value).toBe(
      "value",
    );
    expect(Object.keys({})).toEqual([]);
  });

  test("makes no network calls — it is a synchronous memory write", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    store.setEmbeddedData({ plan: "pro", secret: "value" });
    store.clearEmbeddedData("secret");
    store.getSnapshot();
    store.clearEmbeddedData();

    expect(fetchMock).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});

describe("input guards (never fatal)", () => {
  let store: EmbeddedDataStore;

  beforeEach(() => {
    store = EmbeddedDataStore.getInstance();
    store.clearEmbeddedData();
  });

  test("setEmbeddedData(null) and (undefined) do not throw into host code and set nothing", () => {
    store.setEmbeddedData({ plan: "pro" });

    expect(() => {
      store.setEmbeddedData(null as unknown as TSetInput);
      store.setEmbeddedData(undefined as unknown as TSetInput);
    }).not.toThrow();

    expect(store.getSnapshot()).toEqual({ plan: "pro" });
  });

  test("a primitive argument is refused instead of spreading into junk keys", () => {
    store.setEmbeddedData("plan" as unknown as TSetInput);

    expect(store.getSnapshot()).toEqual({});
  });

  test('an array is refused too — typeof [] is "object", but it would spread into numeric junk keys', () => {
    store.setEmbeddedData(["a", "b"] as unknown as TSetInput);

    expect(store.getSnapshot()).toEqual({});
  });

  test("clearEmbeddedData(undefined) is a no-op, NOT a full clear — one keystroke from the no-arg overload", () => {
    store.setEmbeddedData({ plan: "pro", screen: "product" });

    store.clearEmbeddedData(undefined as unknown as string);

    expect(store.getSnapshot()).toEqual({ plan: "pro", screen: "product" });
  });
});

describe("the debug success trace — the bag's only success feedback", () => {
  let store: EmbeddedDataStore;

  beforeEach(() => {
    store = EmbeddedDataStore.getInstance();
    store.clearEmbeddedData();
    mockLogger.debug.mockClear();
  });

  test("a successful set logs the keys it set and what the bag now holds — keys only, never values", () => {
    store.setEmbeddedData({ plan: "pro", hashed_email: "s3cret-hash" });

    expect(mockLogger.debug).toHaveBeenCalledTimes(1);
    const message = mockLogger.debug.mock.calls[0][0] as string;
    expect(message).toContain("set [plan, hashed_email]");
    expect(message).toContain("the bag now holds [plan, hashed_email]");
    // The bag's documented use includes hashed identity fields; values must never reach a log line.
    expect(message).not.toContain("pro");
    expect(message).not.toContain("s3cret-hash");
  });

  test("a null removal shows up in the trace as removed, not set", () => {
    store.setEmbeddedData({ plan: "pro" });
    mockLogger.debug.mockClear();

    store.setEmbeddedData({ plan: null, screen: "product" });

    const message = mockLogger.debug.mock.calls[0][0] as string;
    expect(message).toContain("set [screen]");
    expect(message).toContain("removed [plan]");
    expect(message).toContain("the bag now holds [screen]");
  });

  test("a skipped invalid Date appears in neither list, and its value never reaches the log", () => {
    store.setEmbeddedData({ plan: "pro", signedUpAt: new Date("nope") });

    const message = mockLogger.debug.mock.calls[0][0] as string;
    expect(message).toContain("set [plan]");
    expect(message).not.toContain("signedUpAt");
  });

  test("clearEmbeddedData traces both forms", () => {
    store.setEmbeddedData({ plan: "pro", screen: "product" });
    mockLogger.debug.mockClear();

    store.clearEmbeddedData("plan");
    expect(mockLogger.debug.mock.calls[0][0]).toContain('removed "plan"');

    store.clearEmbeddedData();
    expect(mockLogger.debug.mock.calls[1][0]).toContain(
      "cleared the whole bag (1 keys)",
    );
  });

  test("a refused input logs an error and no success trace", () => {
    mockLogger.error.mockClear();

    store.setEmbeddedData(null as unknown as TSetInput);

    expect(mockLogger.error).toHaveBeenCalledTimes(1);
    expect(mockLogger.debug).not.toHaveBeenCalled();
  });
});

describe("what goes on to SDK Core", () => {
  test("setEmbeddedData returns the accepted changes as JSON values, null for a removal", () => {
    const store = EmbeddedDataStore.getInstance();
    store.clearEmbeddedData();

    const accepted = store.setEmbeddedData({
      plan: "pro",
      at: new Date("2026-08-20T10:00:00.000Z"),
      bad: new Date("nope"),
      gone: null,
      skipped: undefined,
    });

    expect(accepted).toEqual({
      plan: "pro",
      at: "2026-08-20T10:00:00.000Z",
      gone: null,
    });
  });

  test("a refused argument accepts nothing", () => {
    const store = EmbeddedDataStore.getInstance();
    store.clearEmbeddedData();

    expect(
      store.setEmbeddedData(null as unknown as Record<string, string>),
    ).toEqual({});
  });
});
