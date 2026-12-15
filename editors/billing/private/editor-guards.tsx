import { Component, useLayoutEffect } from "react";
import type { ErrorInfo, ReactNode } from "react";
import { holdPrivateAttachmentService } from "./attachments.js";
import { installEditorNetworkGuard } from "./guards.js";

/**
 * Arms the network and attachment guards for as long as the calling component
 * is mounted. A layout effect of a parent runs before any passive effect of
 * its children, so the guards are in place before the invoice editor's own
 * effects (which install an attachment service) or any of its handlers run.
 */
export function useEditorGuards(): void {
  useLayoutEffect(() => {
    const releaseNetwork = installEditorNetworkGuard(window);
    const releaseAttachments = holdPrivateAttachmentService();
    return () => {
      releaseAttachments();
      releaseNetwork();
    };
  }, []);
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
