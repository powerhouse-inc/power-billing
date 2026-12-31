import type { BillingErrorCode } from "../../../billing/protocol.js";

/** How the top bar's sync state reads: green, device, working, amber, red. */
export type SyncTone = "ok" | "device" | "busy" | "warn" | "error";

export interface SyncIndicator {
  /** A word or two for the top bar. */
  label: string;
  /** One plain sentence for the tooltip and screen readers. */
  detail: string;
  tone: SyncTone;
}

/** The channel state of the personal Switchboard drive's remote. */
export interface PersonalConnection {
  state: "connecting" | "connected" | "disconnected" | "reconnecting" | "error";
  requiresAuth?: boolean;
}

function timeOf(iso: string): string {
  return new Date(iso).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * The top-bar sync state, from what is really true (D7): the billing
 * workspace's last refresh, the private workspace, and the personal
 * Switchboard drive's connection. The first problem found wins.
 */
export function deriveSyncIndicator(input: {
  sourceLabel: string;
  privateError: string | null;
  /** The personal Switchboard drive, when the contributor connected one. */
  personalDriveId: string | null;
  /** Its remote's connection; undefined when no remote syncs it. */
  personalConnection: PersonalConnection | undefined;
  billingError: { code: BillingErrorCode } | null;
  billingCachedAt: string | null;
  /** True when this account reads organization invoices from Switchboard. */
  usesOrganizationData: boolean;
}): SyncIndicator {
  const { billingError } = input;
  if (billingError?.code === "UNAUTHENTICATED") {
    return {
      label: "Signed out",
      detail: "Sign in with Renown again to load organization invoices.",
      tone: "warn",
    };
  }
  if (billingError) {
    return {
      label: "Not up to date",
      detail: input.billingCachedAt
        ? `We couldn't load your invoices. Showing what was loaded at ${timeOf(input.billingCachedAt)}.`
        : "We couldn't load your invoices.",
      tone: "warn",
    };
  }
  if (input.privateError) {
    return {
      label: "Drafts closed",
      detail: `Private workspace: ${input.privateError}`,
      tone: "error",
    };
  }
  if (input.personalDriveId) {
    const connection = input.personalConnection;
    if (!connection) {
      return {
        label: "Not connected",
        detail:
          "Your personal drive isn't connected on this device. Reconnect it in Settings.",
        tone: "warn",
      };
    }
    if (connection.requiresAuth) {
      return {
        label: "Sign in again",
        detail: "Your personal drive needs you to sign in again.",
        tone: "warn",
      };
    }
    switch (connection.state) {
      case "connected":
        return { label: "Up to date", detail: input.sourceLabel, tone: "ok" };
      case "connecting":
      case "reconnecting":
        return {
          label: "Connecting…",
          detail: "Connecting to your personal drive.",
          tone: "busy",
        };
      case "disconnected":
        return {
          label: "Offline",
          detail:
            "We can't reach your personal drive. Changes wait on this device until it's connected again.",
          tone: "warn",
        };
      case "error":
        return {
          label: "Changes waiting",
          detail:
            "Your personal drive didn't take your latest changes. They wait on this device.",
          tone: "error",
        };
    }
  }
  return input.usesOrganizationData
    ? {
        label: "Up to date",
        detail: `Organization invoices are current. New drafts: ${input.sourceLabel}.`,
        tone: "ok",
      }
    : { label: "Device only", detail: input.sourceLabel, tone: "device" };
}
