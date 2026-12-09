import { describe, expect, test, vi } from "vitest";
import { answerHttpRequest, originOf } from "@/sdk-core/http";

const request = (overrides: Record<string, unknown> = {}) => ({
  type: "http.request",
  id: "r1",
  method: "POST",
  url: "https://app.formbricks.com/api/v2/client/ws/user",
  headers: { "content-type": "application/json" },
  body: '{"a":1}',
  timeoutMs: 10_000,
  ...overrides,
});

const response = (
  status: number,
  body: string,
  headers: Record<string, string> = {},
  url = "https://app.formbricks.com/api/v2/client/ws/user",
): Response =>
  ({
    status,
    url,
    headers: new Headers(headers),
    text: () => Promise.resolve(body),
  }) as unknown as Response;

describe("originOf()", () => {
  test("lower-cases the scheme and host and fills in the default port", () => {
    expect(originOf("HTTPS://App.Formbricks.com/x?y")).toBe(
      "https://app.formbricks.com:443",
    );
    expect(originOf("http://127.0.0.1:3000")).toBe("http://127.0.0.1:3000");
    expect(originOf("http://localhost/")).toBe("http://localhost:80");
  });

  test("returns null for anything that is not an http(s) URL", () => {
    expect(originOf("file:///etc/passwd")).toBeNull();
    expect(originOf("not a url")).toBeNull();
    expect(originOf(undefined)).toBeNull();
  });

  test("never mistakes userinfo for the host", () => {
    expect(originOf("https://app.formbricks.com@evil.test/")).toBe(
      "https://evil.test:443",
    );
  });

  test("refuses a backslash or whitespace, which parsers read differently", () => {
    expect(originOf("https://evil.test\\@app.formbricks.com/x")).toBeNull();
    expect(originOf("https://evil.test @app.formbricks.com/x")).toBeNull();
  });
});

describe("answerHttpRequest()", () => {
  test("answers with the status, lower-case headers and the raw body", async () => {
    const fetchFn = vi.fn(() =>
      Promise.resolve(
        response(201, 'raw "text" \u2028 😀', { "X-Conformance": "yes" }),
      ),
    );
    const warn = vi.fn();

    const answer = await answerHttpRequest(request(), {
      appUrl: "https://app.formbricks.com",
      fetch: fetchFn,
      warn,
    });

    expect(answer).toEqual({
      type: "http.response",
      id: "r1",
      status: 201,
      headers: { "x-conformance": "yes" },
      body: 'raw "text" \u2028 😀',
    });
    expect(fetchFn).toHaveBeenCalledWith(
      "https://app.formbricks.com/api/v2/client/ws/user",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: '{"a":1}',
        signal: expect.any(AbortSignal),
      },
    );
    expect(warn).not.toHaveBeenCalled();
  });

  test("passes an error status through instead of failing the call", async () => {
    const answer = await answerHttpRequest(request(), {
      appUrl: "https://app.formbricks.com",
      fetch: () => Promise.resolve(response(404, "missing")),
      warn: vi.fn(),
    });

    expect(answer).toMatchObject({ status: 404, body: "missing" });
  });

  test("refuses another origin without calling it, and warns", async () => {
    const fetchFn = vi.fn();
    const warn = vi.fn();

    const answer = await answerHttpRequest(
      request({ url: "http://localhost:3000/conformance/echo" }),
      { appUrl: "http://127.0.0.1:3000", fetch: fetchFn, warn },
    );

    expect(answer).toEqual({
      type: "http.response",
      id: "r1",
      error: "network",
    });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("http://localhost:3000"),
    );
  });

  test("refuses every request before setup named an app URL", async () => {
    const fetchFn = vi.fn();

    const answer = await answerHttpRequest(request(), {
      appUrl: undefined,
      fetch: fetchFn,
      warn: vi.fn(),
    });

    expect(answer).toMatchObject({ error: "network" });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  test("hides an answer that a redirect fetched from another origin", async () => {
    const answer = await answerHttpRequest(request(), {
      appUrl: "https://app.formbricks.com",
      fetch: () =>
        Promise.resolve(response(200, "secret", {}, "https://evil.test/")),
      warn: vi.fn(),
    });

    expect(answer).toMatchObject({ error: "network" });
  });

  test("turns a failed call into a network error and logs no body", async () => {
    const warn = vi.fn();

    const answer = await answerHttpRequest(request({ body: "do-not-log" }), {
      appUrl: "https://app.formbricks.com",
      fetch: () => Promise.reject(new Error("offline")),
      warn,
    });

    expect(answer).toMatchObject({ error: "network" });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).not.toContain("do-not-log");
  });

  test("sends a GET without a body", async () => {
    const fetchFn = vi.fn(() => Promise.resolve(response(200, "{}")));

    await answerHttpRequest(request({ method: "GET", body: undefined }), {
      appUrl: "https://app.formbricks.com",
      fetch: fetchFn,
      warn: vi.fn(),
    });

    expect(fetchFn).toHaveBeenCalledWith(expect.any(String), {
      method: "GET",
      headers: { "content-type": "application/json" },
      signal: expect.any(AbortSignal),
    });
  });

  test("aborts the request once SDK Core's timeout passes", async () => {
    vi.useFakeTimers();
    const fetchFn = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => {
            reject(new Error("aborted"));
          });
        }),
    );
    const warn = vi.fn();

    const answer = answerHttpRequest(request({ timeoutMs: 5000 }), {
      appUrl: "https://app.formbricks.com",
      fetch: fetchFn,
      warn,
    });
    await vi.advanceTimersByTimeAsync(5000);

    await expect(answer).resolves.toMatchObject({ error: "network" });
    vi.useRealTimers();
  });
});
