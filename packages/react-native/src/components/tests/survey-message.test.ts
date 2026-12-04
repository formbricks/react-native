import { describe, expect, test } from "vitest";
import { parseSurveyMessage } from "@/components/utils/survey-message";

const parse = (message: unknown) => parseSurveyMessage(JSON.stringify(message));

describe("parseSurveyMessage()", () => {
  test("reads the renderer's lifecycle messages", () => {
    expect(parse({ onSurveyRendered: true })).toEqual({ kind: "rendered" });
    expect(parse({ onDisplayCreated: true })).toEqual({
      kind: "displayCreated",
    });
    expect(parse({ onClose: true })).toEqual({ kind: "close" });
    expect(parse({ onLoadError: true })).toEqual({ kind: "loadError" });
  });

  test("carries the response id when the renderer sends one", () => {
    expect(parse({ onResponseCreated: true, responseId: "r1" })).toEqual({
      kind: "responseCreated",
      responseId: "r1",
    });
    expect(parse({ onFinished: true })).toEqual({
      kind: "finished",
      responseId: undefined,
    });
    expect(parse({ onFinished: true, responseId: 7 })).toEqual({
      kind: "finished",
      responseId: undefined,
    });
  });

  test("reads an external link only with its URL", () => {
    expect(
      parse({
        onOpenExternalURL: true,
        onOpenExternalURLParams: { url: "https://formbricks.com" },
      }),
    ).toEqual({ kind: "openUrl", url: "https://formbricks.com" });
    expect(parse({ onOpenExternalURL: true })).toBeNull();
  });

  test("passes card rects and console lines on", () => {
    expect(parse({ type: "CardRect", data: { x: 1 } })).toEqual({
      kind: "cardRect",
      data: { x: 1 },
    });
    expect(parse({ type: "Console", data: { log: "hi" } })).toEqual({
      kind: "console",
      data: { log: "hi" },
    });
  });

  test("ignores junk", () => {
    expect(parseSurveyMessage("not json")).toBeNull();
    expect(parse(null)).toBeNull();
    expect(parse(["onClose"])).toBeNull();
    expect(parse({ something: true })).toBeNull();
  });
});
