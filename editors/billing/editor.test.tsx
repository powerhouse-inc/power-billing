import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { documentModelCreateDocument } from "document-model";
import type { PHDocument } from "document-model";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BILLING_PROTOCOL_VERSION } from "../../billing/protocol.js";
import type { Workspace } from "../../billing/protocol.js";

const mockSelectedNode =
  vi.fn<() => { id: string; name: string } | undefined>();
const mockSetSelectedNode = vi.fn();
const mockCloseNode = vi.fn();
const mockWorkspace = vi.fn<() => Workspace | null>();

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
    runCommand: vi.fn(),
  }),
}));

vi.mock("./private/index.js", () => ({
  usePrivateWorkspace: () => ({
    drafts: [],
    locations: {},
    loading: false,
    error: null,
    sourceLabel: "Saved on this device",
    create: vi.fn(),
    links: new Map(),
    recordSubmission: vi.fn(),
    settings: {
      mode: "device" as const,
      endpoint: null,
      status: "idle" as const,
      error: null,
      connect: vi.fn(),
      disconnect: vi.fn(),
      switchToDeviceOnly: vi.fn(),
    },
  }),
}));

import Editor from "./editor.js";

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
  beforeEach(() => {
    mockSelectedNode.mockReset();
    mockSetSelectedNode.mockReset();
    mockCloseNode.mockReset();
    mockWorkspace.mockReturnValue(makeActiveWorkspace());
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

  it("renders the narrow former-member view with only their own submitted invoices (ADR 0008)", () => {
    mockSelectedNode.mockReturnValue(undefined);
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
      ],
      review: [],
      payments: [],
      serverTime: "2026-12-16T01:00:00.000Z",
    });

    const html = renderToStaticMarkup(
      <Editor document={makeDriveDocument()}>{null}</Editor>,
    );

    expect(html).toContain("Former member");
    expect(html).toContain("You are a former member of this organization");
    expect(html).toContain("INV-FORMER-1");
    expect(html).not.toContain("New invoice");
    expect(html).not.toContain('aria-label="Drafts"');
    expect(html).not.toContain('aria-label="Review"');
    expect(html).not.toContain('aria-label="Payments"');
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
