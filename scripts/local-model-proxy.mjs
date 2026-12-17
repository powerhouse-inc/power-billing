#!/usr/bin/env node
// A small pass-through for a local model server that a web page cannot call.
//
// A browser lets a page (Billing in Connect) call another address only when
// that server answers with CORS headers naming the page. Desktop apps and
// command-line tools are not bound by this, which is why they can reach a
// server that Billing in the browser cannot. Some local servers have a
// setting for it (Ollama: OLLAMA_ORIGINS, LM Studio: Enable CORS). For one
// that has none, run this in front of it and give Billing this address.
//
// It listens on this machine only (127.0.0.1), forwards everything to the
// model server unchanged, and adds the headers for the page origins you name.
// A page from any other origin is refused.
//
//   node scripts/local-model-proxy.mjs \
//     [--target http://127.0.0.1:8080] [--port 8081] \
//     [--origin http://localhost:6292] [--origin https://your-connect-host]
//
// Then in Billing: Ask the agent, Set-up, your own model, Other,
// address http://127.0.0.1:8081/v1
import http from "node:http";

const args = process.argv.slice(2);
const all = (name) =>
  args.flatMap((value, index) => (value === name ? [args[index + 1]] : []));
const target = new URL(all("--target")[0] ?? "http://127.0.0.1:8080");
const port = Number(all("--port")[0] ?? 8081);
const origins = new Set(
  all("--origin").length ? all("--origin") : ["http://localhost:6292"],
);

function cors(request) {
  const origin = request.headers.origin;
  if (!origin || !origins.has(origin)) return null;
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers":
      request.headers["access-control-request-headers"] ??
      "content-type, authorization",
    "access-control-max-age": "600",
    vary: "Origin",
  };
}

http
  .createServer((request, response) => {
    const allow = cors(request);
    // A page from another origin gets nothing; tools without an Origin
    // header (curl) are passed through as the model server itself would.
    if (request.headers.origin && !allow) {
      response.writeHead(403).end();
      return;
    }
    if (request.method === "OPTIONS") {
      response.writeHead(204, allow ?? {}).end();
      return;
    }
    // Billing asks this to learn which server the pass-through stands in
    // front of, so it can use it without the person retyping the address.
    if (request.url === "/__billing-pass-through") {
      response
        .writeHead(200, { "content-type": "application/json", ...allow })
        .end(JSON.stringify({ target: target.origin }));
      return;
    }
    const upstream = http.request(
      {
        hostname: target.hostname,
        port: target.port,
        path: request.url,
        method: request.method,
        headers: { ...request.headers, host: target.host },
      },
      (answer) => {
        response.writeHead(answer.statusCode ?? 502, {
          ...answer.headers,
          ...allow,
        });
        answer.pipe(response);
      },
    );
    upstream.on("error", () => {
      if (!response.headersSent) response.writeHead(502, allow ?? {});
      response.end();
    });
    response.on("close", () => upstream.destroy());
    request.pipe(upstream);
  })
  .listen(port, "127.0.0.1", () => {
    console.log(
      `local model proxy: http://127.0.0.1:${port} -> ${target.origin}, for ${[...origins].join(", ")}`,
    );
  });
