import { afterEach, expect, it, vi } from "vitest";
import {
  connections,
  keep,
  selected,
  normalizeBaseUrl,
  isLocalEndpoint,
  serverKind,
  parseModelList,
  tryServer,
  ownConnection,
  searchModels,
} from "./connections.js";
import { preferences } from "./openrouter.js";
import { disclosure } from "./ServerCard.js";
afterEach(() => vi.unstubAllGlobals());
const baseUrl = "http://localhost:11434/v1";
const own = { baseUrl, apiKey: "dummy", model: "model-a" };

it("normalizes bases and distinguishes loopback from remote servers", () => {
  expect(normalizeBaseUrl(" localhost:11434/ ")).toBe(baseUrl);
  expect(
    normalizeBaseUrl("example.org/api/v1/chat/completions/?x=1#test"),
  ).toBe("https://example.org/api/v1");
  expect(normalizeBaseUrl("http://user:pass@example.org")).toBe("");
  expect(normalizeBaseUrl("ftp://example.org")).toBe("");
  expect(normalizeBaseUrl("http://")).toBe("");
  expect(normalizeBaseUrl("bad address")).toBe("");
  for (const host of ["localhost", "127.0.0.1", "[::1]", "0.0.0.0"])
    expect(isLocalEndpoint(normalizeBaseUrl(host + ":1234"))).toBe(true);
  expect(serverKind(baseUrl)).toBe("ollama");
  expect(serverKind("http://[::1]:1234/v1")).toBe("lmstudio");
  expect(isLocalEndpoint("https://localhost.example.org")).toBe(false);
  expect(disclosure("https://example.org:8080/v1")).toContain(
    "go to example.org:8080",
  );
});
it("reads and searches model lists", () => {
  expect(
    parseModelList({ data: ["b", { model: "a" }, null, {}] }).map((m) => m.id),
  ).toEqual(["a", "b"]);
  const list = parseModelList({
    models: [{ id: "model-a", name: "Chat" }, "model-b"],
  });
  expect(searchModels(list, "CHAT model")).toEqual([
    { id: "model-a", name: "Chat" },
  ]);
  expect(parseModelList(null)).toEqual([]);
});
it("tries only the models endpoint, distinguishing refusal, missing lists and network failure", async () => {
  const send = vi
    .fn()
    .mockRejectedValueOnce(new Error())
    // No pass-through is running either.
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(Response.json({ data: [] }));
  vi.stubGlobal("fetch", send);
  expect(await tryServer(baseUrl, null)).toEqual({ problem: "unreachable" });
  expect(await tryServer(baseUrl, own.apiKey)).toEqual({ problem: "refused" });
  for (let i = 0; i < 2; i++)
    expect(await tryServer(baseUrl, null)).toEqual({ baseUrl, listed: [] });
  const [url, init] = send.mock.calls[2] as [string, RequestInit];
  expect(url).toBe(baseUrl + "/models");
  expect(init.body).toBeUndefined();
  expect(new Headers(init.headers).has("authorization")).toBe(true);
  expect(init.redirect).toBe("error");
});
it("reaches a local server without CORS through the pass-through, only when it fronts that server", async () => {
  const local = "http://localhost:8080/v1";
  const models = Response.json({ data: [{ id: "qwen" }] });
  const send = vi
    .fn()
    // The server refuses the page; the pass-through fronts the same server.
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce(Response.json({ target: "http://127.0.0.1:8080" }))
    .mockResolvedValueOnce(models)
    // The pass-through fronts another server: it is not used.
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce(Response.json({ target: "http://127.0.0.1:9999" }))
    // A server elsewhere is never retried through it.
    .mockRejectedValueOnce(new Error());
  vi.stubGlobal("fetch", send);
  expect(serverKind(local)).toBe("local");
  expect(await tryServer(local, null)).toEqual({
    baseUrl: "http://127.0.0.1:8081/v1",
    listed: [{ id: "qwen", name: "qwen" }],
    through: local,
  });
  expect(send.mock.calls.map((call) => call[0] as string)).toEqual([
    local + "/models",
    "http://127.0.0.1:8081/__billing-pass-through",
    "http://127.0.0.1:8081/v1/models",
  ]);
  expect(await tryServer(local, null)).toEqual({ problem: "unreachable" });
  expect(await tryServer("https://models.example/v1", null)).toEqual({
    problem: "unreachable",
  });
  expect(send).toHaveBeenCalledTimes(6);
});
it("scopes chat credentials to the exact endpoint and refuses a body containing them", async () => {
  const send = vi.fn().mockResolvedValue(new Response());
  vi.stubGlobal("fetch", send);
  const chat = ownConnection(own);
  if (!chat.fetch) throw new Error("Missing chat transport");
  const url = baseUrl + "/chat/completions";
  const init = { method: "POST", body: "{}" };
  for (const other of [
    url + "?extra",
    baseUrl + "/models",
    "https://elsewhere.example/chat/completions",
  ])
    await expect(chat.fetch(other, init)).rejects.toThrow(
      "Invalid chat request",
    );
  await expect(chat.fetch(url, { body: own.apiKey })).rejects.toThrow(
    "Invalid chat request",
  );
  await chat.fetch(url, init);
  expect(send).toHaveBeenCalledOnce();
  const request = send.mock.calls[0][1] as RequestInit;
  expect(request.body).toBe("{}");
  expect(request.credentials).toBe("omit");
  expect(request.redirect).toBe("error");
  expect(new Headers(request.headers).has("authorization")).toBe(true);
});
it("preserves old OpenRouter preferences, isolates people and bounds the saved list", () => {
  const data = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (id: string) => data.get(id),
      setItem: (id: string, value: string) => data.set(id, value),
    },
  });
  const router = { key: "dummy", model: "old" };
  preferences("legacy").save(router);
  const store = connections("Legacy");
  expect(selected(store.read())?.model).toBe("old");
  store.save(keep(store.read(), own));
  expect(selected(connections("legacy").read())?.model).toBe(own.model);
  expect(connections("another").read().own).toHaveLength(0);
  let state = keep(store.read(), { ...own, model: "new" });
  expect(state.own).toHaveLength(1);
  for (let i = 0; i < 7; i++)
    state = keep(state, { ...own, baseUrl: "https://example.org/" + i });
  store.save({ ...state, active: "openrouter" });
  expect(store.read().own).toHaveLength(5);
  expect(selected(store.read())?.model).toBe("old");
});
