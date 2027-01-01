import { chatView, preferences, defaultModel } from "../agent/openrouter.js";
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
import { findByLabel, mount } from "./test-fixtures.js";

const NAV_SECTIONS: readonly NavSection[] = [
  {
    title: "Personal",
    items: ["My invoices", "Drafts", "Outstanding", "Receipts"],
  },
];

/** A contributor's shell on My invoices, device-only; `props` override. */
function shellProps(
  props?: Partial<ComponentProps<typeof BillingShell>>,
): ComponentProps<typeof BillingShell> {
  return {
    navSections: NAV_SECTIONS,
    entries: [],
    counts: { "My invoices": 2, Drafts: 1 },
    page: "My invoices",
    crumbTitle: "My invoices",
    sync: {
      label: "Device only",
      detail: "Saved on this device",
      tone: "device",
    },
    scopeLabel: "Alice · Personal workspace",
    hasContributorAccess: true,
    hasFinanceAccess: false,
    canCreateDraft: true,
    onNavigate: vi.fn(),
    onOpenEntry: vi.fn(),
    onCreateDraft: vi.fn(),
    view: <div data-testid="billing-view">Billing Register</div>,
    ...props,
  };
}

function renderShell(
  props?: Partial<ComponentProps<typeof BillingShell>>,
  children?: React.ReactNode,
) {
  return renderToStaticMarkup(
    <BillingShell {...shellProps(props)}>{children ?? null}</BillingShell>,
  );
}

describe("BillingShell", () => {
  it("renders Billing's own view inside the shell when children is null", () => {
    const html = renderShell();

    expect(html).toContain("bl-shell");
    expect(html).toContain('aria-label="Billing sidebar"');
    expect(html).toContain("Billing Register");
    expect(html).toContain('class="bl-content"');
    expect(html).not.toContain("bl-drive-document");
    expect(html).toContain('aria-label="My invoices"');
    expect(html).toContain('aria-current="page"');
  });

  it("renders children inside the Billing shell and hides Billing's own view when a document is open", () => {
    const html = renderShell(
      { documentTitle: "Q4 Statement", onCloseDocument: vi.fn() },
      <article data-testid="open-doc">Open Drive Document Editor</article>,
    );

    expect(html).toContain("bl-shell");
    expect(html).toContain('aria-label="Billing sidebar"');
    expect(html).toContain("bl-drive-document");
    expect(html).toContain("Open Drive Document Editor");
    expect(html).not.toContain("Billing Register");
    expect(html).toContain("Q4 Statement");
    expect(html).not.toContain('aria-current="page"');
  });

  it("arms the private-space guards before a Connect document editor mounts, on any drive, and releases them after", async () => {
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

    const mounted = mount(
      <BillingShell
        {...shellProps({
          page: "Drafts",
          crumbTitle: "Drafts",
          counts: {},
          view: null,
          documentTitle: "Private draft",
          onCloseDocument: vi.fn(),
        })}
      >
        <ConnectEditor />
      </BillingShell>,
    );
    expect(mounted.container.textContent).toContain("Stock invoice editor");
    for (const service of [seen.atLayout, seen.atEffect]) {
      expect(service).not.toBe(organizationService);
      await expect(
        (service as { reserve: (o: unknown) => Promise<unknown> }).reserve({}),
      ).rejects.toThrow(/go to your organization only when you submit/);
    }
    await expect(seen.addon).rejects.toThrow(
      /aren't available for private drafts. Nothing was sent to/,
    );
    mounted.unmount();
    expect(mockAttachments.service).toBe(organizationService);
  });

  it("shows the banner above Billing's views and above an open drive document", () => {
    const banner = <div role="alert">Sign in with Renown</div>;
    const view = renderShell({ banner });
    expect(view).toContain('class="bl-shell-banner"');
    expect(view).toContain("Sign in with Renown");
    const doc = renderShell({ banner }, <article>Open document</article>);
    expect(doc).toContain("Open document");
    expect(doc).toContain("Sign in with Renown");
  });

  it("shows the real sync state with its tone and a spoken detail", () => {
    const html = renderShell({
      sync: {
        label: "Offline",
        detail: "Your personal drive is not reachable.",
        tone: "warn",
      },
    });
    expect(html).toContain('data-tone="warn"');
    expect(html).toContain("Offline");
    expect(html).toContain('title="Your personal drive is not reachable."');
    expect(html).toContain(
      '<span class="bl-sr-only">. Your personal drive is not reachable.</span>',
    );
    expect(html).not.toContain("Up to date");
  });

  it("clears the agent conversation when the roles or storage key changes, even with the same label, and offers prompts for the actual roles", () => {
    const store = preferences("");
    store.save({ key: "dummy", model: defaultModel });
    const reviewerOnly = {
      isContributor: false,
      isReviewer: true,
      isPayments: false,
      isFormerMember: false,
    };
    const reviewer = (
      agentRoles: typeof reviewerOnly,
      chatScopeKey: string,
    ) => (
      <BillingShell
        {...shellProps({
          hasFinanceAccess: true,
          hasContributorAccess: false,
          agentRoles,
          chatScopeKey,
        })}
      />
    );
    const mounted = mount(reviewer(reviewerOnly, "reviewer|device"));
    act(() => findByLabel(mounted, "Ask the agent")?.click());
    const text = mounted.container.textContent;
    expect(text).toContain("What needs review?");
    expect(text).not.toContain("Which invoices can I schedule?");
    const box = () =>
      mounted.container.findOne((el) => el.tagName === "TEXTAREA");
    act(() => box()?.setInputValue("Who is owed money?"));
    expect(box()?.value).toBe("Who is owed money?");

    // Same label, same roles: the text stays.
    mounted.rerender(reviewer(reviewerOnly, "reviewer|device"));
    expect(box()?.value).toBe("Who is owed money?");

    // A role or storage change with the same label clears it.
    mounted.rerender(
      reviewer(
        { ...reviewerOnly, isPayments: true },
        "reviewer,payments|device",
      ),
    );
    expect(box()?.value).toBe("");
    store.save(null);
  });

  it("remembers the agent's view: the side panel stays the choice after a refresh", () => {
    const store = preferences("");
    store.save({ key: "dummy", model: defaultModel });
    const shell = () => <BillingShell {...shellProps({})} />;
    const toggle = (tree: ReturnType<typeof mount>, label: string) =>
      act(() => findByLabel(tree, label)?.click());

    // The first time, the agent opens as the full page.
    expect(chatView("")).toBe("full");
    const first = mount(shell());
    toggle(first, "Ask the agent");
    expect(findByLabel(first, "Open beside")).not.toBeNull();

    // Choosing the side panel is remembered in this browser.
    toggle(first, "Open beside");
    expect(findByLabel(first, "Open full view")).not.toBeNull();
    expect(chatView("")).toBe("dock");
    first.unmount();

    // A fresh shell (a refresh) opens it the same way.
    const second = mount(shell());
    toggle(second, "Ask the agent");
    expect(findByLabel(second, "Open full view")).not.toBeNull();
    expect(findByLabel(second, "Open beside")).toBeNull();

    toggle(second, "Open full view");
    expect(chatView("")).toBe("full");
    second.unmount();
    store.save(null);
  });

  it("opens its sidebar over the page on a phone, and picking a page closes it", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("639px") || query.includes("760px"),
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const onNavigate = vi.fn();
    const mounted = mount(<BillingShell {...shellProps({ onNavigate })} />);
    const stage = () =>
      mounted.container
        .findOne((el) => el.getAttribute("data-app-sidebar") !== null)
        ?.getAttribute("data-app-sidebar");
    expect(stage()).toBeUndefined();
    expect(findByLabel(mounted, "Drafts")).toBeNull();

    act(() => findByLabel(mounted, "Open menu")?.click());
    expect(stage()).toBe("open");

    act(() => findByLabel(mounted, "Drafts")?.click());
    expect(onNavigate).toHaveBeenCalledWith("Drafts");
    expect(stage()).toBe("leaving");
    mounted.unmount();
    vi.unstubAllGlobals();
  });
});
