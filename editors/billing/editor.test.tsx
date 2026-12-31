import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, useState, useSyncExternalStore } from "react";
import type { ComponentProps } from "react";
import { documentModelCreateDocument } from "document-model";
import type { PHDocument } from "document-model";
import { createInvoiceDocument } from "@powerhousedao/invoice/document-models/invoice";
import type { InvoiceDocument } from "@powerhousedao/invoice/document-models/invoice";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  BillingResult,
  Command,
  CommandOutput,
  SubmissionSummary,
  Workspace,
} from "../../billing/protocol.js";
import { buildSubmissionPayload } from "./lib/draftLinks.js";
import type { FakeElement, MountedTree } from "./components/testDom.js";
import {
  ALICE,
  BOB,
  CLAIRE,
  findButton,
  findByLabel as findLabel,
  makeSummary,
  makeWorkspace,
  mount,
} from "./components/test-fixtures.js";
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
const mockDeleteDraft = vi.fn<(draftId: string) => Promise<void>>();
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

// It follows Connect's store, which the mock above leaves out; it has its own tests.
vi.mock("./lib/drive-app-install.js", () => ({
  startDriveAppInstall: () => {},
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
    deleteDraft: mockDeleteDraft,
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

const makeActiveWorkspace = makeWorkspace;

function summary(
  id: string,
  invoiceNo: string,
  overrides?: Partial<SubmissionSummary>,
): SubmissionSummary {
  return makeSummary({ id, invoiceNo, total: 500, ...overrides });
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
        invoice: { ...invoice, totalPriceTaxExcl: 500, totalPriceTaxIncl: 500 },
      },
    },
  };
}

const editorElement = () => (
  <Editor document={makeDriveDocument()}>{null}</Editor>
);

/** The Editor on the Billing drive, unmounted after the test. */
const mountEditor = () => mount(editorElement());

const findByLabel = (tree: MountedTree, label: string) =>
  findLabel(tree, label);

/** Opens an invoice row from a list, letting the detail request settle. */
async function openInvoice(tree: MountedTree, label: string) {
  await act(async () => {
    findByLabel(tree, label)?.click();
    await Promise.resolve();
  });
}

function activeElement(tree: MountedTree) {
  return (tree.container.ownerDocument as unknown as { activeElement: unknown })
    .activeElement;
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

describe("Billing Drive App Editor", () => {
  beforeEach(() => {
    mockSelectedNode.mockReset();
    mockSelectedNode.mockReturnValue(undefined);
    mockSetSelectedNode.mockReset();
    mockCloseNode.mockReset();
    mockRunCommand.mockReset();
    mockDrafts.mockReset();
    mockDrafts.mockReturnValue([]);
    mockLinks.mockReturnValue(NO_LINKS);
    mockCreateDraft.mockReset();
    mockDeleteDraft.mockReset();
    mockWorkspace.mockReturnValue(makeActiveWorkspace());
    mockBillingError.mockReturnValue(null);
    mockSetSearchParams.mockClear();
    routeStore.reset();
    routeStore.listeners.clear();
    draftShellMounts.length = 0;
  });

  it("renders Billing's own views inside the Billing shell when children is null", () => {
    const html = renderToStaticMarkup(editorElement());

    expect(html).toContain('class="billing"');
    expect(html).toContain("bl-shell");
    expect(html).toContain("My invoices");
    expect(html).not.toContain("bl-drive-document");
    expect(html).not.toContain("<style");
  });

  it("opens a new, unconfigured drive straight on the setup flow, not Settings", () => {
    const unconfigured = (canBootstrap: boolean): Workspace => ({
      ...makeActiveWorkspace(),
      phase: "unconfigured",
      me: { ...makeActiveWorkspace().me, roles: [], canBootstrap },
      organization: null,
    });

    mockWorkspace.mockReturnValue(unconfigured(true));
    const operator = renderToStaticMarkup(editorElement());
    expect(operator).toContain("Set up Billing · 1 of 3");
    expect(operator).toContain('aria-label="Set up"');
    expect(operator).not.toContain("Not configured");

    mockWorkspace.mockReturnValue(unconfigured(false));
    const guest = renderToStaticMarkup(editorElement());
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
      const tree = mountEditor();
      const root = tree.container;
      expect(findByLabel(tree, "Drafts")).not.toBeNull();
      expect(root.textContent).toContain("New invoice");
      expect(
        root.findOne((el) => el.getAttribute("role") === "alert"),
      ).toBeNull();
      for (const name of ["My invoices", "Review", "Payments", "Set up"]) {
        expect(findByLabel(tree, name)).toBeNull();
      }
      act(() => findByLabel(tree, "Settings")?.click());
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

  it("renders the narrow former-member view with only their own submitted invoices, excluding foreign rows, queues, and drafts (ADR 0008)", () => {
    mockDrafts.mockReturnValue([
      createInvoiceDocument({
        global: { invoiceNo: "INV-PRIVATE-DRAFT", currency: "USD" },
      }),
    ]);
    const foreign = summary("sub-foreign-1", "INV-FOREIGN-99", {
      contributor: { address: BOB, name: "Bob Other" },
      total: 4200,
      can: ["accept"],
    });
    mockWorkspace.mockReturnValue({
      ...makeActiveWorkspace(),
      me: {
        address: ALICE,
        name: null,
        roles: [],
        canBootstrap: false,
        former: true,
      },
      organization: null,
      mine: [
        summary("sub-former-1", "INV-FORMER-1", {
          contributor: { address: ALICE, name: "Alice Chen (former member)" },
          total: 900,
          status: "PAYMENTSENT",
          can: ["confirmReceipt"],
          problemActions: ["reportPaymentIssue"],
        }),
        foreign,
      ],
      review: [{ ...foreign, id: "sub-rev-1", invoiceNo: "INV-REVIEW-Q" }],
      decided: [{ ...foreign, id: "sub-dec-1", invoiceNo: "INV-DECIDED-Q" }],
      payments: [{ ...foreign, id: "sub-pay-1", invoiceNo: "INV-PAY-Q" }],
      closedPayments: [
        {
          ...foreign,
          id: "sub-cls-1",
          invoiceNo: "INV-CLOSED-Q",
          status: "PAYMENTCLOSED",
        },
      ],
    });

    const html = renderToStaticMarkup(editorElement());

    expect(html).toContain("Former member");
    expect(html).toContain("You are a former member of this organization");
    expect(html).toContain("INV-FORMER-1");
    for (const hidden of [
      "INV-FOREIGN-99",
      "INV-PRIVATE-DRAFT",
      "INV-REVIEW-Q",
      "INV-DECIDED-Q",
      "INV-PAY-Q",
      "INV-CLOSED-Q",
      "New invoice",
      'aria-label="Drafts"',
      'aria-label="Review"',
      'aria-label="Payments"',
    ]) {
      expect(html).not.toContain(hidden);
    }
  });

  it("reopens the linked private draft to correct a returned invoice, listing it once (ADR 0007 §2)", async () => {
    const draft = createInvoiceDocument({
      global: { invoiceNo: "INV-RET", currency: "USD" },
    });
    const returned = summary("sub-ret", "INV-RET", {
      status: "REJECTED",
      rejection: { reason: "Fix the hours", final: false },
    });
    mockWorkspace.mockReturnValue({
      ...makeActiveWorkspace(),
      mine: [returned],
    });
    mockDrafts.mockReturnValue([draft]);
    mockLinks.mockReturnValue(
      new Map([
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
      ]),
    );
    mockRunCommand.mockResolvedValue(detailResult(returned));

    const tree = mountEditor();
    // One row: the submission, not a second "Draft" row.
    expect(
      tree.container.findAll(
        (el) => el.tagName === "BUTTON" && el.textContent.includes("INV-RET"),
      ),
    ).toHaveLength(1);

    await openInvoice(tree, "Open INV-RET");
    const correct = findButton(tree, "Open draft to correct", true);
    expect(correct).not.toBeNull();
    await act(async () => {
      correct?.click();
      await Promise.resolve();
    });

    expect(mockCreateDraft).not.toHaveBeenCalled();
    const text = tree.container.textContent;
    expect(text).toContain("Private draft editor");
    expect(text).toContain("returned by Rita Reviewer");
    expect(text).toContain("Fix the hours");
  });

  it("deletes a private draft from My invoices after confirming, and says so (ticket 41)", async () => {
    const draft = createInvoiceDocument({
      global: { invoiceNo: "INV-DRAFT", currency: "USD" },
    });
    mockDrafts.mockReturnValue([draft]);
    mockDeleteDraft.mockResolvedValue(undefined);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const tree = mountEditor();
    const control = findLabel(tree, "Delete draft INV-DRAFT");
    expect(control).not.toBeNull();
    act(() => control?.click());
    expect(tree.container.textContent).not.toContain("Private draft editor");
    const confirm = tree.container
      .findAll(
        (el) =>
          el.tagName === "BUTTON" && el.textContent.includes("Delete draft"),
      )
      .at(-1);
    await act(async () => {
      confirm?.click();
      await Promise.resolve();
    });
    expect(mockDeleteDraft).toHaveBeenCalledWith(draft.header.id);
    expect(tree.container.textContent).toContain('Draft "INV-DRAFT" deleted.');

    // The notice is brief: it is still there just before 5 seconds, then gone.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4900);
    });
    expect(tree.container.textContent).toContain('Draft "INV-DRAFT" deleted.');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(tree.container.textContent).not.toContain(
      'Draft "INV-DRAFT" deleted.',
    );
    vi.useRealTimers();
  });

  it("shows a neutral 'not available to you' screen on FORBIDDEN getSubmission, keeps Decided by you on Back, and drops an open detail when workspace access is lost", async () => {
    const decided = summary("sub-dec-1", "INV-DEC-1", {
      contributor: { address: BOB, name: "Bob" },
      status: "REJECTED",
      rejection: { reason: "Needs receipt", final: false },
      replacedBy: "sub-v2-unreadable",
    });
    mockWorkspace.mockReturnValue({
      ...makeActiveWorkspace(),
      me: {
        address: ALICE,
        name: "Alice Reviewer",
        roles: ["reviewer"],
        canBootstrap: false,
      },
      decided: [decided],
    });
    mockRunCommand.mockResolvedValue({
      ok: false,
      error: {
        code: "FORBIDDEN",
        message: "You do not have access to this submission.",
      },
    });
    const tree = mountEditor();

    const decidedTab = findButton(tree, "Decided by you", true);
    expect(decidedTab).not.toBeNull();
    act(() => decidedTab?.click());
    expect(tree.container.textContent).toContain("INV-DEC-1");

    await openInvoice(tree, "Open INV-DEC-1");
    // The refusal is neutral, not a red error alert.
    expect(tree.container.textContent).toContain(
      "This invoice is not available to you.",
    );
    expect(
      tree.container.findOne((el) => el.getAttribute("data-tone") === "red"),
    ).toBeNull();

    // Back to list returns directly to the Decided by you tab.
    act(() => findButton(tree, "Back to list")?.click());
    expect(
      tree.container.findOne(
        (el) =>
          el.tagName === "BUTTON" &&
          el.textContent === "Decided by you" &&
          el.getAttribute("aria-pressed") === "true",
      ),
    ).not.toBeNull();
    expect(tree.container.textContent).toContain("INV-DEC-1");

    // A detail already on screen must disappear on loss of workspace access.
    mockRunCommand.mockResolvedValue(detailResult(decided));
    await openInvoice(tree, "Open INV-DEC-1");
    expect(tree.container.textContent).toContain("Published invoice details");
    mockWorkspace.mockReturnValue(null);
    tree.rerender(editorElement());
    expect(tree.container.textContent).not.toContain(
      "Published invoice details",
    );
    expect(tree.container.textContent).not.toContain("INV-DEC-1");
  });

  it("keeps the page, tab and open invoice in the URL: Back closes the invoice, and a deep link or reload reopens it", async () => {
    const row = summary("sub-1", "INV-URL-1");
    mockWorkspace.mockReturnValue({ ...makeActiveWorkspace(), mine: [row] });
    mockRunCommand.mockResolvedValue(detailResult(row));

    const tree = mountEditor();
    await openInvoice(tree, "Open INV-URL-1");
    expect(routeStore.params).toEqual({
      page: "my-invoices",
      invoice: "sub-1",
    });
    expect(tree.container.textContent).toContain("Published invoice details");

    // Browser Back: the register returns.
    act(() => routeStore.back());
    expect(tree.container.textContent).not.toContain(
      "Published invoice details",
    );
    expect(findByLabel(tree, "Open INV-URL-1")).not.toBeNull();

    // Forward / reload / deep link: the same invoice opens from the URL.
    tree.unmount();
    mockRunCommand.mockClear();
    routeStore.reset({ page: "my-invoices", invoice: "sub-1" });
    let reloaded!: MountedTree;
    await act(async () => {
      reloaded = mountEditor();
      await Promise.resolve();
    });
    expect(mockRunCommand).toHaveBeenCalledWith({
      type: "getSubmission",
      submissionId: "sub-1",
    });
    expect(reloaded.container.textContent).toContain(
      "Published invoice details",
    );
  });

  it("keeps the Settings section and People/Policies tab across reload and writes tab changes to the URL", () => {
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
          { address: CLAIRE, name: "Claire Admin", roles: ["admin"] },
        ],
      },
      policies: {
        separateApproverAndPayer: true,
        adminRoleChangesNeedAnotherAdmin: false,
        ownInvoiceNeedsAnotherReviewer: true,
        ownInvoiceNeedsAnotherPayer: true,
      },
      can: [
        "saveDirectory",
        "setPolicies",
        "directoryHistory",
        "changeOwnRoles",
        "requestPolicyOff",
      ],
    });
    const separation =
      "Payment must be made by someone other than the approver";
    routeStore.reset({ page: "settings", tab: "policies" });
    const tree = mountEditor();
    // A deep link or reload lands on Settings > People and access > Policies.
    expect(tree.container.textContent).toContain(separation);
    expect(tree.container.textContent).not.toContain("Members ·");

    const click = (label: string) =>
      act(() => findButton(tree, label, true)?.click());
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
    tree.unmount();
    const reloaded = mountEditor();
    expect(reloaded.container.textContent).toContain(separation);
    expect(reloaded.container.textContent).not.toContain("Members ·");
  });

  it("opens a finance tab from a deep link and writes tab changes to the URL", () => {
    mockWorkspace.mockReturnValue({
      ...makeActiveWorkspace(),
      me: { ...makeActiveWorkspace().me, roles: ["reviewer"] },
      decided: [summary("sub-d", "INV-DECIDED-URL", { status: "ACCEPTED" })],
    });
    routeStore.reset({ page: "review", tab: "decided" });
    const tree = mountEditor();
    expect(
      findButton(tree, "Decided by you", true)?.getAttribute("aria-pressed"),
    ).toBe("true");
    expect(tree.container.textContent).toContain("INV-DECIDED-URL");

    act(() => findButton(tree, "Waiting for review", true)?.click());
    expect(routeStore.params).toEqual({ page: "review" });
    // A tab change replaces the history entry instead of adding one.
    expect(routeStore.entries).toHaveLength(1);
  });

  it("returns from an open drive document to the Billing page with the page in the URL", () => {
    mockSelectedNode.mockReturnValue({ id: "doc-9", name: "Note" });
    const tree = mount(
      <Editor document={makeDriveDocument()}>
        <div>Document Editor Body</div>
      </Editor>,
    );
    act(() => findByLabel(tree, "Drafts")?.click());
    expect(mockSetSelectedNode).toHaveBeenCalledWith(undefined, {
      search: { page: "drafts" },
    });
  });

  it("starts each page with its own default status filter and sort", () => {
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
    const tree = mountEditor();
    const rows = () =>
      tree.container
        .findAll(
          (el) =>
            el.tagName === "BUTTON" &&
            (el.getAttribute("aria-label") ?? "").startsWith("Open INV-"),
        )
        .map((el) => el.getAttribute("aria-label"));
    expect(rows()).toEqual(["Open INV-R1", "Open INV-R2"]);
    act(() =>
      findByLabel(tree, "Sort invoices")?.setInputValue("Lowest amount"),
    );
    expect(rows()).toEqual(["Open INV-R2", "Open INV-R1"]);

    // Payments opens in queue order, not the sort chosen on Review.
    act(() => findByLabel(tree, "Payments")?.click());
    expect(rows()).toEqual(["Open INV-P1", "Open INV-P2"]);
    act(() => findByLabel(tree, "Filter by status")?.setInputValue("ACCEPTED"));
    expect(rows()).toEqual(["Open INV-P1"]);

    // Leaving and coming back clears the status filter.
    act(() => findByLabel(tree, "Review")?.click());
    act(() => findByLabel(tree, "Payments")?.click());
    expect(rows()).toEqual(["Open INV-P1", "Open INV-P2"]);
  });

  it("mounts a fresh draft page for each draft, so switching drafts never mixes state", () => {
    const a = createInvoiceDocument({
      global: { invoiceNo: "INV-A", currency: "USD" },
    });
    const b = createInvoiceDocument({
      global: { invoiceNo: "INV-B", currency: "USD" },
    });
    mockDrafts.mockReturnValue([a, b]);
    routeStore.reset({ page: "drafts", draft: a.header.id });
    mountEditor();
    act(() => routeStore.go({ page: "drafts", draft: b.header.id }));
    expect(draftShellMounts).toEqual([a.header.id, b.header.id]);
  });

  it("closes a read-only invoice with Escape and with Back to list, returning focus to its row", async () => {
    const row = summary("sub-esc", "INV-ESC");
    mockWorkspace.mockReturnValue({
      ...makeActiveWorkspace(),
      mine: [row, summary("sub-other", "INV-OTHER")],
    });
    mockRunCommand.mockResolvedValue(detailResult(row));
    const tree = mountEditor();
    await openInvoice(tree, "Open INV-ESC");
    const detail = tree.container.findOne(
      (el) => el.getAttribute("data-testid") === "submission-detail",
    );
    expect(detail).not.toBeNull();
    pressEscape(detail!);
    expect(tree.container.textContent).not.toContain(
      "Published invoice details",
    );
    expect(activeElement(tree)).toBe(findByLabel(tree, "Open INV-ESC"));

    // Browser Back after opening again: focus returns to the row as well.
    await openInvoice(tree, "Open INV-ESC");
    act(() => routeStore.back());
    expect(activeElement(tree)).toBe(findByLabel(tree, "Open INV-ESC"));
  });

  it("ignores Escape typed into a field of the open invoice", async () => {
    const row = summary("sub-typing", "INV-TYPING");
    mockWorkspace.mockReturnValue({ ...makeActiveWorkspace(), mine: [row] });
    mockRunCommand.mockResolvedValue(detailResult(row));
    const tree = mountEditor();
    await openInvoice(tree, "Open INV-TYPING");
    const detail = tree.container.findOne(
      (el) => el.getAttribute("data-testid") === "submission-detail",
    )!;
    const input = tree.container.ownerDocument!.createElement("input");
    detail.appendChild(input);
    pressEscape(input);
    expect(tree.container.textContent).toContain("Published invoice details");
  });

  it("fetches the open invoice again when its updatedAt changes in the workspace", async () => {
    const row = summary("sub-live", "INV-LIVE", { status: "ACCEPTED" });
    mockWorkspace.mockReturnValue({ ...makeActiveWorkspace(), mine: [row] });
    mockRunCommand.mockResolvedValue(detailResult(row));
    const tree = mountEditor();
    await openInvoice(tree, "Open INV-LIVE");
    expect(tree.container.textContent).toContain("Status ACCEPTED");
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
      tree.rerender(editorElement());
      await Promise.resolve();
    });
    expect(mockRunCommand).toHaveBeenCalledTimes(2);
    expect(tree.container.textContent).toContain("Status PAYMENTSCHEDULED");

    // A refresh with no change to this invoice does not fetch it again.
    await act(async () => {
      mockWorkspace.mockReturnValue({
        ...makeActiveWorkspace(),
        mine: [paid],
      });
      tree.rerender(editorElement());
      await Promise.resolve();
    });
    expect(mockRunCommand).toHaveBeenCalledTimes(2);
  });

  it("shows the sign-in prompt on every view, including Settings and an open invoice", async () => {
    const row = summary("sub-b4", "INV-B4");
    mockWorkspace.mockReturnValue({ ...makeActiveWorkspace(), mine: [row] });
    mockRunCommand.mockResolvedValue(detailResult(row));
    const tree = mountEditor();
    await openInvoice(tree, "Open INV-B4");
    mockBillingError.mockReturnValue({
      code: "UNAUTHENTICATED",
      message: "Your Renown session expired.",
    });
    mockWorkspace.mockReturnValue(null);
    tree.rerender(editorElement());
    const signIn = () => findButton(tree, "Sign in with Renown", true);
    expect(signIn()).not.toBeNull();
    expect(tree.container.textContent).toContain(
      "Your Renown session expired.",
    );

    act(() => findByLabel(tree, "Settings")?.click());
    expect(tree.container.textContent).toContain(
      "Device-only storage settings",
    );
    expect(signIn()).not.toBeNull();
    // The top bar says so too.
    expect(tree.container.textContent).toContain("Signed out");
  });

  it("keeps cached data on Settings when Billing is unavailable, with the last refresh time", () => {
    mockBillingError.mockReturnValue({
      code: "UNAVAILABLE",
      message: "Billing could not be reached.",
    });
    routeStore.reset({ page: "settings" });
    const tree = mountEditor();
    const text = tree.container.textContent;
    expect(text).toContain("Showing what was loaded at");
    expect(text).toContain("Retry");
    const sync = tree.container.findOne((el) => el.className === "ba-sync");
    expect(sync?.getAttribute("data-tone")).toBe("warn");
    expect(sync?.textContent).toContain("Not up to date");
  });

  describe("after assigning the first administrator (setup step 1)", () => {
    const me = makeActiveWorkspace().me;
    const setupWorkspace = (roles: Workspace["me"]["roles"]): Workspace => ({
      ...makeActiveWorkspace(),
      phase: "setup",
      me: { ...me, roles, canBootstrap: true },
      organization: { name: "Powerhouse", active: false },
    });

    /** Fills the setup form, assigns, then shows the refreshed workspace. */
    async function assign(fill: Record<string, string>, refreshed: Workspace) {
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
      const tree = mountEditor();
      for (const [placeholder, value] of Object.entries(fill)) {
        act(() =>
          tree.container
            .findOne((el) => el.getAttribute("placeholder") === placeholder)
            ?.setInputValue(value),
        );
      }
      await act(async () => {
        findButton(tree, "Assign administrator")?.click();
        for (let i = 0; i < 5; i += 1) await Promise.resolve();
      });
      mockWorkspace.mockReturnValue(refreshed);
      tree.rerender(editorElement());
      return tree.container.textContent;
    }

    it("tells the administrator to add the team, on the screen they land on", async () => {
      const text = await assign(
        { "e.g. Powerhouse": "Powerhouse" },
        {
          ...setupWorkspace(["admin"]),
          directory: {
            name: "Powerhouse",
            active: false,
            revision: 1,
            members: [
              { address: me.address, name: "Alice Chen", roles: ["admin"] },
            ],
          },
          can: ["saveDirectory"],
        },
      );
      expect(text).toContain(
        "Administrator assigned for Powerhouse. Now add your team and activate Billing.",
      );
    });

    it("tells another member who continues setup when a different wallet was made administrator", async () => {
      const text = await assign(
        {
          "e.g. Powerhouse": "Powerhouse",
          "Full name": "Rita Admin",
          "0x…": CLAIRE,
        },
        setupWorkspace([]),
      );
      expect(text).toContain(
        "Administrator assigned for Powerhouse. Rita Admin can now sign in to add the team and activate Billing.",
      );
      expect(text).not.toContain("Continue setup in People and access");
    });
  });

  it("shows only the finance summary tiles for the queues a reviewer holds", () => {
    mockWorkspace.mockReturnValue({
      ...makeActiveWorkspace(),
      me: { ...makeActiveWorkspace().me, roles: ["reviewer"] },
      review: [summary("r1", "INV-R1")],
    });
    const tree = mountEditor();
    const tiles = tree.container.findOne((el) => el.className === "bl-summary");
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
