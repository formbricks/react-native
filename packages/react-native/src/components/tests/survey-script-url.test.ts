import { afterEach, describe, expect, test, vi } from "vitest";
import { getSurveyScriptUrl } from "@/components/utils/survey-script-url";

describe("getSurveyScriptUrl()", () => {
  test("returns null when appUrl is missing", () => {
    expect(getSurveyScriptUrl()).toBeNull();
  });

  test("builds the script URL from a root-hosted appUrl", () => {
    expect(getSurveyScriptUrl("https://app.formbricks.com")).toBe(
      "https://app.formbricks.com/js/surveys.umd.cjs",
    );
  });

  test("preserves a path-based deployment without a trailing slash", () => {
    expect(getSurveyScriptUrl("https://host/formbricks")).toBe(
      "https://host/formbricks/js/surveys.umd.cjs",
    );
  });

  test("preserves a path-based deployment with a trailing slash", () => {
    expect(getSurveyScriptUrl("https://host/formbricks/")).toBe(
      "https://host/formbricks/js/surveys.umd.cjs",
    );
  });

  test("drops query and hash components from the script URL", () => {
    expect(getSurveyScriptUrl("https://host/formbricks?foo=bar#section")).toBe(
      "https://host/formbricks/js/surveys.umd.cjs",
    );
  });

  test("returns null for non-http protocols", () => {
    expect(getSurveyScriptUrl("file:///tmp/formbricks")).toBeNull();
  });

  test("returns null for invalid URLs", () => {
    expect(getSurveyScriptUrl("not-a-url")).toBeNull();
  });

  describe("outside Expo, where React Native's own URL has no setters", () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    /** Like react-native/Libraries/Blob/URL.js: getters only, so `url.pathname = …` throws. */
    class GetterOnlyUrl {
      constructor(private readonly url: string) {}
      get pathname(): string {
        return /https?:\/\/[^/]+(\/[^?#]*)?/.exec(this.url)?.[1] ?? "/";
      }
      toString(): string {
        return this.url;
      }
    }

    test("still builds the script URL", () => {
      vi.stubGlobal("URL", GetterOnlyUrl);

      expect(getSurveyScriptUrl("https://host/formbricks?x=1#y")).toBe(
        "https://host/formbricks/js/surveys.umd.cjs",
      );
    });
  });
});
