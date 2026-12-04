const DEFAULT_PORTS: Record<string, string> = { http: "80", https: "443" };

/**
 * `scheme://host:port` of an http(s) URL, lower-cased with the default port filled in; null for
 * anything else. Parsed as a string: React Native's own `URL` (outside Expo) has no setters and
 * gets some parts wrong.
 */
export const originOf = (url: string | undefined): string | null => {
  const match =
    /^(https?):\/\/(?:[^/?#@]*@)?([^/?#:]+)(?::(\d+))?(?:[/?#]|$)/i.exec(
      url ?? "",
    );
  if (!match) return null;
  const scheme = match[1].toLowerCase();
  return `${scheme}://${match[2].toLowerCase()}:${match[3] ?? DEFAULT_PORTS[scheme]}`;
};

interface THttpOptions {
  appUrl: string | undefined;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  warn: (message: string) => void;
}

/**
 * Answers SDK Core's `http.request` with the `http.response` to send back. Only `appUrl`'s origin
 * is answered; anything else gets `error: "network"` and a warning. `fetch` follows redirects on
 * its own, so an answer that ended on another origin is refused too. Bodies are never logged, and
 * SDK Core owns the timeout.
 */
export const answerHttpRequest = async (
  request: Record<string, unknown>,
  { appUrl, fetch, warn }: THttpOptions,
): Promise<Record<string, unknown>> => {
  const id = request.id;
  const networkError = { type: "http.response", id, error: "network" };
  const url = typeof request.url === "string" ? request.url : undefined;
  const origin = originOf(url);
  const allowed = originOf(appUrl);
  if (!url || !origin || origin !== allowed) {
    warn(
      `Refused a request to ${origin ?? "an invalid URL"}: only the app URL's origin is answered`,
    );
    return networkError;
  }

  const method = request.method === "POST" ? "POST" : "GET";
  const headers: Record<string, string> = {};
  if (typeof request.headers === "object" && request.headers !== null) {
    for (const [key, value] of Object.entries(request.headers)) {
      if (typeof value === "string") headers[key] = value;
    }
  }
  const init: RequestInit = { method, headers };
  if (method === "POST" && typeof request.body === "string") {
    init.body = request.body;
  }

  try {
    const response = await fetch(url, init);
    if (response.url && originOf(response.url) !== allowed) {
      warn(`${method} ${origin} was redirected to another origin`);
      return networkError;
    }
    const answerHeaders: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      answerHeaders[key.toLowerCase()] = value;
    });
    return {
      type: "http.response",
      id,
      status: response.status,
      headers: answerHeaders,
      body: await response.text(),
    };
  } catch (error) {
    warn(`${method} ${origin} failed: ${String(error)}`);
    return networkError;
  }
};
