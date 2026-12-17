import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { Lock, Info, AlertCircle } from "lucide-react";
import {
  openRouterModels,
  searchModels,
  type ListedModel,
} from "./connections.js";
import { models, testConnection } from "./openrouter.js";
import { Button } from "../components/Primitives.js";

function Choice({
  label,
  checked,
  toggle,
  children,
}: {
  label: string;
  checked: boolean;
  toggle: () => void;
  children: ReactNode;
}) {
  return (
    <div className="ba-key__auto">
      <label className="ba-choice">
        <input
          type="checkbox"
          className="ba-switch"
          role="switch"
          aria-label={label}
          checked={checked}
          onChange={toggle}
        />
        {label}
      </label>
      <p className="ba-reassure">
        <Info />
        {children}
      </p>
    </div>
  );
}
interface Props {
  saved?: { model: string; hint: string };
  save: (key: string) => void;
  setModelId: (model: string) => void;
  removeKey: () => void;
}
const NOT_KEPT = {
  refused: "OpenRouter didn't accept this key. Check it and try again.",
  unreachable:
    "OpenRouter couldn't be reached. Check your connection and try again.",
};
export function OwnKeyCard({ saved, save, setModelId, removeKey }: Props) {
  // OpenRouter's own list of models, loaded when the person changes model.
  const [listed, setListed] = useState<ListedModel[] | "failed">();
  const [query, setQuery] = useState("");
  const listing = useRef<AbortController | null>(null);
  useEffect(() => () => listing.current?.abort(), []);
  const loadModels = () => {
    listing.current?.abort();
    const controller = new AbortController();
    listing.current = controller;
    setListed(undefined);
    openRouterModels(controller.signal).then(
      (found) => {
        if (!controller.signal.aborted)
          setListed(found.length ? found : "failed");
      },
      () => {
        if (!controller.signal.aborted) setListed("failed");
      },
    );
  };
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const [editing, setEditing] = useState<"key" | "model" | "remove">();
  // The key stays in the field alone: a controlled field would copy it into
  // the page's HTML as the input's value attribute.
  const field = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState(false);
  const [model, setModel] = useState("");
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState<string>();
  const keyForm = !saved || editing === "key";

  const close = () => {
    setEditing(undefined);
    if (field.current) field.current.value = "";
    setTyped(false);
    setError(undefined);
  };
  const saveKey = async (event: FormEvent) => {
    event.preventDefault();
    const key = field.current?.value.trim() ?? "";
    if (!key || testing) return;
    setTesting(true);
    setError(undefined);
    try {
      const controller = new AbortController();
      request.current = controller;
      const outcome = await testConnection(key, controller.signal);
      if (controller.signal.aborted) return;
      if (outcome === "accepted") {
        close();
        save(key);
      } else {
        setError(NOT_KEPT[outcome]);
      }
    } finally {
      setTesting(false);
    }
  };
  const matches = Array.isArray(listed) ? searchModels(listed, query) : [];
  // What the list offers: OpenRouter's models, or the usual ones while its
  // list is loading or unavailable. The model in use is always among them
  // until a search leaves it out.
  const modelChoices: ListedModel[] = Array.isArray(listed)
    ? !query.trim() && saved && !matches.some((m) => m.id === saved.model)
      ? [{ id: saved.model, name: saved.model }, ...matches]
      : matches
    : [...new Set([...(saved ? [saved.model] : []), ...models])].map((id) => ({
        id,
        name: id,
      }));
  const chooseModel = (event: FormEvent) => {
    event.preventDefault();
    if (!model.trim() || model.trim() === saved?.model) return;
    setModelId(model.trim());
    close();
  };
  const remove = () => {
    removeKey();
    close();
  };

  return (
    <section className="ba-key" aria-label="Your OpenRouter key">
      <div className="ba-key__head">
        <Lock />
        <span className="ba-key__title">Your OpenRouter key</span>
        {saved ? (
          <span className="ba-tag ba-tag--green">Set</span>
        ) : (
          <span className="ba-tag ba-tag--gray">Not set</span>
        )}
      </div>
      {saved ? (
        <p className="ba-key__set">
          <code>{saved.hint}</code>
          <span>in this browser</span>
          <span className="ba-faint">model {saved.model}</span>
        </p>
      ) : (
        <p className="ba-key__text">
          This server doesn't run the agent for you. With your own key from
          OpenRouter, it runs here in this browser instead.
        </p>
      )}
      {keyForm ? (
        <form
          className="ba-key__form"
          onSubmit={(event) => void saveKey(event)}
        >
          <label className="bl-field">
            <span className="ba-field__label">{saved ? "New key" : "Key"}</span>
            <input
              className={error ? "ba-input is-invalid" : "ba-input"}
              type="password"
              name="openrouter-key"
              aria-label="OpenRouter API key"
              autoComplete="off"
              spellCheck={false}
              placeholder="sk-or-v1-…"
              ref={field}
              readOnly={testing}
              aria-invalid={error ? true : undefined}
              onChange={(event) => setTyped(event.target.value.trim() !== "")}
            />
            {error ? (
              <span className="bl-field-error" role="alert">
                <AlertCircle />
                {error}
              </span>
            ) : (
              <span className="bl-note">
                {saved
                  ? "Your current key stays until this one passes the test."
                  : "Tested with OpenRouter before it is kept. The test spends nothing."}
              </span>
            )}
          </label>
          <div className="ba-key__actions">
            <Button type="submit" kind="primary" disabled={testing || !typed}>
              {testing ? "Testing…" : "Save and test"}
            </Button>
            {saved ? (
              <Button
                type="button"
                kind="quiet"
                disabled={testing}
                onClick={close}
              >
                Cancel
              </Button>
            ) : null}
          </div>
        </form>
      ) : editing === "model" ? (
        <form className="ba-key__form" onSubmit={chooseModel}>
          {Array.isArray(listed) && (
            <label className="bl-field">
              <span className="ba-field__label">Search models</span>
              <input
                className="ba-input"
                type="search"
                aria-label="Search models"
                placeholder="For example: claude, gpt, gemini flash"
                autoComplete="off"
                spellCheck={false}
                value={query}
                onChange={(event) => {
                  const found = searchModels(listed, event.target.value);
                  setQuery(event.target.value);
                  // Keep the choice when it still matches; otherwise the
                  // first match is chosen, as the list shows it.
                  if (!found.some((item) => item.id === model))
                    setModel(found[0]?.id ?? "");
                }}
              />
            </label>
          )}
          <label className="bl-field">
            <span className="ba-field__label">Model</span>
            <select
              aria-label="Model"
              value={model}
              disabled={listed === undefined}
              onChange={(event) => setModel(event.target.value)}
            >
              {modelChoices.length === 0 && (
                <option value="">No model matches</option>
              )}
              {modelChoices.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name === item.id
                    ? item.id
                    : item.name + " · " + item.id}
                </option>
              ))}
            </select>
          </label>
          {listed === undefined ? (
            <span className="bl-note">Loading OpenRouter's models…</span>
          ) : listed === "failed" ? (
            <span className="bl-note">
              OpenRouter's list of models could not be loaded, so only the usual
              choices are shown.{" "}
              <button type="button" className="ba-link" onClick={loadModels}>
                Try again
              </button>
            </span>
          ) : (
            <span className="bl-note">
              {listed.length} models from OpenRouter that can use Billing's
              tools.
              {matches.length < searchModels(listed, query, Infinity).length
                ? ` Showing the first ${matches.length}: search to find the others.`
                : ""}
            </span>
          )}
          <div className="ba-key__actions">
            <Button
              type="submit"
              kind="primary"
              disabled={model.trim() === "" || model.trim() === saved.model}
            >
              Use this model
            </Button>
            <Button type="button" kind="quiet" onClick={close}>
              Cancel
            </Button>
          </div>
        </form>
      ) : editing === "remove" ? (
        <div className="ba-key__confirm">
          <p className="ba-medium">Remove your key from this browser?</p>
          <p className="ba-small">
            Choose another connection to keep chatting. The key itself stays
            valid at OpenRouter.
          </p>
          <div className="ba-key__actions">
            <Button type="button" kind="danger" onClick={remove}>
              Remove key
            </Button>
            <Button type="button" kind="quiet" onClick={close}>
              Keep it
            </Button>
          </div>
        </div>
      ) : (
        <div className="ba-key__actions">
          <Button
            type="button"
            kind="secondary"
            onClick={() => setEditing("key")}
          >
            Replace key
          </Button>
          <Button
            type="button"
            kind="secondary"
            onClick={() => {
              setModel(saved.model);
              setQuery("");
              loadModels();
              setEditing("model");
            }}
          >
            Change model
          </Button>
          <Button
            type="button"
            kind="danger"
            onClick={() => setEditing("remove")}
          >
            Remove key
          </Button>
        </div>
      )}
      <p className="ba-reassure">
        <Lock />
        Your key stays in this browser, for you only, and goes only to
        OpenRouter. The agent never sees it.
      </p>
      <p className="ba-key__note">
        <Info />
        Once connected, your messages and organization data you may read can go
        to OpenRouter and the chosen model’s provider.
      </p>
    </section>
  );
}
export function AgentChoices({
  destination,
  auto,
  toggleAuto,
  privateOn,
  togglePrivate,
  bank,
  toggleBank,
}: {
  destination: string;
  auto: boolean;
  toggleAuto: () => void;
  privateOn: boolean;
  togglePrivate: () => void;
  bank: boolean;
  toggleBank: () => void;
}) {
  return (
    <section className="ba-key" aria-label="Agent permissions">
      <Choice label="Auto-approve" checked={auto} toggle={toggleAuto}>
        When on, the agent changes records and takes the steps you ask for
        without asking you first. It is yours alone, in this browser.
      </Choice>
      <Choice label="Private space" checked={privateOn} toggle={togglePrivate}>
        When on, your private drafts and profile may go to {destination}.
        Changing this clears the conversation.
      </Choice>
      <Choice label="Bank details" checked={bank} toggle={toggleBank}>
        Include bank details in what the agent sends to {destination}. Changing
        this clears the conversation.
      </Choice>
    </section>
  );
}
