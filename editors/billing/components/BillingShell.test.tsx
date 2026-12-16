import { act, useEffect, useLayoutEffect } from "react";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/** Connect's attachment service slot, as reactor-browser holds it. */
const mockAttachments: { service: unknown } = { service: undefined };
vi.mock("@powerhousedao/reactor-browser", () => ({
  getPHStore: () => ({ attachmentService: mockAttachments.service }),
  setAttachmentService: (service: unknown) => {
    mockAttachments.service = service;
  },
}));

import { BillingShell } from "./BillingShell.js";
import type { NavSection } from "./BillingShell.js";
import { mountReact } from "./testDom.js";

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
      sync={{
        label: "Device only",
        detail: "Saved on this device",
        tone: "device",
      }}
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

  it("arms the private-space guards before a Connect document editor mounts, on any drive, and releases them after (L3)", async () => {
    const organizationService = { name: "organization attachment service" };
    mockAttachments.service = organizationService;
    const seen: {
      atLayout: unknown;
      atEffect: unknown;
      addon: Promise<unknown> | null;
    } = { atLayout: null, atEffect: null, addon: null };

    // A document editor Connect renders as children, e.g. the stock invoice
    // editor opening a draft in a private drive.
    function ConnectEditor() {
      useLayoutEffect(() => {
        seen.atLayout = mockAttachments.service;
      }, []);
      useEffect(() => {
        seen.atEffect = mockAttachments.service;
        seen.addon = window.fetch("/graphql/invoice-addon", {});
      }, []);
      return <article>Stock invoice editor</article>;
    }

    const mounted = mountReact(
      <BillingShell
        navSections={NAV_SECTIONS}
        entries={[]}
        counts={{}}
        page="Drafts"
        crumbTitle="Drafts"
        sync={{
          label: "Device only",
          detail: "Saved on this device",
          tone: "device",
        }}
        scopeLabel="Alice · Personal workspace"
        hasContributorAccess={true}
        hasFinanceAccess={false}
        canCreateDraft={true}
        onNavigate={vi.fn()}
        onOpenEntry={vi.fn()}
        onCreateDraft={vi.fn()}
        view={null}
        documentTitle="Private draft"
        onCloseDocument={vi.fn()}
      >
        <ConnectEditor />
      </BillingShell>,
    );
    try {
      expect(mounted.container.textContent).toContain("Stock invoice editor");
      for (const service of [seen.atLayout, seen.atEffect]) {
        expect(service).not.toBe(organizationService);
        await expect(
          (service as { reserve: (o: unknown) => Promise<unknown> }).reserve(
            {},
          ),
        ).rejects.toThrow(/nothing is uploaded to the organization/);
      }
      await expect(seen.addon).rejects.toThrow(/Billing blocked a request/);
    } finally {
      mounted.unmount();
    }
    expect(mockAttachments.service).toBe(organizationService);
  });

  it("shows the banner above Billing's views and above an open drive document (B4)", () => {
    const banner = <div role="alert">Sign in with Renown</div>;
    const view = renderToStaticMarkup(
      <BillingShell {...shellProps()} banner={banner} />,
    );
    expect(view).toContain('class="bl-shell-banner"');
    expect(view).toContain("Sign in with Renown");
    const doc = renderToStaticMarkup(
      <BillingShell {...shellProps()} banner={banner}>
        <article>Open document</article>
      </BillingShell>,
    );
    expect(doc).toContain("Open document");
    expect(doc).toContain("Sign in with Renown");
  });

  it("shows the real sync state with its tone and a spoken detail (D7)", () => {
    const html = renderToStaticMarkup(
      <BillingShell
        {...shellProps()}
        sync={{
          label: "Offline",
          detail: "Your personal Switchboard is not reachable.",
          tone: "warn",
        }}
      />,
    );
    expect(html).toContain('data-tone="warn"');
    expect(html).toContain("Offline");
    expect(html).toContain(
      'title="Your personal Switchboard is not reachable."',
    );
    expect(html).toContain(
      '<span class="bl-sr-only">. Your personal Switchboard is not reachable.</span>',
    );
    expect(html).not.toContain("Up to date");
  });

  it("clears the agent conversation when the roles or storage key changes, even with the same label (D2), and offers prompts for the actual roles (D13)", () => {
    const reviewerOnly = {
      isContributor: false,
      isReviewer: true,
      isPayments: false,
      isFormerMember: false,
    };
    const mounted = mountReact(
      <BillingShell
        {...shellProps()}
        hasFinanceAccess
        hasContributorAccess={false}
        agentRoles={reviewerOnly}
        chatScopeKey="reviewer|device"
      />,
    );
    try {
      act(() =>
        mounted.container
          .findOne((el) => el.getAttribute("aria-label") === "Ask the agent")
          ?.click(),
      );
      const text = mounted.container.textContent;
      expect(text).toContain("What needs review?");
      expect(text).not.toContain("Which invoices can I schedule?");
      const box = () =>
        mounted.container.findOne((el) => el.tagName === "TEXTAREA");
      act(() => box()?.setInputValue("Who is owed money?"));
      expect(box()?.value).toBe("Who is owed money?");

      // Same label, same roles: the text stays.
      mounted.rerender(
        <BillingShell
          {...shellProps()}
          hasFinanceAccess
          hasContributorAccess={false}
          agentRoles={reviewerOnly}
          chatScopeKey="reviewer|device"
        />,
      );
      expect(box()?.value).toBe("Who is owed money?");

      // A role or storage change with the same label clears it.
      mounted.rerender(
        <BillingShell
          {...shellProps()}
          hasFinanceAccess
          hasContributorAccess={false}
          agentRoles={{ ...reviewerOnly, isPayments: true }}
          chatScopeKey="reviewer,payments|device"
        />,
      );
      expect(box()?.value).toBe("");
    } finally {
      mounted.unmount();
    }
  });
});

function shellProps(): ComponentProps<typeof BillingShell> {
  return {
    navSections: NAV_SECTIONS,
    entries: [],
    counts: {},
    page: "My invoices",
    crumbTitle: "My invoices",
    sync: { label: "Device only", detail: "This device", tone: "device" },
    scopeLabel: "Alice · Personal workspace",
    hasContributorAccess: true,
    hasFinanceAccess: false,
    canCreateDraft: true,
    onNavigate: vi.fn(),
    onOpenEntry: vi.fn(),
    onCreateDraft: vi.fn(),
    view: <div>Billing Register</div>,
  };
}
