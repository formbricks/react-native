import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import bundledCode from "../../../assets/sdk-core/mobile.umd.cjs?raw";

describe("the bundled SDK Core", () => {
  test("is the committed file, byte for byte, with the sha256 it was published with", () => {
    const build = JSON.parse(
      readFileSync(
        resolve(__dirname, "../../../assets/sdk-core/mobile-build.json"),
        "utf8",
      ),
    ) as { version: string; sha256: string };

    expect(createHash("sha256").update(bundledCode).digest("hex")).toBe(
      build.sha256,
    );
  });
});
