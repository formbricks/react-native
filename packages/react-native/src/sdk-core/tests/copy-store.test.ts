import { describe, expect, test } from "vitest";
import { normalizedAppUrl } from "@/sdk-core/copy-store";

describe("normalizedAppUrl", () => {
  test("drops trailing slashes only", () => {
    expect(normalizedAppUrl("https://x.test")).toBe("https://x.test");
    expect(normalizedAppUrl("https://x.test/")).toBe("https://x.test");
    expect(normalizedAppUrl("https://x.test/app///")).toBe(
      "https://x.test/app",
    );
    expect(normalizedAppUrl("///")).toBe("");
  });

  test("stays fast on a long run of slashes that isn't at the end", () => {
    const url = `https://x.test${"/".repeat(50_000)}a`;
    const start = Date.now();
    expect(normalizedAppUrl(url)).toBe(url);
    expect(Date.now() - start).toBeLessThan(100);
  });
});
