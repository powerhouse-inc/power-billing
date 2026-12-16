import { TriangleAlert } from "lucide-react";

/** Shared-computer warning (A12): shown in Settings and on every device draft. */
export const SHARED_COMPUTER_NOTE =
  "On a shared computer, anyone using this browser profile can open drafts saved on this device, and signing out does not remove them. Use your own browser profile or device account.";

const warningIcon = <TriangleAlert className="bp-icon" aria-hidden />;

export interface DeviceOnlyWarningProps {
  /** Whether the warning describes a single open draft or the browser-only space. */
  scope?: "draft" | "workspace";
}

/**
 * Plain-language ADR 0005 warning for drafts stored only in this browser.
 * Shared by the draft editor and the private workspace settings panel.
 */
export function DeviceOnlyWarning({
  scope = "workspace",
}: DeviceOnlyWarningProps) {
  return (
    <div className="bp-callout" data-tone="amber">
      {warningIcon}
      <span>
        {scope === "draft" ? (
          <>
            <strong>This draft lives only on this device.</strong> Clearing
            browser storage removes it, and drafts are not moved automatically
            to a personal Switchboard. Submitted invoices stay safe in the
            organization&rsquo;s ledger. Use Download .phd to keep a backup you
            can import again. {SHARED_COMPUTER_NOTE}
          </>
        ) : (
          <>
            <strong>Drafts in this browser live only on this device.</strong>{" "}
            Clearing browser storage removes them, and existing drafts are not
            moved automatically to a personal Switchboard. Submitted invoices
            stay safe in your organization&rsquo;s ledger. Download any draft as
            a .phd file to keep a backup you can import again.
          </>
        )}
      </span>
    </div>
  );
}
