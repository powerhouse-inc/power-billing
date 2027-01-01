import { TriangleAlert } from "lucide-react";

/** Shared-computer warning (A12): shown in Settings and on every device draft. */
export const SHARED_COMPUTER_NOTE =
  "Anyone using this browser can open your drafts on this device, even after you sign out. On a shared computer, use your own browser profile.";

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
            <strong>This draft is only on this device:</strong> clearing browser
            data deletes it, so keep a .phd copy. Anyone using this browser can
            open it, even after you sign out.
          </>
        ) : (
          <>
            <strong>Drafts on this device are kept nowhere else:</strong>{" "}
            clearing browser data deletes them, so keep a .phd copy.
          </>
        )}
      </span>
    </div>
  );
}
