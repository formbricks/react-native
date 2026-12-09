import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  type TEmbeddedDataInput,
  toEmbeddedDataChanges,
} from "@/lib/survey/embedded-data";

const { mockLogger } = vi.hoisted(() => ({
  mockLogger: { error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/common/logger", () => ({
  Logger: { getInstance: vi.fn(() => mockLogger) },
}));

describe("toEmbeddedDataChanges", () => {
  beforeEach(() => {
    mockLogger.error.mockClear();
  });

  test("passes values on as JSON: a Date as ISO 8601, null kept, undefined skipped", () => {
    expect(
      toEmbeddedDataChanges({
        plan: "pro",
        seats: 4,
        isTrial: true,
        at: new Date("2026-08-20T10:00:00.000Z"),
        gone: null,
        skipped: undefined,
      }),
    ).toEqual({
      plan: "pro",
      seats: 4,
      isTrial: true,
      at: "2026-08-20T10:00:00.000Z",
      gone: null,
    });
    expect(mockLogger.error).not.toHaveBeenCalled();
  });

  test("skips an invalid Date and logs it, keeping the valid keys", () => {
    expect(
      toEmbeddedDataChanges({
        good: new Date("2026-08-20T10:00:00.000Z"),
        bad: new Date("nope"),
      }),
    ).toEqual({ good: "2026-08-20T10:00:00.000Z" });
    expect(mockLogger.error).toHaveBeenCalledWith(
      'setEmbeddedData: "bad" is an invalid Date — the key was skipped',
    );
  });

  test.each([
    ["null", null],
    ["undefined", undefined],
    ["string", "plan"],
    ["object", ["a", "b"]],
  ])("refuses a non-object argument (%s) without throwing", (kind, input) => {
    expect(
      toEmbeddedDataChanges(input as unknown as TEmbeddedDataInput),
    ).toEqual({});
    expect(mockLogger.error).toHaveBeenCalledWith(
      `setEmbeddedData: expected an object, got ${kind} — nothing was set`,
    );
  });

  test("keeps a __proto__ key as data, not swallowed by the prototype", () => {
    const changes = toEmbeddedDataChanges(
      JSON.parse('{"__proto__": "value"}') as TEmbeddedDataInput,
    );

    expect(Object.getOwnPropertyDescriptor(changes, "__proto__")?.value).toBe(
      "value",
    );
  });
});
