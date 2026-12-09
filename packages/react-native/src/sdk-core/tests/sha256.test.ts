import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { sha256Hex } from "@/sdk-core/sha256";
import bundledCode from "../../../assets/sdk-core/mobile.umd.cjs?raw";

const nodeSha256 = (text: string): string =>
  createHash("sha256").update(text, "utf8").digest("hex");

describe("sha256Hex()", () => {
  test("matches the published test vectors", () => {
    expect(sha256Hex("")).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(
      sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
    ).toBe("248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");
  });

  test("hashes the UTF-8 bytes of any text, at every padding boundary", () => {
    const samples = ["ü", "€", "😀", " ", "\ud800 lone surrogate"];
    for (let length = 0; length < 200; length += 1) {
      samples.push(randomBytes(length).toString("latin1"));
      samples.push("é😀".repeat(length));
    }
    for (const text of samples) expect(sha256Hex(text)).toBe(nodeSha256(text));
  });

  test("gives the bundled copy the sha256 it was published with", () => {
    const build = JSON.parse(
      readFileSync(
        resolve(__dirname, "../../../assets/sdk-core/mobile-build.json"),
        "utf8",
      ),
    ) as { sha256: string };

    expect(sha256Hex(bundledCode)).toBe(build.sha256);
  });
});
