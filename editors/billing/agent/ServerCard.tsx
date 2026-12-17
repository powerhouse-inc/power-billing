import { useEffect, useRef, useState } from "react";
import { Button } from "../components/Primitives.js";
import {
  LOCAL_SERVERS,
  hostLabel,
  isLocalEndpoint,
  normalizeBaseUrl,
  serverKind,
  searchModels,
  tryServer,
  type OwnModel,
  type ListedModel,
} from "./connections.js";

function ServerHint({ url }: { url: string }) {
  const kind = serverKind(url);
  return (
    <div className="bl-note">
      Check that the server is running and allow local network access if
      prompted.{" "}
      {kind === "ollama" ? (
        <>
          Restart Ollama with{" "}
          <code>
            OLLAMA_ORIGINS="{new URL(window.location.href).origin}" ollama serve
          </code>
        </>
      ) : kind === "lmstudio" ? (
        "Turn on Enable CORS in LM Studio’s server settings."
      ) : (
        <>
          The server has to accept calls from this page,{" "}
          <code>{new URL(window.location.href).origin}</code>, in its CORS
          settings. A desktop app can reach a server that a web page cannot: the
          browser asks the server for this permission first. For a server on
          this computer without such a setting, run Billing’s pass-through in
          front of it and try again:{" "}
          <code>
            node scripts/local-model-proxy.mjs --target {passThroughTarget(url)}{" "}
            --origin {new URL(window.location.href).origin}
          </code>
        </>
      )}
    </div>
  );
}

/** The server's origin, as the pass-through's `--target` takes it. */
function passThroughTarget(url: string) {
  try {
    return new URL(url).origin;
  } catch {
    return "http://127.0.0.1:8080";
  }
}

export function disclosure(url: string) {
  return isLocalEndpoint(url)
    ? "With a model running locally, your messages and what the agent reads stay on this machine."
    : "Your messages and what the agent reads go to " + hostLabel(url) + ".";
}

export function ServerCard({
  save,
  cancel,
}: {
  save: (item: OwnModel) => void;
  cancel: () => void;
}) {
  const [address, setAddress] = useState<string>(LOCAL_SERVERS[0].baseUrl);
  const field = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [listed, setListed] = useState<ListedModel[]>();
  const [query, setQuery] = useState("");
  const [model, setModel] = useState("");
  // The address the person gave, when Billing reaches it by the pass-through.
  const [through, setThrough] = useState<string>();
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const url = normalizeBaseUrl(address);
  const matches = searchModels(listed ?? [], query);
  function reset() {
    setListed(undefined);
    setError(undefined);
    setQuery("");
    setModel("");
    setThrough(undefined);
  }
  function change(value: string) {
    if (field.current) field.current.value = "";
    setAddress(value);
    reset();
  }
  async function submit() {
    if (busy) return;
    const apiKey = field.current?.value.trim() || null;
    if (listed) {
      if (model.trim() && !(apiKey && model.includes(apiKey)))
        save({ baseUrl: url, apiKey, model: model.trim() });
      else setError("Enter a valid model ID.");
      return;
    }
    setBusy(true);
    const controller = new AbortController();
    pending.current = controller;
    const result = await tryServer(address, apiKey, controller.signal);
    if (controller.signal.aborted) return;
    setBusy(false);
    if ("problem" in result) {
      setError(result.problem);
      return;
    }
    setError(undefined);
    setAddress(result.baseUrl);
    setThrough(result.through);
    setListed(result.listed);
    setModel(result.listed[0]?.id ?? "");
  }
  return (
    <form
      className="ba-key ba-server"
      aria-label="Connect your own model"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <strong>Your own model</strong>
      <div className="ba-key__actions">
        {LOCAL_SERVERS.map((server) => (
          <Button
            type="button"
            key={server.id}
            disabled={busy}
            aria-pressed={address === server.baseUrl}
            onClick={() => change(server.baseUrl)}
          >
            {server.label}
          </Button>
        ))}
        <Button type="button" disabled={busy} onClick={() => change("")}>
          Other
        </Button>
      </div>
      <label className="bl-field">
        Base URL
        <input
          className="ba-input"
          aria-label="Base URL"
          value={address}
          readOnly={busy}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => change(event.target.value)}
        />
      </label>
      <label className="bl-field">
        API key (optional)
        <input
          className="ba-input"
          aria-label="Server API key"
          ref={field}
          type="password"
          autoComplete="off"
          readOnly={busy}
          onChange={reset}
        />
      </label>
      <p className="bl-note">
        Try asks this server for its models. The key goes only to this server
        and is kept in this browser when you connect.
      </p>
      {error && (
        <div role="alert" className="bl-field-error">
          {error === "unreachable"
            ? "The server didn’t answer."
            : error === "refused"
              ? "The server refused access. Check the key."
              : error === "invalid"
                ? "Enter a valid server address."
                : error === "failed"
                  ? "The server couldn’t list its models."
                  : error}
        </div>
      )}
      {error === "unreachable" && <ServerHint url={url} />}
      {listed && (
        <>
          {listed.length > 10 && (
            <label className="bl-field">
              Search models
              <input
                className="ba-input"
                aria-label="Search models"
                type="search"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setModel(
                    searchModels(listed, event.target.value)[0]?.id ?? "",
                  );
                }}
              />
            </label>
          )}
          {listed.length ? (
            <label className="bl-field">
              Model
              <select
                aria-label="Server model"
                value={model}
                onChange={(event) => setModel(event.target.value)}
              >
                {!matches.length && <option value="">No matches</option>}
                {matches.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name === item.id
                      ? item.id
                      : item.name + " · " + item.id}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <label className="bl-field">
              No models listed. Enter a model ID
              <input
                className="ba-input"
                aria-label="Server model ID"
                value={model}
                onChange={(event) => setModel(event.target.value)}
              />
            </label>
          )}
          {through && (
            <p className="ba-key__note">
              {hostLabel(through)} does not accept calls from web pages, so
              Billing reaches it through the pass-through running on this
              computer, {hostLabel(url)}.
            </p>
          )}
          <p className="ba-key__note">{disclosure(url)}</p>
        </>
      )}
      <p className="bl-note">
        Choose a model that supports tool calling to work with invoices.
      </p>
      <div className="ba-key__actions">
        <Button
          type="submit"
          kind="primary"
          disabled={busy || (listed ? !model.trim() : !address.trim())}
        >
          {busy ? "Trying…" : listed ? "Connect" : "Try server"}
        </Button>
        <Button type="button" kind="quiet" onClick={cancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
