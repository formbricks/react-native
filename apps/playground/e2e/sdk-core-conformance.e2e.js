/**
 * SDK Core's conformance script in the SDK's real hidden WebView (the playground's conformance
 * screen, src/sdk-core-conformance.tsx). This file is the script's test server: the app reaches it
 * at http://127.0.0.1:3457 and, as the second origin the shell must refuse, http://localhost:3457.
 * Android reaches the host through `adb reverse`. No Formbricks server is needed.
 */
const http = require("node:http");
const { by, device, element, waitFor } = require("detox");

const PORT = 3457;
const OTHER_ORIGIN = `http://localhost:${PORT}`;

/** What the script's README asks of the server. */
const answer = (request, body, response) => {
  if (request.method === "GET" && request.url === "/conformance/config") {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ otherOrigin: OTHER_ORIGIN }));
  } else if (request.method === "POST" && request.url === "/conformance/echo") {
    response.writeHead(201, {
      "X-Conformance": request.headers["x-conformance"] ?? "",
    });
    response.end(body);
  } else {
    response.writeHead(404);
    response.end();
  }
};

let server;

describe("SDK Core conformance", () => {
  beforeAll(async () => {
    server = http.createServer((request, response) => {
      const chunks = [];
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("end", () => answer(request, Buffer.concat(chunks), response));
    });
    await new Promise((resolve) => server.listen(PORT, resolve));
    await device.launchApp({ newInstance: true, delete: true });
    if (device.getPlatform() === "android") await device.reverseTcpPort(PORT);
    // SDK Core keeps timers busy, so Detox would wait for "idle" forever.
    await device.disableSynchronization();
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it("passes every check in the SDK's hidden WebView", async () => {
    await waitFor(element(by.id("sdk-core-conformance-button")))
      .toBeVisible()
      .whileElement(by.id("playground-scroll"))
      .scroll(300, "down");
    await element(by.id("sdk-core-conformance-button")).tap();

    const result = element(by.id("sdk-core-conformance-result"));
    await waitFor(result).not.toHaveText("running").withTimeout(180_000);
    const { text } = await result.getAttributes();
    const locale = await element(by.id("hermes-intl-locale")).getAttributes();
    console.log(`${text}; ${locale.text}`);
    if (text !== "passed") throw new Error(`SDK Core conformance ${text}`);
  });
});
