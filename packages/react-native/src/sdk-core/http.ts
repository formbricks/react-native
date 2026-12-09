const DEFAULT_PORTS: Record<string, string> = { http: "80", https: "443" };
const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * `scheme://host:port` of an http(s) URL, lower-cased with the default port filled in; null for
 * anything else. Parsed as a string: React Native's own `URL` (outside Expo) has no setters and
 * gets some parts wrong.
 */
export const originOf = (url: string | undefined): string | null => {
  // A browser or OkHttp reads `\` as `/`, so the host would differ from the one matched below.
  if (url === undefined || /[\\\s]/.test(url)) return null;
  const match =
    /^(https?):\/\/(?:[^/?#@]*@)?([^/?#:]+)(?::(\d+))?(?:[/?#]|$)/i.exec(url);
  if (!match) return null;
  const scheme = match[1].toLowerCase();
  return `${scheme}://${match[2].toLowerCase()}:${match[3] ?? DEFAULT_PORTS[scheme]}`;
};

interface THttpOptions {
  appUrl: string | undefined;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  warn: (message: string) => void;
}

const stringHeaders = (raw: unknown): Record<string, string> => {
  const headers: Record<string, string> = {};
  if (typeof raw === "object" && raw !== null) {
    for (const [key, value] of Object.entries(raw)) {
      if (typeof value === "string") headers[key] = value;
    }
  }
  return headers;
};

/**
 * Answers SDK Core's `http.request` with the `http.response` to send back. Only `appUrl`'s origin
 * is answered; anything else gets `error: "network"` and a warning. React Native's `fetch` follows
 * redirects on its own and ignores `redirect`, so a redirect to another origin is still requested;
 * only its answer is refused. Bodies are never logged. The request is aborted after SDK Core's
 * `timeoutMs`, when SDK Core has stopped waiting for it.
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
  const headers = stringHeaders(request.headers);
  const controller = new AbortController();
  const init: RequestInit = { method, headers, signal: controller.signal };
  if (method === "POST" && typeof request.body === "string") {
    init.body = request.body;
  }
  const timeoutMs =
    typeof request.timeoutMs === "number" && request.timeoutMs > 0
      ? request.timeoutMs
      : DEFAULT_TIMEOUT_MS;
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);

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
  } finally {
    clearTimeout(timer);
  }
};
