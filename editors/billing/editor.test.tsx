import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, useState, useSyncExternalStore } from "react";
import type { ComponentProps } from "react";
import { documentModelCreateDocument } from "document-model";
import type { PHDocument } from "document-model";
import { createInvoiceDocument } from "@powerhousedao/invoice/document-models/invoice";
import type { InvoiceDocument } from "@powerhousedao/invoice/document-models/invoice";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BILLING_PROTOCOL_VERSION } from "../../billing/protocol.js";
import type {
  BillingResult,
  Command,
  CommandOutput,
  SubmissionSummary,
  Workspace,
} from "../../billing/protocol.js";
import { buildSubmissionPayload } from "./lib/draftLinks.js";
import { mountReact } from "./components/testDom.js";
import type { FakeElement, MountedTree } from "./components/testDom.js";
import type * as DraftPageShellModule from "./components/DraftPageShell.js";
import type { DraftSubmissionLink } from "./types.js";

const mockSelectedNode =
  vi.fn<() => { id: string; name: string } | undefined>();
const mockSetSelectedNode = vi.fn();
const mockCloseNode = vi.fn();
const mockWorkspace = vi.fn<() => Workspace | null>();
const mockRunCommand =
  vi.fn<(command: Command) => Promise<BillingResult<CommandOutput>>>();
const mockDrafts = vi.fn<() => InvoiceDocument[]>();
const mockLinks = vi.fn<() => ReadonlyMap<string, DraftSubmissionLink>>();
const mockCreateDraft = vi.fn<() => Promise<string>>();
const mockBillingError = vi.fn<
  () => { code: "UNAUTHENTICATED" | "UNAVAILABLE"; message: string } | null
>(() => null);
const draftShellMounts: string[] = [];

/** Connect's query params, as the host navigation keeps them, with history. */
const routeStore = {
  entries: [{}] as Record<string, string>[],
  index: 0,
  listeners: new Set<() => void>(),
  get params(): Record<string, string> {
    return this.entries[this.index];
  },
  go(next: Record<string, string>, replace = false) {
    if (replace) {
      this.entries[this.index] = next;
    } else {
      this.entries = [...this.entries.slice(0, this.index + 1), next];
      this.index += 1;
    }
    for (const listener of this.listeners) listener();
  },
  back() {
    this.index = Math.max(0, this.index - 1);
    for (const listener of this.listeners) listener();
  },
  reset(initial: Record<string, string> = {}) {
    this.entries = [initial];
    this.index = 0;
  },
};

function mergeSearch(
  prev: Record<string, string>,
  update: Record<string, string | undefined>,
): Record<string, string> {
  const next = { ...prev };
  for (const [key, value] of Object.entries(update)) {
    if (value === undefined) delete next[key];
    else next[key] = value;
  }
  return next;
}

const mockSetSearchParams = vi.fn(
  (
    update: Record<string, string | undefined>,
    options?: { replace?: boolean },
  ) => {
    routeStore.go(mergeSearch(routeStore.params, update), options?.replace);
  },
);

vi.mock("@powerhousedao/reactor-browser", () => ({
  useSetPHAppConfig: vi.fn(),
  useRenownAuthAsync: () => ({
    state: "authenticated" as const,
    address: "0x1111111111111111111111111111111111111111",
    displayName: "Alice Chen",
    ensName: undefined,
    pending: false,
    error: null,
    login: vi.fn(),
  }),
  useSelectedNode: () => mockSelectedNode(),
  useSetSelectedNode:
    () =>
    (
      node: unknown,
      options?: { search?: Record<string, string>; replace?: boolean },
    ) => {
      mockSetSelectedNode(node, options);
      if (options?.search) routeStore.go(options.search, options.replace);
    },
  useCloseNode: () => mockCloseNode,
  useSearchParams: () =>
    useSyncExternalStore(
      (listener) => {
        routeStore.listeners.add(listener);
        return () => routeStore.listeners.delete(listener);
      },
      () => routeStore.params,
      () => routeStore.params,
    ),
  useSetSearchParams: () => mockSetSearchParams,
  useConnectionStates: () => new Map(),
  getPHStore: () => ({}),
  setAttachmentService: vi.fn(),
  useDispatch: () => [undefined, vi.fn()],
  useUserPermissions: () => ({ isAllowedToEditDocuments: false }),
  useSyncList: () => [],
  DriveCollectionId: { forDrive: (id: string) => id },
}));

vi.mock("./hooks/useBillingWorkspace.js", () => ({
  useBillingWorkspace: () => ({
    workspace: mockWorkspace(),
    loading: false,
    refreshing: false,
    error: mockBillingError(),
    endpointUrl: "http://localhost:4001/graphql",
    lastRefreshedAt: Date.now(),
    refresh: vi.fn(),
    runCommand: mockRunCommand,
  }),
}));

vi.mock("./components/SubmissionDetailView.js", () => ({
  SubmissionDetailView: (props: {
    detail: { id: string; status: string };
    hasLinkedDraft?: boolean;
    onStartCorrectionDraft?: (id: string, returnedBy?: string | null) => void;
  }) => (
    <div data-testid="submission-detail">
      Published invoice details
      <span>Status {props.detail.status}</span>
      {props.onStartCorrectionDraft ? (
        <button
          type="button"
          onClick={() =>
            props.onStartCorrectionDraft?.(props.detail.id, "Rita Reviewer")
          }
        >
          {props.hasLinkedDraft
            ? "Open draft to correct"
            : "Create corrected draft"}
        </button>
      ) : null}
    </div>
  ),
}));

vi.mock("./private/index.js", () => ({
  usePrivateWorkspace: () => ({
    drafts: mockDrafts(),
    locations: {},
    loading: false,
    error: null,
    sourceLabel: "Saved on this device",
    personalDriveId: null,
    create: mockCreateDraft,
    links: mockLinks(),
    recordSubmission: vi.fn(),
    settings: <span>Device-only storage settings</span>,
  }),
  DraftEditor: () => <div>Private draft editor</div>,
}));

vi.mock("./components/DraftPageShell.js", async (importOriginal) => {
  const actual = await importOriginal<typeof DraftPageShellModule>();
  return {
    DraftPageShell: (props: ComponentProps<typeof actual.DraftPageShell>) => {
      // Runs once per mount: a remount for another draft records again.
      useState(() => {
        draftShellMounts.push(props.draftId);
      });
      return <actual.DraftPageShell {...props} />;
    },
  };
});

import Editor from "./editor.js";

const NO_LINKS: ReadonlyMap<string, DraftSubmissionLink> = new Map();

function makeDriveDocument(): PHDocument {
  const base = documentModelCreateDocument();
  return {
    ...base,
    header: {
      ...base.header,
      id: "drive-org-1",
      name: "Powerhouse Billing",
      documentType: "powerhouse/document-drive",
    },
  };
}

function makeActiveWorkspace(): Workspace {
  return {
    protocol: BILLING_PROTOCOL_VERSION,
    driveId: "drive-org-1",
    phase: "active",
    me: {
      address: "0x1111111111111111111111111111111111111111",
      name: "Alice Chen",
      roles: ["contributor"],
      canBootstrap: false,
    },
    organization: { name: "Powerhouse", active: true },
    directory: null,
    mine: [],
    review: [],
    payments: [],
    serverTime: "2026-12-15T20:00:00.000Z",
  };
}

describe("Billing Drive App Editor", () => {
  let mounted: MountedTree | null = null;

  beforeEach(() => {
    mockSelectedNode.mockReset();
    mockSetSelectedNode.mockReset();
    mockCloseNode.mockReset();
    mockRunCommand.mockReset();
    mockDrafts.mockReset();
    mockDrafts.mockReturnValue([]);
    mockLinks.mockReturnValue(NO_LINKS);
    mockCreateDraft.mockReset();
    mockWorkspace.mockReturnValue(makeActiveWorkspace());
    mockBillingError.mockReturnValue(null);
    mockSetSearchParams.mockClear();
    routeStore.reset();
    routeStore.listeners.clear();
    draftShellMounts.length = 0;
  });

  afterEach(() => {
    mounted?.unmount();
    mounted = null;
  });

  it("renders Billing's own views inside the Billing shell when children is null", () => {
    mockSelectedNode.mockReturnValue(undefined);
    const html = renderToStaticMarkup(
      <Editor document={makeDriveDocument()}>{null}</Editor>,
    );

    expect(html).toContain('class="billing"');
    expect(html).toContain("bl-shell");
    expect(html).toContain("My invoices");
    expect(html).not.toContain("bl-drive-document");
    expect(html).not.toContain("<style");
  });

  it("opens a new, unconfigured drive straight on the setup flow, not Settings", () => {
    mockSelectedNode.mockReturnValue(undefined);
    const unconfigured = (canBootstrap: boolean): Workspace => ({
      ...makeActiveWorkspace(),
      phase: "unconfigured",
      me: { ...makeActiveWorkspace().me, roles: [], canBootstrap },
      organization: null,
    });

    mockWorkspace.mockReturnValue(unconfigured(true));
    const operator = renderToStaticMarkup(
      <Editor document={makeDriveDocument()}>{null}</Editor>,
    );
    expect(operator).toContain("Set up Billing · 1 of 3");
    expect(operator).toContain('aria-label="Set up"');
    expect(operator).not.toContain("Not configured");

    mockWorkspace.mockReturnValue(unconfigured(false));
    const guest = renderToStaticMarkup(
      <Editor document={makeDriveDocument()}>{null}</Editor>,
    );
    expect(guest).toContain("New invoice");
    expect(guest).not.toContain('aria-label="Set up"');
  });

  it.each(["local", "no-access", "pending-setup"])(
    "offers only private drafts and private settings in %s mode",
    (mode) => {
      const workspace = makeActiveWorkspace();
      if (mode === "no-access") {
        workspace.me = { ...workspace.me, roles: [] };
        workspace.organization = null;
      }
      if (mode === "pending-setup") workspace.phase = "setup";
      mockWorkspace.mockReturnValue(mode === "local" ? null : workspace);
      mounted = mountReact(
        <Editor document={makeDriveDocument()}>{null}</Editor>,
      );
      const root = mounted.container;
      expect(
        root.findOne((el) => el.getAttribute("aria-label") === "Drafts"),
      ).not.toBeNull();
      expect(root.textContent).toContain("New invoice");
      expect(
        root.findOne((el) => el.getAttribute("role") === "alert"),
      ).toBeNull();
      for (const name of ["My invoices", "Review", "Payments", "Set up"]) {
        expect(
          root.findOne((el) => el.getAttribute("aria-label") === name),
        ).toBeNull();
      }
      act(() =>
        root
          .findOne((el) => el.getAttribute("aria-label") === "Settings")
          ?.click(),
      );
      expect(root.textContent).toContain("Device-only storage settings");
      expect(root.textContent).not.toContain("People and access");
      expect(root.textContent).not.toContain("Organization");
      expect(mockRunCommand).not.toHaveBeenCalled();
    },
  );

  it("renders children (the open document's editor) inside the Billing shell and hides Billing's own views", () => {
    mockSelectedNode.mockReturnValue({
      id: "doc-42",
      name: "External Drive Note",
    });
    const html = renderToStaticMarkup(
      <Editor document={makeDriveDocument()}>
        <div data-testid="drive-doc-editor">Document Editor Body</div>
      </Editor>,
    );

    expect(html).toContain('class="billing"');
    expect(html).toContain("bl-shell");
    expect(html).toContain('aria-label="Billing sidebar"');
    expect(html).toContain("bl-drive-document");
    expect(html).toContain("Document Editor Body");
    expect(html).toContain("External Drive Note");
    expect(html).not.toContain("bl-summary");
    expect(html).not.toContain("<style");
  });

  it("renders the narrow former-member view with only their own submitted invoices, excluding foreign rows, queues, and drafts (ADR 0008, M5)", () => {
    mockSelectedNode.mockReturnValue(undefined);
    const privateDraft = createInvoiceDocument({
      global: { invoiceNo: "INV-PRIVATE-DRAFT", currency: "USD" },
    });
    mockDrafts.mockReturnValue([privateDraft]);

    const foreignSub: SubmissionSummary = {
      id: "sub-foreign-1",
      contributor: {
        address: "0x2222222222222222222222222222222222222222",
        name: "Bob Other",
      },
      invoiceNo: "INV-FOREIGN-99",
      issuerName: "Bob Co",
      currency: "USD",
      total: 4200,
      status: "ISSUED",
      submittedAt: "2026-12-11T10:00:00.000Z",
      updatedAt: "2026-12-12T10:00:00.000Z",
      payAfter: null,
      rejection: null,
      replaces: null,
      replacedBy: null,
      can: ["accept"],
    };

    mockWorkspace.mockReturnValue({
      protocol: BILLING_PROTOCOL_VERSION,
      driveId: "drive-org-1",
      phase: "active",
      me: {
        address: "0x1111111111111111111111111111111111111111",
        name: null,
        roles: [],
        canBootstrap: false,
        former: true,
      },
      organization: null,
      directory: null,
      mine: [
        {
          id: "sub-former-1",
          contributor: {
            address: "0x1111111111111111111111111111111111111111",
            name: "Alice Chen (former member)",
          },
          invoiceNo: "INV-FORMER-1",
          issuerName: "Alice Consulting",
          currency: "USD",
          total: 900,
          status: "PAYMENTSENT",
          submittedAt: "2026-12-10T10:00:00.000Z",
          updatedAt: "2026-12-12T10:00:00.000Z",
          payAfter: null,
          rejection: null,
          replaces: null,
          replacedBy: null,
          can: ["confirmReceipt"],
          problemActions: ["reportPaymentIssue"],
        },
        foreignSub,
      ],
      review: [{ ...foreignSub, id: "sub-rev-1", invoiceNo: "INV-REVIEW-Q" }],
      decided: [{ ...foreignSub, id: "sub-dec-1", invoiceNo: "INV-DECIDED-Q" }],
      payments: [{ ...foreignSub, id: "sub-pay-1", invoiceNo: "INV-PAY-Q" }],
      closedPayments: [
        {
          ...foreignSub,
          id: "sub-cls-1",
          invoiceNo: "INV-CLOSED-Q",
          status: "PAYMENTCLOSED",
        },
      ],
      serverTime: "2026-12-16T01:00:00.000Z",
    });

    const html = renderToStaticMarkup(
      <Editor document={makeDriveDocument()}>{null}</Editor>,
    );

    expect(html).toContain("Former member");
    expect(html).toContain("You are a former member of this organization");
    expect(html).toContain("INV-FORMER-1");
    expect(html).not.toContain("INV-FOREIGN-99");
    expect(html).not.toContain("INV-PRIVATE-DRAFT");
    expect(html).not.toContain("INV-REVIEW-Q");
    expect(html).not.toContain("INV-DECIDED-Q");
    expect(html).not.toContain("INV-PAY-Q");
    expect(html).not.toContain("INV-CLOSED-Q");
    expect(html).not.toContain("New invoice");
    expect(html).not.toContain('aria-label="Drafts"');
    expect(html).not.toContain('aria-label="Review"');
    expect(html).not.toContain('aria-label="Payments"');
  });

  it("reopens the linked private draft to correct a returned invoice, listing it once (ADR 0007 §2, C5, ticket 21)", async () => {
    mockSelectedNode.mockReturnValue(undefined);
    const draft = createInvoiceDocument({
      global: { invoiceNo: "INV-RET", currency: "USD" },
    });
    const returned: SubmissionSummary = {
      id: "sub-ret",
      contributor: {
        address: "0x1111111111111111111111111111111111111111",
        name: "Alice Chen",
      },
      invoiceNo: "INV-RET",
      issuerName: "Alice Co",
      currency: "USD",
      total: 500,
      status: "REJECTED",
      submittedAt: "2026-12-10T10:00:00.000Z",
      updatedAt: "2026-12-11T10:00:00.000Z",
      payAfter: null,
      rejection: { reason: "Fix the hours", final: false },
      replaces: null,
      replacedBy: null,
      can: [],
    };
    mockWorkspace.mockReturnValue({
      ...makeActiveWorkspace(),
      mine: [returned],
    });
    mockDrafts.mockReturnValue([draft]);
    const links: ReadonlyMap<string, DraftSubmissionLink> = new Map([
      [
        draft.header.id,
        {
          draftId: draft.header.id,
          submissionId: "sub-ret",
          submissionKey: "k",
          submittedAt: "2026-12-10T10:00:00.000Z",
          revision: 1,
        },
      ],
    ]);
    mockLinks.mockReturnValue(links);
    const { invoice } = buildSubmissionPayload(draft.state.global, []);
    mockRunCommand.mockResolvedValue({
      ok: true,
      data: {
        workspace: mockWorkspace()!,
        submission: {
          ...returned,
          documentId: "doc",
          payments: [],
          history: [],
          evidence: [],
          invoice: {
            ...invoice,
            totalPriceTaxExcl: 500,
            totalPriceTaxIncl: 500,
          },
        },
      },
    });

    mounted = mountReact(
      <Editor document={makeDriveDocument()}>{null}</Editor>,
    );
    const rows = mounted.container.findAll(
      (el) => el.tagName === "BUTTON" && el.textContent.includes("INV-RET"),
    );
    // One row: the submission, not a second "Draft" row.
    expect(rows).toHaveLength(1);

    await act(async () => {
      rows[0]?.click();
      await Promise.resolve();
    });
    const correct = mounted.container.findOne(
      (el) =>
        el.tagName === "BUTTON" && el.textContent === "Open draft to correct",
    );
    expect(correct).not.toBeNull();
    await act(async () => {
      correct?.click();
      await Promise.resolve();
    });

    expect(mockCreateDraft).not.toHaveBeenCalled();
    const text = mounted.container.textContent;
    expect(text).toContain("Private draft editor");
    expect(text).toContain("returned by Rita Reviewer");
    expect(text).toContain("Fix the hours");
  });

  it("shows a neutral 'not available to you' screen on FORBIDDEN getSubmission and preserves Decided by you tab on Back (H1, M4)", async () => {
    mockSelectedNode.mockReturnValue(undefined);
    const decidedSummary: SubmissionSummary = {
      id: "sub-dec-1",
      contributor: {
        address: "0x2222222222222222222222222222222222222222",
        name: "Bob",
      },
      invoiceNo: "INV-DEC-1",
      issuerName: "Bob Co",
      currency: "USD",
      total: 500,
      status: "REJECTED",
      submittedAt: "2026-12-10T10:00:00.000Z",
      updatedAt: "2026-12-11T10:00:00.000Z",
      payAfter: null,
      rejection: { reason: "Needs receipt", final: false },
      replaces: null,
      replacedBy: "sub-v2-unreadable",
      can: [],
    };
    mockWorkspace.mockReturnValue({
      ...makeActiveWorkspace(),
      me: {
        address: "0x1111111111111111111111111111111111111111",
        name: "Alice Reviewer",
        roles: ["reviewer"],
        canBootstrap: false,
      },
      review: [],
      decided: [decidedSummary],
    });
    mockRunCommand.mockResolvedValue({
      ok: false,
      error: {
        code: "FORBIDDEN",
        message: "You do not have access to this submission.",
      },
    });

    mounted = mountReact(
      <Editor document={makeDriveDocument()}>{null}</Editor>,
    );

    // Switch to Decided by you
    const decidedTab = mounted.container.findOne(
      (el) => el.tagName === "BUTTON" && el.textContent === "Decided by you",
    );
    expect(decidedTab).not.toBeNull();
    act(() => {
      decidedTab?.click();
    });
    expect(mounted.container.textContent).toContain("INV-DEC-1");

    // Open the decided submission -> server refuses with FORBIDDEN
    const openBtn = mounted.container.findOne(
      (el) => el.tagName === "BUTTON" && el.textContent.includes("INV-DEC-1"),
    );
    await act(async () => {
      openBtn?.click();
      await Promise.resolve();
    });

    // H1: Neutral refusal screen (not red error alert)
    expect(mounted.container.textContent).toContain(
      "This invoice is not available to you.",
    );
    const redCallout = mounted.container.findOne(
      (el) => el.getAttribute("data-tone") === "red",
    );
    expect(redCallout).toBeNull();

    // M4: Click Back to list -> returns directly to Decided by you tab
    const backBtn = mounted.container.findOne(
      (el) =>
        el.tagName === "BUTTON" && el.textContent.includes("Back to list"),
    );
    act(() => {
      backBtn?.click();
    });
    const activeDecidedTab = mounted.container.findOne(
      (el) =>
        el.tagName === "BUTTON" &&
        el.textContent === "Decided by you" &&
        el.getAttribute("aria-pressed") === "true",
    );
    expect(activeDecidedTab).not.toBeNull();
    expect(mounted.container.textContent).toContain("INV-DEC-1");

    // A detail already on screen must disappear on loss of workspace access.
    const { invoice } = buildSubmissionPayload(
      createInvoiceDocument().state.global,
      [],
    );
    mockRunCommand.mockResolvedValue({
      ok: true,
      data: {
        workspace: mockWorkspace()!,
        submission: {
          ...decidedSummary,
          documentId: "doc",
          payments: [],
          history: [],
          evidence: [],
          invoice: {
            ...invoice,
            totalPriceTaxExcl: 500,
            totalPriceTaxIncl: 500,
          },
        },
      },
    });
    await act(async () => {
      mounted!.container
        .findOne(
          (el) =>
            el.tagName === "BUTTON" && el.textContent.includes("INV-DEC-1"),
        )
        ?.click();
      await Promise.resolve();
    });
    expect(mounted.container.textContent).toContain(
      "Published invoice details",
    );
    mockWorkspace.mockReturnValue(null);
    mounted.rerender(<Editor document={makeDriveDocument()}>{null}</Editor>);
    expect(mounted.container.textContent).not.toContain(
      "Published invoice details",
    );
    expect(mounted.container.textContent).not.toContain("INV-DEC-1");
  });

  function summary(
    id: string,
    invoiceNo: string,
    overrides?: Partial<SubmissionSummary>,
  ): SubmissionSummary {
    return {
      id,
      contributor: {
        address: "0x1111111111111111111111111111111111111111",
        name: "Alice Chen",
      },
      invoiceNo,
      issuerName: "Alice Co",
      currency: "USD",
      total: 500,
      status: "ISSUED",
      submittedAt: "2026-12-10T10:00:00.000Z",
      updatedAt: "2026-12-11T10:00:00.000Z",
      payAfter: null,
      rejection: null,
      replaces: null,
      replacedBy: null,
      can: [],
      ...overrides,
    };
  }

  function detailResult(row: SubmissionSummary): BillingResult<CommandOutput> {
    const { invoice } = buildSubmissionPayload(
      createInvoiceDocument().state.global,
      [],
    );
    return {
      ok: true,
      data: {
        workspace: mockWorkspace()!,
        submission: {
          ...row,
          documentId: "doc",
          payments: [],
          history: [],
          evidence: [],
          invoice: {
            ...invoice,
            totalPriceTaxExcl: 500,
            totalPriceTaxIncl: 500,
          },
        },
      },
    };
  }

  function findByLabel(label: string) {
    return mounted!.container.findOne(
      (el) => el.getAttribute("aria-label") === label,
    );
  }

  function activeElement() {
    return (
      mounted!.container.ownerDocument as unknown as { activeElement: unknown }
    ).activeElement;
  }

  function pressEscape(target: FakeElement) {
    const EventCtor = (
      globalThis as unknown as {
        Event: new (
          type: string,
          init: { bubbles: boolean; cancelable: boolean },
        ) => { key?: string };
      }
    ).Event;
    const event = new EventCtor("keydown", { bubbles: true, cancelable: true });
    event.key = "Escape";
    act(() => {
      target.dispatchEvent(
        event as unknown as Parameters<FakeElement["dispatchEvent"]>[0],
      );
    });
  }

  it("keeps the page, tab and open invoice in the URL: Back closes the invoice, and a deep link or reload reopens it (C10)", async () => {
    mockSelectedNode.mockReturnValue(undefined);
    const row = summary("sub-1", "INV-URL-1");
    mockWorkspace.mockReturnValue({ ...makeActiveWorkspace(), mine: [row] });
    mockRunCommand.mockResolvedValue(detailResult(row));

    mounted = mountReact(
      <Editor document={makeDriveDocument()}>{null}</Editor>,
    );
    await act(async () => {
      findByLabel("Open INV-URL-1")?.click();
      await Promise.resolve();
    });
    expect(routeStore.params).toEqual({
      page: "my-invoices",
      invoice: "sub-1",
    });
    expect(mounted.container.textContent).toContain(
      "Published invoice details",
    );

    // Browser Back: the register returns.
    act(() => routeStore.back());
    expect(mounted.container.textContent).not.toContain(
      "Published invoice details",
    );
    expect(findByLabel("Open INV-URL-1")).not.toBeNull();

    // Forward / reload / deep link: the same invoice opens from the URL.
    mounted.unmount();
    mounted = null;
    mockRunCommand.mockClear();
    routeStore.reset({ page: "my-invoices", invoice: "sub-1" });
    await act(async () => {
      mounted = mountReact(
        <Editor document={makeDriveDocument()}>{null}</Editor>,
      );
      await Promise.resolve();
    });
    expect(mockRunCommand).toHaveBeenCalledWith({
      type: "getSubmission",
      submissionId: "sub-1",
    });
    expect(mounted!.container.textContent).toContain(
      "Published invoice details",
    );
  });

  it("keeps the Settings section and People/Policies tab across reload and writes tab changes to the URL (15b)", () => {
    mockSelectedNode.mockReturnValue(undefined);
    const base = makeActiveWorkspace();
    mockWorkspace.mockReturnValue({
      ...base,
      me: { ...base.me, roles: ["admin"] },
      directory: {
        name: "Powerhouse",
        active: true,
        revision: 7,
        members: [
          {
            address: base.me.address,
            name: "Alice Chen",
            roles: ["admin", "contributor"],
          },
          {
            address: "0x3333333333333333333333333333333333333333",
            name: "Claire Admin",
            roles: ["admin"],
          },
        ],
      },
      policies: {
        separateApproverAndPayer: true,
        adminRoleChangesNeedAnotherAdmin: false,
      },
      can: [
        "saveDirectory",
        "setPolicies",
        "directoryHistory",
        "changeOwnRoles",
        "requestPolicyOff",
      ],
    });
    routeStore.reset({ page: "settings", tab: "policies" });
    mounted = mountReact(
      <Editor document={makeDriveDocument()}>{null}</Editor>,
    );
    // A deep link or reload lands on Settings > People and access > Policies.
    expect(mounted.container.textContent).toContain(
      "Payment must be made by someone other than the approver",
    );
    expect(mounted.container.textContent).not.toContain("Members ·");

    const click = (label: string) =>
      act(() =>
        mounted!.container
          .findOne((el) => el.tagName === "BUTTON" && el.textContent === label)
          ?.click(),
      );

    click("Organization");
    expect(routeStore.params).toEqual({
      page: "settings",
      tab: "organization",
    });

    click("People and access");
    expect(routeStore.params).toEqual({ page: "settings", tab: "people" });

    click("Policies");
    expect(routeStore.params).toEqual({ page: "settings", tab: "policies" });

    // Reload: a fresh editor mounts with Policies still open.
    mounted.unmount();
    mounted = null;
    mounted = mountReact(
      <Editor document={makeDriveDocument()}>{null}</Editor>,
    );
    expect(mounted.container.textContent).toContain(
      "Payment must be made by someone other than the approver",
    );
    expect(mounted.container.textContent).not.toContain("Members ·");
  });

  it("opens a finance tab from a deep link and writes tab changes to the URL (C10)", () => {
    mockSelectedNode.mockReturnValue(undefined);
    const decided = summary("sub-d", "INV-DECIDED-URL", {
      status: "ACCEPTED",
    });
    mockWorkspace.mockReturnValue({
      ...makeActiveWorkspace(),
      me: { ...makeActiveWorkspace().me, roles: ["reviewer"] },
      review: [],
      decided: [decided],
    });
    routeStore.reset({ page: "review", tab: "decided" });
    mounted = mountReact(
      <Editor document={makeDriveDocument()}>{null}</Editor>,
    );
    const decidedTab = mounted.container.findOne(
      (el) => el.tagName === "BUTTON" && el.textContent === "Decided by you",
    );
    expect(decidedTab?.getAttribute("aria-pressed")).toBe("true");
    expect(mounted.container.textContent).toContain("INV-DECIDED-URL");

    act(() =>
      mounted!.container
        .findOne(
          (el) =>
            el.tagName === "BUTTON" && el.textContent === "Waiting for review",
        )
        ?.click(),
    );
    expect(routeStore.params).toEqual({ page: "review" });
    // A tab change replaces the history entry instead of adding one.
    expect(routeStore.entries).toHaveLength(1);
  });

  it("returns from an open drive document to the Billing page with the page in the URL (C10)", () => {
    mockSelectedNode.mockReturnValue({ id: "doc-9", name: "Note" });
    mounted = mountReact(
      <Editor document={makeDriveDocument()}>
        <div>Document Editor Body</div>
      </Editor>,
    );
    act(() => findByLabel("Drafts")?.click());
    expect(mockSetSelectedNode).toHaveBeenCalledWith(undefined, {
      search: { page: "drafts" },
    });
  });

  it("starts each page with its own default status filter and sort (D6)", () => {
    mockSelectedNode.mockReturnValue(undefined);
    mockWorkspace.mockReturnValue({
      ...makeActiveWorkspace(),
      me: { ...makeActiveWorkspace().me, roles: ["reviewer", "payments"] },
      review: [
        summary("r1", "INV-R1", { total: 900 }),
        summary("r2", "INV-R2", { total: 100 }),
      ],
      payments: [
        summary("p1", "INV-P1", { status: "ACCEPTED", total: 900 }),
        summary("p2", "INV-P2", { status: "PAYMENTSCHEDULED", total: 100 }),
      ],
    });
    mounted = mountReact(
      <Editor document={makeDriveDocument()}>{null}</Editor>,
    );
    const rows = () =>
      mounted!.container
        .findAll(
          (el) =>
            el.tagName === "BUTTON" &&
            (el.getAttribute("aria-label") ?? "").startsWith("Open INV-"),
        )
        .map((el) => el.getAttribute("aria-label"));
    expect(rows()).toEqual(["Open INV-R1", "Open INV-R2"]);
    act(() => findByLabel("Sort invoices")?.setInputValue("Lowest amount"));
    expect(rows()).toEqual(["Open INV-R2", "Open INV-R1"]);

    // Payments opens in queue order, not the sort chosen on Review.
    act(() => findByLabel("Payments")?.click());
    expect(rows()).toEqual(["Open INV-P1", "Open INV-P2"]);
    act(() => findByLabel("Filter by status")?.setInputValue("ACCEPTED"));
    expect(rows()).toEqual(["Open INV-P1"]);

    // Leaving and coming back clears the status filter.
    act(() => findByLabel("Review")?.click());
    act(() => findByLabel("Payments")?.click());
    expect(rows()).toEqual(["Open INV-P1", "Open INV-P2"]);
  });

  it("mounts a fresh draft page for each draft, so switching drafts never mixes state (D10)", () => {
    mockSelectedNode.mockReturnValue(undefined);
    const a = createInvoiceDocument({
      global: { invoiceNo: "INV-A", currency: "USD" },
    });
    const b = createInvoiceDocument({
      global: { invoiceNo: "INV-B", currency: "USD" },
    });
    mockDrafts.mockReturnValue([a, b]);
    routeStore.reset({ page: "drafts", draft: a.header.id });
    mounted = mountReact(
      <Editor document={makeDriveDocument()}>{null}</Editor>,
    );
    act(() => routeStore.go({ page: "drafts", draft: b.header.id }));
    expect(draftShellMounts).toEqual([a.header.id, b.header.id]);
  });

  it("closes a read-only invoice with Escape and with Back to list, returning focus to its row (A10)", async () => {
    mockSelectedNode.mockReturnValue(undefined);
    const row = summary("sub-esc", "INV-ESC");
    mockWorkspace.mockReturnValue({
      ...makeActiveWorkspace(),
      mine: [row, summary("sub-other", "INV-OTHER")],
    });
    mockRunCommand.mockResolvedValue(detailResult(row));
    mounted = mountReact(
      <Editor document={makeDriveDocument()}>{null}</Editor>,
    );
    await act(async () => {
      findByLabel("Open INV-ESC")?.click();
      await Promise.resolve();
    });
    const detail = mounted.container.findOne(
      (el) => el.getAttribute("data-testid") === "submission-detail",
    );
    expect(detail).not.toBeNull();
    pressEscape(detail!);
    expect(mounted.container.textContent).not.toContain(
      "Published invoice details",
    );
    expect(activeElement()).toBe(findByLabel("Open INV-ESC"));

    // Browser Back after opening again: focus returns to the row as well.
    await act(async () => {
      findByLabel("Open INV-ESC")?.click();
      await Promise.resolve();
    });
    act(() => routeStore.back());
    expect(activeElement()).toBe(findByLabel("Open INV-ESC"));
  });

  it("ignores Escape typed into a field of the open invoice (A10)", async () => {
    mockSelectedNode.mockReturnValue(undefined);
    const row = summary("sub-typing", "INV-TYPING");
    mockWorkspace.mockReturnValue({ ...makeActiveWorkspace(), mine: [row] });
    mockRunCommand.mockResolvedValue(detailResult(row));
    mounted = mountReact(
      <Editor document={makeDriveDocument()}>{null}</Editor>,
    );
    await act(async () => {
      findByLabel("Open INV-TYPING")?.click();
      await Promise.resolve();
    });
    const detail = mounted.container.findOne(
      (el) => el.getAttribute("data-testid") === "submission-detail",
    )!;
    const input = mounted.container.ownerDocument!.createElement("input");
    detail.appendChild(input);
    pressEscape(input);
    expect(mounted.container.textContent).toContain(
      "Published invoice details",
    );
  });

  it("fetches the open invoice again when its updatedAt changes in the workspace (A9)", async () => {
    mockSelectedNode.mockReturnValue(undefined);
    const row = summary("sub-live", "INV-LIVE", { status: "ACCEPTED" });
    mockWorkspace.mockReturnValue({ ...makeActiveWorkspace(), mine: [row] });
    mockRunCommand.mockResolvedValue(detailResult(row));
    mounted = mountReact(
      <Editor document={makeDriveDocument()}>{null}</Editor>,
    );
    await act(async () => {
      findByLabel("Open INV-LIVE")?.click();
      await Promise.resolve();
    });
    expect(mounted.container.textContent).toContain("Status ACCEPTED");
    expect(mockRunCommand).toHaveBeenCalledTimes(1);

    // A background refresh: same rows, but this invoice changed.
    const paid = {
      ...row,
      status: "PAYMENTSCHEDULED" as const,
      updatedAt: "2026-12-12T09:00:00.000Z",
    };
    mockWorkspace.mockReturnValue({ ...makeActiveWorkspace(), mine: [paid] });
    mockRunCommand.mockResolvedValue(detailResult(paid));
    await act(async () => {
      mounted!.rerender(<Editor document={makeDriveDocument()}>{null}</Editor>);
      await Promise.resolve();
    });
    expect(mockRunCommand).toHaveBeenCalledTimes(2);
    expect(mounted.container.textContent).toContain("Status PAYMENTSCHEDULED");

    // A refresh with no change to this invoice does not fetch it again.
    await act(async () => {
      mockWorkspace.mockReturnValue({
        ...makeActiveWorkspace(),
        mine: [paid],
      });
      mounted!.rerender(<Editor document={makeDriveDocument()}>{null}</Editor>);
      await Promise.resolve();
    });
    expect(mockRunCommand).toHaveBeenCalledTimes(2);
  });

  it("shows the sign-in prompt on every view, including Settings and an open invoice (B4)", async () => {
    mockSelectedNode.mockReturnValue(undefined);
    const row = summary("sub-b4", "INV-B4");
    mockWorkspace.mockReturnValue({ ...makeActiveWorkspace(), mine: [row] });
    mockRunCommand.mockResolvedValue(detailResult(row));
    mounted = mountReact(
      <Editor document={makeDriveDocument()}>{null}</Editor>,
    );
    await act(async () => {
      findByLabel("Open INV-B4")?.click();
      await Promise.resolve();
    });
    mockBillingError.mockReturnValue({
      code: "UNAUTHENTICATED",
      message: "Your Renown session expired.",
    });
    mockWorkspace.mockReturnValue(null);
    mounted.rerender(<Editor document={makeDriveDocument()}>{null}</Editor>);
    const signIn = () =>
      mounted!.container.findOne(
        (el) =>
          el.tagName === "BUTTON" && el.textContent === "Sign in with Renown",
      );
    expect(signIn()).not.toBeNull();
    expect(mounted.container.textContent).toContain(
      "Your Renown session expired.",
    );

    act(() => findByLabel("Settings")?.click());
    expect(mounted.container.textContent).toContain(
      "Device-only storage settings",
    );
    expect(signIn()).not.toBeNull();
    // The top bar says so too (D7).
    expect(mounted.container.textContent).toContain("Signed out");
  });

  it("keeps cached data on Settings when Billing is unavailable, with the last refresh time (B4, D7)", () => {
    mockSelectedNode.mockReturnValue(undefined);
    mockBillingError.mockReturnValue({
      code: "UNAVAILABLE",
      message: "Billing could not be reached.",
    });
    routeStore.reset({ page: "settings" });
    mounted = mountReact(
      <Editor document={makeDriveDocument()}>{null}</Editor>,
    );
    const text = mounted.container.textContent;
    expect(text).toContain("Showing cached data from");
    expect(text).toContain("Retry");
    const sync = mounted.container.findOne((el) => el.className === "ba-sync");
    expect(sync?.getAttribute("data-tone")).toBe("warn");
    expect(sync?.textContent).toContain("Offline");
  });

  it("tells the administrator to add the team after setup step 1, on the screen they land on (D12)", async () => {
    mockSelectedNode.mockReturnValue(undefined);
    const me = makeActiveWorkspace().me;
    mockWorkspace.mockReturnValue({
      ...makeActiveWorkspace(),
      phase: "unconfigured",
      me: { ...me, roles: [], canBootstrap: true },
      organization: null,
    });
    mockRunCommand.mockResolvedValue({
      ok: true,
      data: { workspace: mockWorkspace()! },
    });
    mounted = mountReact(
      <Editor document={makeDriveDocument()}>{null}</Editor>,
    );
    act(() =>
      mounted!.container
        .findOne((el) => el.getAttribute("placeholder") === "e.g. Powerhouse")
        ?.setInputValue("Powerhouse"),
    );
    await act(async () => {
      mounted!.container
        .findOne(
          (el) =>
            el.tagName === "BUTTON" &&
            el.textContent.includes("Assign administrator"),
        )
        ?.click();
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });

    // The refreshed workspace: setup phase, this account is the administrator.
    mockWorkspace.mockReturnValue({
      ...makeActiveWorkspace(),
      phase: "setup",
      me: { ...me, roles: ["admin"], canBootstrap: true },
      organization: { name: "Powerhouse", active: false },
      directory: {
        name: "Powerhouse",
        active: false,
        revision: 1,
        members: [
          { address: me.address, name: "Alice Chen", roles: ["admin"] },
        ],
      },
      can: ["saveDirectory"],
    });
    mounted.rerender(<Editor document={makeDriveDocument()}>{null}</Editor>);
    expect(mounted.container.textContent).toContain(
      "Administrator assigned for Powerhouse. Now add your team and activate Billing.",
    );
  });

  it("tells another member who continues setup when a different wallet was made administrator (D12)", async () => {
    mockSelectedNode.mockReturnValue(undefined);
    const me = makeActiveWorkspace().me;
    mockWorkspace.mockReturnValue({
      ...makeActiveWorkspace(),
      phase: "unconfigured",
      me: { ...me, roles: [], canBootstrap: true },
      organization: null,
    });
    mockRunCommand.mockResolvedValue({
      ok: true,
      data: { workspace: mockWorkspace()! },
    });
    mounted = mountReact(
      <Editor document={makeDriveDocument()}>{null}</Editor>,
    );
    const field = (placeholder: string) =>
      mounted!.container.findOne(
        (el) => el.getAttribute("placeholder") === placeholder,
      );
    act(() => field("e.g. Powerhouse")?.setInputValue("Powerhouse"));
    act(() => field("Full name")?.setInputValue("Rita Admin"));
    act(() =>
      field("0x…")?.setInputValue("0x3333333333333333333333333333333333333333"),
    );
    await act(async () => {
      mounted!.container
        .findOne(
          (el) =>
            el.tagName === "BUTTON" &&
            el.textContent.includes("Assign administrator"),
        )
        ?.click();
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
    mockWorkspace.mockReturnValue({
      ...makeActiveWorkspace(),
      phase: "setup",
      me: { ...me, roles: [], canBootstrap: true },
      organization: { name: "Powerhouse", active: false },
    });
    mounted.rerender(<Editor document={makeDriveDocument()}>{null}</Editor>);
    const text = mounted.container.textContent;
    expect(text).toContain(
      "Administrator assigned for Powerhouse. Rita Admin can now sign in to add the team and activate Billing.",
    );
    expect(text).not.toContain("Continue setup in People and access");
  });

  it("shows only the finance summary tiles for the queues a reviewer holds (D13)", () => {
    mockSelectedNode.mockReturnValue(undefined);
    mockWorkspace.mockReturnValue({
      ...makeActiveWorkspace(),
      me: { ...makeActiveWorkspace().me, roles: ["reviewer"] },
      review: [summary("r1", "INV-R1")],
    });
    mounted = mountReact(
      <Editor document={makeDriveDocument()}>{null}</Editor>,
    );
    const tiles = mounted.container.findOne(
      (el) => el.className === "bl-summary",
    );
    expect(tiles?.getAttribute("data-tiles")).toBe("1");
    expect(tiles?.textContent).toContain("In review");
    expect(tiles?.textContent).not.toContain("To schedule");
    expect(tiles?.textContent).not.toContain("In transit");
  });
});

describe("Billing package CSS", () => {
  const repoRoot = resolve(import.meta.dirname, "../..");

  it("imports Billing tokens and app CSS from root style.css after Connect's Tailwind import", () => {
    const styleCss = readFileSync(resolve(repoRoot, "style.css"), "utf8");
    const layerIdx = styleCss.indexOf(
      "@layer properties, theme, base, components, external-packages, utilities;",
    );
    const tailwindIdx = styleCss.indexOf('@import "tailwindcss";');
    const connectIdx = styleCss.indexOf(
      '@import "@powerhousedao/connect/tailwind.css";',
    );
    const tokensIdx = styleCss.indexOf('@import "./design-system/tokens.css";');
    const billingIdx = styleCss.indexOf(
      '@import "./design-system/billing.css";',
    );

    expect(layerIdx).toBeGreaterThanOrEqual(0);
    expect(tailwindIdx).toBeGreaterThan(layerIdx);
    expect(connectIdx).toBeGreaterThan(tailwindIdx);
    expect(tokensIdx).toBeGreaterThan(connectIdx);
    expect(billingIdx).toBeGreaterThan(tokensIdx);
  });

  it("keeps Billing tokens, dark mode support, and bl- classes in design-system CSS", () => {
    const tokensCss = readFileSync(
      resolve(repoRoot, "design-system/tokens.css"),
      "utf8",
    );
    const billingCss = readFileSync(
      resolve(repoRoot, "design-system/billing.css"),
      "utf8",
    );

    expect(tokensCss).toContain(".dark .billing");
    expect(tokensCss).toContain(".billing:not([data-theme])");
    expect(tokensCss).toContain("--bl-surface:");
    expect(billingCss).toContain(".billing .bl-shell");
    expect(billingCss).toContain(".billing .bl-table");
    expect(billingCss).toContain(".billing .bl-drive-document");
  });
});
