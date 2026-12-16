import { Component, useLayoutEffect, useSyncExternalStore } from "react";
import type { ErrorInfo, ReactNode } from "react";
import { holdPrivateAttachmentService } from "./attachments.js";
import { installEditorNetworkGuard } from "./guards.js";

/** How many mounted components hold the guards, and who waits for a change. */
let holders = 0;
const listeners = new Set<() => void>();

function subscribeToGuards(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const guardsArmed = () => holders > 0;
// Server rendering has no window, fetch or attachment service to guard.
const armedOnServer = () => true;

/** Arms both guards until the returned release runs. */
function armGuards(): () => void {
  const releaseNetwork = installEditorNetworkGuard(window);
  const releaseAttachments = holdPrivateAttachmentService();
  holders += 1;
  for (const listener of [...listeners]) listener();
  return () => {
    releaseAttachments();
    releaseNetwork();
    holders -= 1;
    for (const listener of [...listeners]) listener();
  };
}

/**
 * Arms the network and attachment guards for as long as the calling component
 * is mounted. A layout effect of a parent runs before any passive effect of
 * its children, so the guards are in place before the invoice editor's own
 * effects (which install an attachment service) or any of its handlers run.
 */
export function useEditorGuards(): void {
  useLayoutEffect(() => armGuards(), []);
}

/**
 * Wraps a document editor that Connect renders inside Billing (`children`),
 * such as a draft opened from a private drive in Connect's own editor. That
 * editor is not Billing's, so it gets the same guards as `DraftEditor`: the
 * add-on requests are blocked and attachments are refused, so nothing it
 * holds uploads to the organization. The guards apply on every drive: Billing
 * never needs a Connect editor to upload, and whether the open drive is
 * private is only known once the private space has loaded.
 *
 * The editor mounts only while the guards are armed, so not even its own
 * layout effects run unguarded.
 */
export function GuardedConnectDocument({ children }: { children: ReactNode }) {
  useEditorGuards();
  const armed = useSyncExternalStore(
    subscribeToGuards,
    guardsArmed,
    armedOnServer,
  );
  return armed ? children : null;
}

/** Keeps a failure inside the embedded editor from taking down the Billing shell. */
export class EditorBoundary extends Component<
  { fallback: (error: Error) => ReactNode; children: ReactNode },
  { error: Error | null }
> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return {
      error:
        error instanceof Error
          ? error
          : new Error("The invoice editor failed to load."),
    };
  }

  override componentDidCatch(_error: Error, _info: ErrorInfo) {
    // The fallback reports the failure; nothing else to record here.
  }

  override render() {
    return this.state.error
      ? this.props.fallback(this.state.error)
      : this.props.children;
  }
}
