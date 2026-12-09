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
import { sdkCore } from "@/sdk-core/sdk-core";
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

  // SDK Core keeps the bag and its rules (merge, clears on logout and on a user switch); the shell
  // only checks the input and sends it on, whether SDK Core runs yet or not.
  describe("Embedded Data", () => {
    test("goes to SDK Core as given, a Date as an ISO string, undefined values skipped", () => {
      setEmbeddedData({
        plan: "pro",
        at: new Date("2026-01-01T00:00:00.000Z"),
        gone: null,
        skipped: undefined,
      });
      setEmbeddedData({ skipped: undefined });
      clearEmbeddedData("plan");
      clearEmbeddedData();

      expect(call.mock.calls).toEqual([
        [
          "setEmbeddedData",
          { data: { plan: "pro", at: "2026-01-01T00:00:00.000Z", gone: null } },
        ],
        ["clearEmbeddedData", { key: "plan" }],
        ["clearEmbeddedData", {}],
      ]);
    });

    test("a key that evaluated to undefined clears nothing, unlike a call with no argument", () => {
      clearEmbeddedData(undefined as unknown as string);

      expect(call).not.toHaveBeenCalled();
      expect(Logger.getInstance().error).toHaveBeenCalledWith(
        "clearEmbeddedData: expected a field name — nothing was cleared (call with no argument to clear everything)",
      );
    });

    test("keeps its place behind a user change and a logout", async () => {
      setEmbeddedData({ plan: "pro" });
      const switched = setUserId("u2");
      setEmbeddedData({ plan: "team" });
      await switched;
      await logout();

      expect(call.mock.calls).toEqual([
        ["setEmbeddedData", { data: { plan: "pro" } }],
        ["setUserId", { userId: "u2" }],
        ["setEmbeddedData", { data: { plan: "team" } }],
        ["logout", {}],
      ]);
    });
  });
});
