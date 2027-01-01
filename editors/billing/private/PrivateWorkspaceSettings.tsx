/**
 * Settings > Private workspace.
 *
 * First decision (COGNITIVE-AUDIT: Settings): where will my next draft live?
 * The current destination is shown first, next to the alternative, and every
 * change says that earlier drafts stay where they are. Connecting a personal
 * Switchboard is two steps: the address is checked locally, then the
 * contributor confirms trust in that exact origin before Billing contacts it.
 */
import type { InvoiceDocument } from "@powerhousedao/invoice/document-models/invoice";
import {
  useConnectionState,
  useSyncList,
} from "@powerhousedao/reactor-browser";
import {
  CircleCheck,
  Cloud,
  LoaderCircle,
  LockKeyhole,
  Monitor,
  TriangleAlert,
} from "lucide-react";
import { useId, useState } from "react";
import type { FormEvent } from "react";
import {
  DeviceOnlyWarning,
  SHARED_COMPUTER_NOTE,
} from "./DeviceOnlyWarning.js";
import { DownloadDraftButton } from "./DownloadDraftButton.js";
import { hasRefusedChanges } from "./refused-changes.js";
import { parsePersonalDriveUrl } from "./personal-endpoint.js";
import type { ParsedDriveUrl } from "./personal-endpoint.js";
import type { ContributorProfileValues } from "../../../billing/contributorProfile.js";
import { ProfileEditor } from "./ProfileEditor.js";
import type { DraftLocation, PrivateWorkspaceView } from "./workspace.js";
import { plainError } from "../lib/plain-error.js";

export interface SettingsModel {
  view: PrivateWorkspaceView | null;
  /** Whether the personal drive's host can't be reached since the page opened. */
  personalDriveDown: boolean;
  connect: (input: {
    drive: ParsedDriveUrl;
    trustedOrigin: string | null;
    expectedDriveId: string;
  }) => Promise<{ kind: "synced" } | { kind: "pending" }>;
  disconnect: () => Promise<void>;
  choose: (destination: DraftLocation) => Promise<void>;
  reset: () => Promise<void>;
  saveProfile: (values: ContributorProfileValues) => Promise<void>;
}

function hostOf(origin: string): string {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

export function PrivateWorkspaceSettings({ model }: { model: SettingsModel }) {
  const { view } = model;
  return (
    <div className="bp-private" aria-busy={view === null}>
      {view === null ? (
        <p className="bp-row bp-muted" role="status">
          <LoaderCircle className="bp-icon bp-spin" aria-hidden />
          Opening your private workspace…
        </p>
      ) : view.kind === "refused" ? (
        <RefusedPanel model={model} view={view} />
      ) : (
        <ReadyPanel model={model} view={view} />
      )}
      <p className="bp-callout" data-tone="blue">
        <LockKeyhole className="bp-icon" aria-hidden />
        <span>
          Only submission copies go to finance. Your organization stays
          connected separately and never receives your private space.
        </span>
      </p>
      <p className="bp-muted">{SHARED_COMPUTER_NOTE}</p>
    </div>
  );
}

function RefusedPanel({
  model,
  view,
}: {
  model: SettingsModel;
  view: Extract<PrivateWorkspaceView, { kind: "refused" }>;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const canReset =
    view.account !== null &&
    (view.recovery === "reset" || view.recovery === "settings");
  const canDisconnect = view.account !== null && view.recovery === "settings";
  const blockedByOrganizationSync = view.recovery === "connect";

  async function run(action: () => Promise<void> | void) {
    setBusy(true);
    setProblem(null);
    try {
      await action();
    } catch (error) {
      setProblem(plainError(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="bp-section" aria-labelledby="bp-refused-title">
      <div className="bp-callout" data-tone="red" role="alert">
        <TriangleAlert className="bp-icon" aria-hidden />
        <div className="bp-section">
          <strong id="bp-refused-title">Private drafts are closed</strong>
          <span>{view.reason}</span>
        </div>
      </div>
      {blockedByOrganizationSync && (
        <div className="bp-section">
          <p className="bp-muted">
            Only a change in Connect ends this, as the message above says.
            Billing checks again whenever a connection changes, and on reload.
            Resetting is turned off here, because it would hide this warning
            while your private drafts can still be copied elsewhere.
          </p>
          {view.account !== null && (
            <div className="bp-row">
              <button type="button" className="bp-button" disabled>
                Reset this device's settings
              </button>
            </div>
          )}
        </div>
      )}
      {(canReset || canDisconnect) && (
        <div className="bp-section">
          <p className="bp-muted">
            {canDisconnect
              ? "Disconnecting takes your personal drive off this device. "
              : null}
            Resetting forgets this device's private-draft settings for your
            account. The next draft starts a new private space on this device.
            Older drafts stay on this device until you clear site data, but
            Billing no longer lists them or their submission links. Nothing is
            deleted.
          </p>
          <div className="bp-row">
            {canDisconnect && (
              <button
                type="button"
                className="bp-button"
                disabled={busy}
                onClick={() => void run(() => model.disconnect())}
              >
                Disconnect personal drive
              </button>
            )}
            <button
              type="button"
              className="bp-button"
              data-variant="danger"
              disabled={busy}
              onClick={() => void run(() => model.reset())}
            >
              Reset this device's settings
            </button>
          </div>
        </div>
      )}
      {problem && (
        <p className="bp-field-error" role="alert">
          {problem}
        </p>
      )}
    </section>
  );
}

function ReadyPanel({
  model,
  view,
}: {
  model: SettingsModel;
  view: Extract<PrivateWorkspaceView, { kind: "ready" }>;
}) {
  const { record } = view;
  const personal = record.personal;
  const [problem, setProblem] = useState<string | null>(null);
  const legendId = useId();

  async function choose(destination: DraftLocation) {
    setProblem(null);
    try {
      await model.choose(destination);
    } catch (error) {
      setProblem(plainError(error));
    }
  }

  const destinationName =
    record.destination === "personal"
      ? `Personal drive · ${hostOf(record.personal.origin)}`
      : "This device";
  const deviceDrafts = view.drafts
    .filter((draft) => draft.location === "device")
    .map((draft) => draft.document);

  return (
    <>
      <ProfileEditor
        profile={view.profile?.state ?? null}
        onSave={model.saveProfile}
      />
      <div className="bp-current" role="status">
        {record.destination === "personal" ? (
          <Cloud className="bp-icon" aria-hidden />
        ) : (
          <Monitor className="bp-icon" aria-hidden />
        )}
        <span>
          New drafts are saved to <strong>{destinationName}</strong>. Existing
          drafts stay where they are.
        </span>
      </div>

      {record.destination === "device" ? <DeviceOnlyWarning /> : null}

      <fieldset
        className="bp-choices"
        aria-describedby={problem ? `${legendId}-error` : undefined}
      >
        <legend id={legendId}>Save new drafts to</legend>
        <label className="bp-choice">
          <input
            type="radio"
            name={`${legendId}-destination`}
            checked={record.destination === "device"}
            onChange={() => void choose("device")}
          />
          <span className="bp-choice-title">
            <Monitor className="bp-icon" aria-hidden />
            This device
          </span>
          <span className="bp-muted">
            Local drafts are available on this device only. Clearing this
            browser's data removes them.
          </span>
        </label>
        <label className="bp-choice">
          <input
            type="radio"
            name={`${legendId}-destination`}
            checked={record.destination === "personal"}
            disabled={!personal}
            onChange={() => void choose("personal")}
          />
          <span className="bp-choice-title">
            <Cloud className="bp-icon" aria-hidden />
            Personal drive
          </span>
          <span className="bp-muted">
            {personal
              ? `Kept on ${hostOf(personal.origin)}. Sign in on another device and reconnect the same drive to continue there.`
              : "Connect a drive you control below to choose this."}
          </span>
        </label>
      </fieldset>
      {problem && (
        <p id={`${legendId}-error`} className="bp-field-error" role="alert">
          {problem}
        </p>
      )}

      {deviceDrafts.length > 0 ? (
        <section className="bp-section" aria-labelledby={`${legendId}-device`}>
          <h3 id={`${legendId}-device`} className="bp-section-title">
            Drafts on this device ({deviceDrafts.length})
          </h3>
          {record.destination !== "device" ? <DeviceOnlyWarning /> : null}
          <p className="bp-muted">
            Each .phd file holds the draft&rsquo;s full history and can be
            imported into Connect again.
          </p>
          <ul className="bp-draft-list">
            {deviceDrafts.map((draft) => (
              <DeviceDraftRow key={draft.header.id} draft={draft} />
            ))}
          </ul>
        </section>
      ) : null}

      <section className="bp-section" aria-labelledby={`${legendId}-personal`}>
        <h3 id={`${legendId}-personal`} className="bp-section-title">
          Personal drive
        </h3>
        {personal ? (
          <ConnectedDrive model={model} personal={personal} />
        ) : (
          <ConnectForm model={model} />
        )}
      </section>

      <ResetSection model={model} />
    </>
  );
}

function ResetSection({ model }: { model: SettingsModel }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const titleId = useId();

  async function reset() {
    setBusy(true);
    setProblem(null);
    try {
      await model.reset();
      setConfirming(false);
    } catch (error) {
      setProblem(plainError(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="bp-section" aria-labelledby={titleId}>
      <h3 id={titleId} className="bp-section-title">
        Reset
      </h3>
      <p className="bp-muted">
        Reset forgets this device's private-draft settings for your account and
        starts a fresh device-only space. Drafts in the old space stay on this
        device until you clear site data, but Billing no longer lists them or
        their submission links. Nothing is deleted. Download any draft as .phd
        first if you want a backup.
      </p>
      {confirming ? (
        <div className="bp-row" role="group" aria-label="Confirm reset">
          <button
            type="button"
            className="bp-button"
            data-variant="danger"
            disabled={busy}
            onClick={() => void reset()}
          >
            {busy && <LoaderCircle className="bp-icon bp-spin" aria-hidden />}
            Reset this device's settings
          </button>
          <button
            type="button"
            className="bp-button"
            disabled={busy}
            onClick={() => setConfirming(false)}
          >
            Keep my settings
          </button>
        </div>
      ) : (
        <div className="bp-row">
          <button
            type="button"
            className="bp-button"
            data-variant="danger"
            onClick={() => setConfirming(true)}
          >
            Reset device settings
          </button>
        </div>
      )}
      {problem && (
        <p className="bp-field-error" role="alert">
          {problem}
        </p>
      )}
    </section>
  );
}

type PersonalRecord = NonNullable<
  Extract<PrivateWorkspaceView, { kind: "ready" }>["record"]["personal"]
>;

function DeviceDraftRow({ draft }: { draft: InvoiceDocument }) {
  const label =
    draft.state.global.invoiceNo.trim() ||
    draft.header.name ||
    "Untitled draft";

  return (
    <li className="bp-draft-item">
      <span className="bp-draft-item-name">{label}</span>
      <DownloadDraftButton id={draft.header.id} document={draft} />
    </li>
  );
}

function ConnectedDrive({
  model,
  personal,
}: {
  model: SettingsModel;
  personal: PersonalRecord;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function disconnect() {
    setBusy(true);
    setProblem(null);
    try {
      await model.disconnect();
    } catch (error) {
      setProblem(plainError(error));
      setBusy(false);
    }
  }

  return (
    <div className="bp-section">
      <dl className="bp-dl">
        <dt>Host</dt>
        <dd>{hostOf(personal.origin)}</dd>
        <dt>Drive</dt>
        <dd>
          {personal.name || personal.driveId}{" "}
          <span className="bp-muted">({personal.driveId})</span>
        </dd>
        <dt>Status</dt>
        <dd>
          <PersonalSyncBadge
            driveId={personal.driveId}
            down={model.personalDriveDown}
          />
        </dd>
      </dl>
      {confirming ? (
        <div
          className="bp-callout"
          data-tone="amber"
          role="group"
          aria-label="Confirm disconnect"
        >
          <TriangleAlert className="bp-icon" aria-hidden />
          <div className="bp-section">
            <span>
              Disconnect this device? Drafts stay on {hostOf(personal.origin)}{" "}
              and on your other devices. Changes not yet sent from here wait
              until you reconnect. New drafts will be saved to this device.
            </span>
            <div className="bp-row">
              <button
                type="button"
                className="bp-button"
                data-variant="primary"
                disabled={busy}
                onClick={() => void disconnect()}
              >
                {busy && (
                  <LoaderCircle className="bp-icon bp-spin" aria-hidden />
                )}
                Disconnect this device
              </button>
              <button
                type="button"
                className="bp-button"
                disabled={busy}
                onClick={() => setConfirming(false)}
              >
                Stay connected
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="bp-between">
          <span className="bp-row">
            <Cloud className="bp-icon" aria-hidden />
            Connected
          </span>
          <button
            type="button"
            className="bp-button"
            onClick={() => setConfirming(true)}
          >
            Disconnect device
          </button>
        </div>
      )}
      {problem && (
        <p className="bp-field-error" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}

const CONNECTION_LABEL: Record<
  string,
  { label: string; tone: "green" | "amber" | "blue" }
> = {
  connected: { label: "Up to date", tone: "green" },
  connecting: { label: "Connecting…", tone: "blue" },
  reconnecting: { label: "Reconnecting…", tone: "amber" },
  disconnected: {
    label: "Offline: changes wait on this device",
    tone: "amber",
  },
  error: { label: "Changes wait on this device", tone: "amber" },
};

function PersonalSyncBadge({
  driveId,
  down,
}: {
  driveId: string;
  down: boolean;
}) {
  const remote = useSyncList().find(
    (entry) => entry.meta.collectionId.driveId === driveId,
  );
  const connection = useConnectionState(remote?.meta.name ?? "");
  if (!remote) {
    return (
      <span className="bp-badge" data-tone="amber">
        {down
          ? CONNECTION_LABEL.disconnected.label
          : "Not connected on this device"}
      </span>
    );
  }
  if (connection?.requiresAuth) {
    return (
      <span className="bp-badge" data-tone="amber">
        Sign in again
      </span>
    );
  }
  const isRefused =
    connection?.state === "connected" && hasRefusedChanges(remote);
  const shown = isRefused
    ? CONNECTION_LABEL.error
    : connection && CONNECTION_LABEL[connection.state];
  return (
    <span className="bp-badge" data-tone={shown?.tone ?? "blue"}>
      {shown?.label ?? "Waiting for first contact"}
    </span>
  );
}

type ConnectStep =
  | { kind: "address" }
  | { kind: "trust"; drive: ParsedDriveUrl }
  | { kind: "checking"; drive: ParsedDriveUrl }
  | { kind: "done"; result: "synced" | "pending" };

function ConnectForm({ model }: { model: SettingsModel }) {
  const id = useId();
  const [address, setAddress] = useState("");
  const [expectedDriveId, setExpectedDriveId] = useState("");
  const [trusted, setTrusted] = useState(false);
  const [step, setStep] = useState<ConnectStep>({ kind: "address" });
  const [problem, setProblem] = useState<string | null>(null);

  function checkAddress(event: FormEvent) {
    event.preventDefault();
    const parsed = parsePersonalDriveUrl(address);
    if (!parsed.ok) {
      setProblem(parsed.error);
      return;
    }
    setProblem(null);
    setTrusted(false);
    setStep({ kind: "trust", drive: parsed.value });
  }

  async function connect(event: FormEvent, drive: ParsedDriveUrl) {
    event.preventDefault();
    if (!trusted) return;
    setProblem(null);
    setStep({ kind: "checking", drive });
    try {
      const result = await model.connect({
        drive,
        trustedOrigin: drive.origin,
        expectedDriveId: expectedDriveId.trim(),
      });
      setStep({ kind: "done", result: result.kind });
    } catch (error) {
      setProblem(plainError(error));
      setStep({ kind: "trust", drive });
    }
  }

  if (step.kind === "done") {
    return (
      <p className="bp-callout" data-tone="green" role="status">
        <CircleCheck className="bp-icon" aria-hidden />
        {step.result === "synced"
          ? "Connected. New drafts are saved to your personal drive."
          : "Connected. The drive is still loading; its drafts appear here in a moment."}
      </p>
    );
  }

  if (step.kind === "address") {
    return (
      <form className="bp-section" onSubmit={checkAddress} noValidate>
        <p className="bp-muted">
          Use a drive that you run yourself and only you can access. Billing
          never finds it for you: enter the same address on each device.
        </p>
        <details className="bp-details">
          <summary>Technical details</summary>
          <p className="bp-muted">
            The drive has to be on a Powerhouse Switchboard that you run.
          </p>
        </details>
        <p className="bp-muted">
          Billing checks the address, the drive and that it can read the drive
          back. It checks that you can write to it when you create your first
          draft there.
        </p>
        <p className="bp-muted">
          Never use a host an organization runs. Billing refuses the host of
          every organization you opened Billing from on this device, but it
          cannot recognize an organization&apos;s host it has never seen here,
          or the same host under another name or IP address.
        </p>
        <div className="bp-field">
          <label htmlFor={`${id}-url`}>Address of the drive</label>
          <input
            id={`${id}-url`}
            className="bp-input"
            type="url"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="https://alice.example/d/billing"
            value={address}
            aria-invalid={problem ? true : undefined}
            aria-describedby={problem ? `${id}-url-error` : `${id}-url-hint`}
            onChange={(event) => setAddress(event.target.value)}
          />
          {problem ? (
            <span
              id={`${id}-url-error`}
              className="bp-field-error"
              role="alert"
            >
              {problem}
            </span>
          ) : (
            <span id={`${id}-url-hint`} className="bp-muted">
              The full address, from https:// to /d/ and the drive's name.
            </span>
          )}
        </div>
        <details className="bp-details">
          <summary>I have the drive&rsquo;s ID from another device</summary>
          <div className="bp-field">
            <label htmlFor={`${id}-expected`}>Expected drive ID</label>
            <input
              id={`${id}-expected`}
              className="bp-input"
              autoComplete="off"
              spellCheck={false}
              value={expectedDriveId}
              onChange={(event) => setExpectedDriveId(event.target.value)}
            />
          </div>
        </details>
        <div>
          <button
            type="submit"
            className="bp-button"
            disabled={address.trim() === ""}
          >
            Continue
          </button>
        </div>
      </form>
    );
  }

  const { drive } = step;
  const checking = step.kind === "checking";
  const host = hostOf(drive.origin);
  return (
    <form
      className="bp-section"
      onSubmit={(event) => void connect(event, drive)}
    >
      <div className="bp-trust" role="group" aria-labelledby={`${id}-trust`}>
        <strong id={`${id}-trust`} className="bp-row">
          <TriangleAlert className="bp-icon" aria-hidden />
          Before Billing contacts {host}
        </strong>
        <ul>
          <li>
            Proof of your Renown sign-in is sent to {host} to check access and
            each time your drafts are saved or loaded there. Whoever controls
            that host could use it to act as you on other Powerhouse services
            until it expires.
          </li>
          <li>
            Your private drafts and their full history are stored on {host}.
            Anyone who can read that drive can read them, so use a drive no one
            else is a member of.
          </li>
          <li>
            Billing checks that the drive and where it is saved are on {host},
            never follows it to another address, and refuses the host of every
            organization you opened Billing from on this device. It cannot
            recognize an organization&rsquo;s host it has never seen here.
          </li>
        </ul>
        <label className="bp-check">
          <input
            type="checkbox"
            checked={trusted}
            disabled={checking}
            onChange={(event) => setTrusted(event.target.checked)}
          />
          I run {host}, or fully trust whoever does.
        </label>
      </div>
      {problem && (
        <p className="bp-field-error" role="alert">
          {problem}
        </p>
      )}
      <p className="bp-muted" aria-live="polite">
        {checking ? `Checking ${host} and connecting…` : `Drive: ${drive.url}`}
      </p>
      <div className="bp-row">
        <button
          type="submit"
          className="bp-button"
          data-variant="primary"
          disabled={!trusted || checking}
        >
          {checking && <LoaderCircle className="bp-icon bp-spin" aria-hidden />}
          Connect drive
        </button>
        <button
          type="button"
          className="bp-button"
          data-variant="quiet"
          disabled={checking}
          onClick={() => {
            setProblem(null);
            setStep({ kind: "address" });
          }}
        >
          Change address
        </button>
      </div>
    </form>
  );
}
