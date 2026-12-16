import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act } from "react";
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
import type { MountedTree } from "./components/testDom.js";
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
  useSetSelectedNode: () => mockSetSelectedNode,
  useCloseNode: () => mockCloseNode,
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
    error: null,
    endpointUrl: "http://localhost:4001/graphql",
    lastRefreshedAt: Date.now(),
    refresh: vi.fn(),
    runCommand: mockRunCommand,
  }),
}));

vi.mock("./components/SubmissionDetailView.js", () => ({
  SubmissionDetailView: (props: {
    detail: { id: string };
    hasLinkedDraft?: boolean;
    onStartCorrectionDraft?: (id: string, returnedBy?: string | null) => void;
  }) => (
    <div>
      Published invoice details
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
    create: mockCreateDraft,
    links: mockLinks(),
    recordSubmission: vi.fn(),
    settings: <span>Device-only storage settings</span>,
  }),
  DraftEditor: () => <div>Private draft editor</div>,
}));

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
