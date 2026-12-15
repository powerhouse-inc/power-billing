import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BillingShell } from "./BillingShell.js";
import type { NavSection } from "./BillingShell.js";

const NAV_SECTIONS: readonly NavSection[] = [
  {
    title: "Personal",
    items: ["My invoices", "Drafts", "Outstanding", "Receipts"],
  },
];

function renderShell(overrides?: {
  children?: React.ReactNode;
  view?: React.ReactNode;
  documentTitle?: string;
  onCloseDocument?: () => void;
}) {
  return renderToStaticMarkup(
    <BillingShell
      navSections={NAV_SECTIONS}
      entries={[]}
      counts={{ "My invoices": 2, Drafts: 1 }}
      page="My invoices"
      crumbTitle="My invoices"
      sourceLabel="Saved on this device"
      isSyncedStorage={false}
      scopeLabel="Alice · Personal workspace"
      hasContributorAccess={true}
      hasFinanceAccess={false}
      canCreateDraft={true}
      onNavigate={vi.fn()}
      onOpenEntry={vi.fn()}
      onCreateDraft={vi.fn()}
      view={
        overrides?.view ?? (
          <div data-testid="billing-view">Billing Register</div>
        )
      }
      documentTitle={overrides?.documentTitle}
      onCloseDocument={overrides?.onCloseDocument}
    >
      {overrides?.children ?? null}
    </BillingShell>,
  );
}

describe("BillingShell", () => {
  it("renders Billing's own view inside the shell when children is null", () => {
    const html = renderShell({ children: null });

    expect(html).toContain("bl-shell");
    expect(html).toContain('aria-label="Billing sidebar"');
    expect(html).toContain("Billing Register");
    expect(html).toContain('class="bl-content"');
    expect(html).not.toContain("bl-drive-document");
    expect(html).toContain('aria-label="My invoices"');
    expect(html).toContain('aria-current="page"');
  });

  it("renders children inside the Billing shell and hides Billing's own view when a document is open", () => {
    const html = renderShell({
      children: (
        <article data-testid="open-doc">Open Drive Document Editor</article>
      ),
      documentTitle: "Q4 Statement",
      onCloseDocument: vi.fn(),
    });

    expect(html).toContain("bl-shell");
    expect(html).toContain('aria-label="Billing sidebar"');
    expect(html).toContain("bl-drive-document");
    expect(html).toContain("Open Drive Document Editor");
    expect(html).not.toContain("Billing Register");
    expect(html).toContain("Q4 Statement");
    expect(html).not.toContain('aria-current="page"');
  });
});
