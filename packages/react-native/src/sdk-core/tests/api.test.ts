import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  clearEmbeddedData,
  logout,
  setAppearance,
  setAttribute,
  setAttributes,
  setEmbeddedData,
  setLanguage,
  setUserId,
  track,
} from "@/index";
import { getAppearance, resetAppearance } from "@/lib/common/appearance";
import { Logger } from "@/lib/common/logger";
import { EmbeddedDataStore } from "@/lib/survey/embedded-data";
import {
  replayEmbeddedData,
  sdkCore,
  sdkCoreStorage,
} from "@/sdk-core/sdk-core";
import type { TAnswer } from "@/sdk-core/shell";

// The component pulls in React Native views; these tests only need the methods.
vi.mock("@/components/formbricks", () => ({ Formbricks: () => null }));

const OK: TAnswer = { code: null, message: "" };

describe("the public API", () => {
  let call: ReturnType<typeof vi.spyOn>;
  let globalError: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    call = vi.spyOn(sdkCore, "call").mockResolvedValue(OK);
    globalError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    vi.spyOn(Logger.getInstance(), "debug").mockImplementation(() => undefined);
    vi.spyOn(Logger.getInstance(), "error").mockImplementation(() => undefined);
    EmbeddedDataStore.getInstance().clearEmbeddedData();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("each method sends its command and resolves once SDK Core answered", async () => {
    await track("clicked");
    await setLanguage("de");
    await logout();

    expect(call.mock.calls).toEqual([
      ["track", { code: "clicked" }],
      ["setLanguage", { language: "de" }],
      ["logout", {}],
    ]);
  });

  test("attributes go out as JSON, a Date as an ISO string", async () => {
    await setAttribute("signedUp", new Date("2026-01-02T03:04:05.000Z"));
    await setAttributes({ plan: "pro", seats: 4 });

    expect(call.mock.calls).toEqual([
      [
        "setAttributes",
        { attributes: { signedUp: "2026-01-02T03:04:05.000Z" } },
      ],
      ["setAttributes", { attributes: { plan: "pro", seats: 4 } }],
    ]);
  });

  test("an invalid Date is skipped and logged, never thrown", async () => {
    await expect(
      setAttributes({ plan: "pro", signedUp: new Date("nope") }),
    ).resolves.toBeUndefined();

    expect(call.mock.calls).toEqual([
      ["setAttributes", { attributes: { plan: "pro" } }],
    ]);
    expect(Logger.getInstance().error).toHaveBeenCalledWith(
      expect.stringContaining('"signedUp" is an invalid Date'),
    );
  });

  test("a failed command never rejects, and is only a debug line because SDK Core logs it", async () => {
    call.mockResolvedValueOnce({ code: "network_error", message: "offline" });
    call.mockResolvedValueOnce({
      code: "invalid_input",
      message: "no such code",
    });
    call.mockResolvedValueOnce({ code: "forbidden", message: "no" });
    call.mockResolvedValueOnce({ code: "unsupported", message: "new" });

    await expect(setUserId("u1")).resolves.toBeUndefined();
    await track("nope");
    await setLanguage("de");
    await logout();

    expect(globalError).not.toHaveBeenCalled();
    const failed = vi
      .mocked(Logger.getInstance().debug)
      .mock.calls.filter(([line]) => String(line).includes(" failed: "));
    expect(failed).toEqual([
      [
        `setUserId failed: ${JSON.stringify({ code: "network_error", message: "offline", status: 0 })}`,
      ],
      [
        `track failed: ${JSON.stringify({ code: "invalid_code", message: "no such code" })}`,
      ],
      [
        `setLanguage failed: ${JSON.stringify({ code: "forbidden", message: "no", status: 403 })}`,
      ],
      [
        `logout failed: ${JSON.stringify({ code: "bad_request", message: "new", status: 400 })}`,
      ],
    ]);
  });

  test("a call that throws is logged, never rejected", async () => {
    call.mockRejectedValueOnce(new Error("the WebView is gone"));

    await expect(track("clicked")).resolves.toBeUndefined();

    expect(Logger.getInstance().debug).toHaveBeenCalledWith(
      "track failed: Error: the WebView is gone",
    );
  });

  test("invalid input to anything but track is a missing field", async () => {
    call.mockResolvedValueOnce({ code: "invalid_input", message: "empty" });

    await setUserId("");

    expect(Logger.getInstance().debug).toHaveBeenCalledWith(
      `setUserId failed: ${JSON.stringify({ code: "missing_field", field: "setUserId" })}`,
    );
  });

  test("a call that ran before setup is skipped quietly, as before", async () => {
    call.mockResolvedValueOnce({ code: "not_setup", message: "not set up" });
    call.mockResolvedValueOnce({ code: "dropped", message: "too many" });

    await track("early");
    await track("early");

    expect(globalError).not.toHaveBeenCalled();
    expect(Logger.getInstance().debug).toHaveBeenCalledWith(
      "track skipped: not set up",
    );
  });

  test("setAppearance applies at once and tells SDK Core, an unknown value as light", () => {
    setAppearance("system");
    expect(getAppearance()).toBe("system");
    setAppearance("sepia" as "light");

    expect(call.mock.calls).toEqual([
      ["setAppearance", { appearance: "system" }],
      ["setAppearance", { appearance: "light" }],
    ]);
    resetAppearance();
  });

  describe("Embedded Data", () => {
    test("is kept before SDK Core runs and replayed to each new copy", () => {
      vi.spyOn(sdkCore, "isReady").mockReturnValue(false);

      setEmbeddedData({
        plan: "pro",
        at: new Date("2026-01-01T00:00:00.000Z"),
      });

      expect(call).not.toHaveBeenCalled();
      expect(replayEmbeddedData()).toEqual([
        [
          "setEmbeddedData",
          { data: { plan: "pro", at: "2026-01-01T00:00:00.000Z" } },
        ],
      ]);
    });

    test("an empty bag replays nothing", () => {
      expect(replayEmbeddedData()).toEqual([]);
    });

    test("goes to a running SDK Core at once, changes only", () => {
      vi.spyOn(sdkCore, "isReady").mockReturnValue(true);

      setEmbeddedData({ plan: "pro", gone: null, skipped: undefined });
      clearEmbeddedData("plan");
      clearEmbeddedData();
      clearEmbeddedData(undefined as unknown as string);

      expect(call.mock.calls).toEqual([
        ["setEmbeddedData", { data: { plan: "pro", gone: null } }],
        ["clearEmbeddedData", { key: "plan" }],
        ["clearEmbeddedData", {}],
      ]);
    });

    test("set right after a user change, it survives and reaches SDK Core after the switch", async () => {
      vi.spyOn(sdkCore, "isReady").mockReturnValue(true);
      vi.spyOn(sdkCoreStorage, "isLoaded").mockReturnValue(true);
      vi.spyOn(sdkCoreStorage, "latest").mockReturnValue(
        JSON.stringify({ user: { data: { userId: "u1" } } }),
      );

      setEmbeddedData({ plan: "pro" });
      const switched = setUserId("u2");
      setEmbeddedData({ plan: "team" });
      await switched;

      expect(call.mock.calls).toEqual([
        ["setEmbeddedData", { data: { plan: "pro" } }],
        ["setUserId", { userId: "u2" }],
        ["setEmbeddedData", { data: { plan: "team" } }],
      ]);
      expect(EmbeddedDataStore.getInstance().getSnapshot()).toEqual({
        plan: "team",
      });
    });

    test("is cleared on logout and when another user signs in, as SDK Core clears its own", async () => {
      vi.spyOn(sdkCore, "isReady").mockReturnValue(false);
      vi.spyOn(sdkCoreStorage, "isLoaded").mockReturnValue(true);
      const saved = (userId: string | null) =>
        vi
          .spyOn(sdkCoreStorage, "latest")
          .mockReturnValue(JSON.stringify({ user: { data: { userId } } }));

      setEmbeddedData({ plan: "pro" });
      saved("u1");
      await setUserId("u1");
      expect(EmbeddedDataStore.getInstance().getSnapshot()).toEqual({
        plan: "pro",
      });

      saved(null);
      await setUserId("u2");
      expect(EmbeddedDataStore.getInstance().getSnapshot()).toEqual({
        plan: "pro",
      });

      saved("u2");
      await setUserId("u3");
      expect(EmbeddedDataStore.getInstance().getSnapshot()).toEqual({});

      // SDK Core ignores a user ID over 255 characters and keeps its data, so this copy does too.
      setEmbeddedData({ plan: "pro" });
      await setUserId("x".repeat(256));
      expect(EmbeddedDataStore.getInstance().getSnapshot()).toEqual({
        plan: "pro",
      });

      vi.spyOn(sdkCoreStorage, "latest").mockReturnValue("not json");
      await setUserId("u4");
      await logout();
      expect(EmbeddedDataStore.getInstance().getSnapshot()).toEqual({});
    });

    test("set while a user change waits for SDK Core, it survives and goes after the switch", async () => {
      vi.resetModules();
      const storage = (
        await import("@react-native-async-storage/async-storage")
      ).default;
      const api = await import("@/index");
      const { sdkCore: freshSdkCore } = await import("@/sdk-core/sdk-core");
      const { EmbeddedDataStore: FreshStore } = await import(
        "@/lib/survey/embedded-data"
      );
      const freshCall = vi.spyOn(freshSdkCore, "call").mockResolvedValue(OK);
      vi.spyOn(freshSdkCore, "isReady").mockReturnValue(false);
      vi.spyOn(freshSdkCore, "hasWaitingCalls").mockReturnValue(true);
      vi.mocked(storage.getItem).mockResolvedValue(
        JSON.stringify({ user: { data: { userId: "u1" } } }),
      );

      api.setEmbeddedData({ plan: "pro" });
      const switched = api.setUserId("u2");
      api.setEmbeddedData({ plan: "team" });
      await switched;

      expect(freshCall.mock.calls).toEqual([
        ["setEmbeddedData", { data: { plan: "pro" } }],
        ["setUserId", { userId: "u2" }],
        ["setEmbeddedData", { data: { plan: "team" } }],
      ]);
      expect(FreshStore.getInstance().getSnapshot()).toEqual({ plan: "team" });
    });

    test("on a cold start, a user change still clears it: the saved user is read first", async () => {
      // Fresh modules, so nothing has been read from storage yet.
      const storage = (
        await import("@react-native-async-storage/async-storage")
      ).default;
      const api = await import("@/index");
      const { sdkCore: freshSdkCore } = await import("@/sdk-core/sdk-core");
      const { EmbeddedDataStore: FreshStore } = await import(
        "@/lib/survey/embedded-data"
      );
      vi.spyOn(freshSdkCore, "call").mockResolvedValue(OK);
      vi.spyOn(freshSdkCore, "isReady").mockReturnValue(false);
      vi.mocked(storage.getItem).mockResolvedValue(
        JSON.stringify({ user: { data: { userId: "u1" } } }),
      );

      api.setEmbeddedData({ plan: "pro" });
      await api.setUserId("u2");

      expect(FreshStore.getInstance().getSnapshot()).toEqual({});
    });
  });
});
