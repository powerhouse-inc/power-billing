/**
 * The billing API behind the `billingWorkspace` and `billingCommand`
 * resolvers. Every call: authenticated caller → host read access to the drive
 * → canonical drive id → server-side directory roles. Nothing the client
 * says about identity or roles is trusted.
 */
import type { IRelationalDb } from "@powerhousedao/shared/processors";
import {
  ROLES,
  type Command,
  type CommandOutput,
  type Directory,
  type HistoryAction,
  type Member,
  type Role,
  type SubmissionStatus,
  type Workspace,
} from "../../billing/protocol.js";
import { createHash, randomUUID } from "node:crypto";
import { fail, notFound, toResult } from "./errors.js";
import { buildIssuedInvoice, transition, type Transition } from "./invoice.js";
import { BillingStore, type StoredSubmission } from "./store.js";
import { evidence, invoiceSnapshot, parseCommand } from "./validation.js";
import { canRead, detail, has, workspaceView, type Viewer } from "./view.js";

/** JSON with sorted keys, so equal content hashes equally. */
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
      .map(
        (k) =>
          `${JSON.stringify(k)}:${stableJson((value as Record<string, unknown>)[k])}`,
      )
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/** Why a team cannot be activated yet, or null when it can (mirrors access.tsx). */
export function activationGap(members: readonly Member[]): string | null {
  const missing = ROLES.filter(
    (r) => !members.some((m) => m.roles.includes(r)),
  );
  if (missing.length)
    return `Assign ${missing.join(", ")} to complete the workflow.`;
  const conflicts = members.filter(
    (m) =>
      m.roles.includes("contributor") &&
      (["reviewer", "payments"] as const).some(
        (r) =>
          !members.some((o) => o.address !== m.address && o.roles.includes(r)),
      ),
  );
  if (conflicts.length) {
    return `Assign a different reviewer and payment operator for ${conflicts.map((m) => m.name).join(", ")} to avoid self-approval.`;
  }
  return null;
}

export type BillingRequest = { user?: { address?: string | null } | null };

/** The host permission service the resolvers rely on (the subgraph in production). */
export type BillingHost = {
  /** Switchboard authorization policy, e.g. "OPEN", "ADMIN_ONLY", "DOCUMENT_PERMISSIONS". */
  policy: string;
  assertCanRead(identifier: string, request: BillingRequest): Promise<unknown>;
  resolveCanonicalDocumentId(
    identifier: string,
    request: BillingRequest,
  ): Promise<string>;
  isListedAdmin(request: BillingRequest): boolean;
  /** Document type of a canonical id, or null when it cannot be read. */
  documentType(
    canonicalId: string,
    request: BillingRequest,
  ): Promise<string | null>;
};

export type BillingApiOptions = {
  now?: () => Date;
  /** Accept an OPEN host policy (development only). Default false: fail closed. */
  allowOpenPolicy?: boolean;
  /** Submissions one contributor may have waiting for review (default 50). */
  maxIssuedPerContributor?: number;
  onUnexpected?: (error: unknown) => void;
};

type Caller = { address: string; driveId: string; hostAdmin: boolean };

export function createBillingApi(
  relationalDb: IRelationalDb,
  options: BillingApiOptions = {},
) {
  const now = options.now ?? (() => new Date());
  let opening: Promise<BillingStore> | undefined;
  const store = () => {
    opening ??= BillingStore.open(relationalDb).catch((error: unknown) => {
      opening = undefined;
      throw error;
    });
    return opening;
  };

  async function authorize(
    driveId: unknown,
    request: BillingRequest,
    host: BillingHost,
  ): Promise<Caller> {
    const address = request.user?.address;
    if (typeof address !== "string" || address === "") {
      fail("UNAUTHENTICATED", "Sign in with Renown to use Billing.");
    }
    if (host.policy === "OPEN" && !options.allowOpenPolicy) {
      fail(
        "UNAVAILABLE",
        "Billing needs a Switchboard with authentication enabled.",
      );
    }
    if (
      typeof driveId !== "string" ||
      driveId.length === 0 ||
      driveId.length > 200
    ) {
      fail("FORBIDDEN", "You do not have access to this drive.");
    }
    let canonical: string;
    try {
      await host.assertCanRead(driveId, request);
      canonical = await host.resolveCanonicalDocumentId(driveId, request);
    } catch {
      return fail("FORBIDDEN", "You do not have access to this drive.");
    }
    if (
      (await host.documentType(canonical, request).catch(() => null)) !==
      "powerhouse/document-drive"
    ) {
      fail("FORBIDDEN", "You do not have access to this drive.");
    }
    return {
      address: address.toLowerCase(),
      driveId: canonical,
      hostAdmin: host.isListedAdmin(request),
    };
  }

  async function context(caller: Caller) {
    const db = await store();
    const ws = await db.getWorkspace(caller.driveId);
    const viewer: Viewer = {
      address: caller.address,
      member: ws?.members.find((m) => m.address === caller.address) ?? null,
      now: now(),
    };
    return { db, ws, viewer };
  }

  async function workspaceFor(caller: Caller): Promise<Workspace> {
    const { db, ws, viewer } = await context(caller);
    return workspaceView(db, caller.driveId, ws, viewer, caller.hostAdmin);
  }

  async function run(caller: Caller, command: Command): Promise<CommandOutput> {
    switch (command.type) {
      case "bootstrap":
        return bootstrap(caller, command);
      case "saveDirectory":
        return saveDirectory(caller, command.directory);
      case "submit":
        return submit(caller, command);
      case "getSubmission": {
        const { db, ws, viewer } = await context(caller);
        const found = await readable(db, caller, viewer, command.submissionId);
        return {
          workspace: await workspaceView(
            db,
            caller.driveId,
            ws,
            viewer,
            caller.hostAdmin,
          ),
          submission: detail(
            viewer,
            ws?.members ?? [],
            found,
            await db.events(found.id),
          ),
        };
      }
      case "accept":
        return act(caller, command.submissionId, {
          role: "reviewer",
          from: ["ISSUED"],
          build: () => {
            const payAfter = command.payAfter ?? now().toISOString();
            return {
              change: { type: "accept", payAfter },
              action: "ACCEPTED",
              detail: `Pay after ${payAfter}`,
            };
          },
        });
      case "reject":
        return act(caller, command.submissionId, {
          role: "reviewer",
          from: ["ISSUED"],
          build: () => ({
            change: {
              type: "reject",
              id: randomUUID(),
              reason: command.reason,
              final: command.final,
            },
            action: "REJECTED",
            detail: command.reason,
          }),
        });
      case "schedulePayment":
        return act(caller, command.submissionId, {
          role: "payments",
          from: ["ACCEPTED"],
          build: (current) => {
            const payAfter = current.state.payAfter
              ? Date.parse(current.state.payAfter)
              : 0;
            if (payAfter > now().getTime()) {
              fail(
                "PAY_AFTER_NOT_REACHED",
                "This invoice cannot be paid before its pay-after date.",
              );
            }
            return {
              change: {
                type: "schedulePayment",
                id: randomUUID(),
                processorRef: command.processorRef,
                paymentDate: command.paymentDate ?? null,
              },
              action: "PAYMENT_SCHEDULED",
              detail: command.processorRef,
            };
          },
        });
      case "recordPayment":
        return act(caller, command.submissionId, {
          role: "payments",
          from: ["PAYMENTSCHEDULED"],
          build: () => ({
            change: {
              type: "registerPaymentTx",
              id: command.paymentId,
              txRef: command.txRef,
              // Stored payment time is the server's; a payer-supplied time is only a claim.
              timestamp: now().toISOString(),
            },
            action: "PAYMENT_RECORDED",
            detail: command.timestamp
              ? `${command.txRef} (transfer time claimed: ${command.timestamp})`
              : command.txRef,
          }),
        });
      case "reportPaymentIssue":
        return act(caller, command.submissionId, {
          role: "payments",
          from: ["PAYMENTSCHEDULED", "PAYMENTSENT"],
          build: () => ({
            change: {
              type: "reportPaymentIssue",
              id: command.paymentId,
              issue: command.issue,
            },
            action: "PAYMENT_ISSUE",
            detail: command.issue,
          }),
        });
      case "confirmReceipt":
        return act(caller, command.submissionId, {
          role: "contributor",
          owner: true,
          from: ["PAYMENTSENT"],
          build: (current) => {
            // The contributor confirms the full invoice total. A different amount
            // is a payment issue for finance, not a receipt.
            const total = current.state.totalPriceTaxIncl;
            if (
              Math.abs(command.amount - total) >
              1e-9 * Math.max(1, Math.abs(total))
            ) {
              fail(
                "INVALID_INPUT",
                `Confirm the invoice total (${total} ${current.state.currency}). If you received a different amount, tell finance.`,
                "amount",
              );
            }
            return {
              change: {
                type: "confirmPayment",
                id: command.paymentId,
                amount: command.amount,
              },
              action: "RECEIPT_CONFIRMED",
              detail: String(command.amount),
            };
          },
        });
    }
  }

  async function bootstrap(
    caller: Caller,
    command: Extract<Command, { type: "bootstrap" }>,
  ): Promise<CommandOutput> {
    if (!caller.hostAdmin) {
      fail("FORBIDDEN", "Only a listed Switchboard operator can start setup.");
    }
    const db = await store();
    const created = await db.createWorkspace(
      caller.driveId,
      {
        name: command.name,
        members: [
          {
            name: command.admin.name,
            address: command.admin.address,
            roles: ["admin"],
          },
        ],
        active: false,
        revision: 1,
      },
      caller.address,
      now().toISOString(),
    );
    if (!created)
      fail("ALREADY_CONFIGURED", "Billing is already set up for this drive.");
    return { workspace: await workspaceFor(caller) };
  }

  async function saveDirectory(
    caller: Caller,
    next: Directory,
  ): Promise<CommandOutput> {
    const { db, ws, viewer } = await context(caller);
    if (!ws)
      return fail("INVALID_STATE", "Billing is not set up for this drive yet.");
    if (!has(viewer, "admin"))
      fail("FORBIDDEN", "Only an administrator can change access.");
    if (next.revision !== ws.revision) {
      fail(
        "STALE_REVISION",
        "Access changed since you loaded it. Reload and try again.",
      );
    }
    if (!next.members.some((m) => m.roles.includes("admin"))) {
      fail("LAST_ADMIN", "Keep at least one administrator.");
    }
    if (
      !next.members.some(
        (m) => m.address === caller.address && m.roles.includes("admin"),
      )
    ) {
      fail(
        "SELF_ADMIN_CHANGE",
        "Another administrator must change your administrator access.",
      );
    }
    if (ws.active && !next.active) {
      fail(
        "INVALID_INPUT",
        "An active workspace cannot be deactivated.",
        "directory.active",
      );
    }
    if (!ws.active && next.active) {
      const gap = activationGap(next.members);
      if (gap) fail("SETUP_INCOMPLETE", gap);
    }
    const saved = await db.saveDirectory(
      caller.driveId,
      ws.revision,
      { ...next, revision: ws.revision + 1 },
      caller.address,
      now().toISOString(),
    );
    if (!saved)
      fail(
        "STALE_REVISION",
        "Access changed since you loaded it. Reload and try again.",
      );
    return { workspace: await workspaceFor(caller) };
  }

  type Step = {
    role: Role;
    /** True: only the owner may act. False (default): anyone with the role but the owner. */
    owner?: boolean;
    from: readonly SubmissionStatus[];
    build: (current: StoredSubmission) => {
      change: Transition;
      action: HistoryAction;
      detail: string;
    };
  };

  async function act(
    caller: Caller,
    id: string,
    step: Step,
  ): Promise<CommandOutput> {
    const { db, viewer } = await context(caller);
    const current = await readable(db, caller, viewer, id);
    const own = current.contributor === caller.address;
    if (
      step.owner ? !own || !has(viewer, step.role) : !has(viewer, step.role)
    ) {
      fail("FORBIDDEN", "Your role does not allow this.");
    }
    if (!step.owner && own)
      fail("SELF_ACTION", "Nobody can approve or pay their own invoice.");
    if (!step.from.includes(current.status) || current.replacedBy) {
      fail(
        "INVALID_STATE",
        `This submission is ${current.status.toLowerCase()} and cannot change that way.`,
      );
    }
    const { change, action, detail: note } = step.build(current);
    const state = transition(current.state, change);
    const at = now().toISOString();
    const saved = await db.updateSubmission(
      current,
      {
        status: state.status,
        state,
        finalRejected:
          change.type === "reject" ? change.final : current.finalRejected,
        updatedAt: at,
      },
      { at, actor: caller.address, action, detail: note, status: state.status },
    );
    if (!saved)
      fail(
        "INVALID_STATE",
        "This submission changed meanwhile. Reload and try again.",
      );
    return output(caller, id, {}, true);
  }

  async function readable(
    db: BillingStore,
    caller: Caller,
    viewer: Viewer,
    id: string,
  ) {
    const found = await db.getSubmission(caller.driveId, id);
    if (!found || !canRead(viewer, found)) return notFound();
    return found;
  }

  /**
   * The workspace plus the submission, when the caller may read it, or when
   * `actedOn`: the state the caller's own accepted change just produced.
   */
  async function output(
    caller: Caller,
    id: string,
    extra: Partial<CommandOutput> = {},
    actedOn = false,
  ): Promise<CommandOutput> {
    const { db, ws, viewer } = await context(caller);
    const found = await db.getSubmission(caller.driveId, id);
    const workspace = await workspaceView(
      db,
      caller.driveId,
      ws,
      viewer,
      caller.hostAdmin,
    );
    return found && (actedOn || canRead(viewer, found))
      ? {
          ...extra,
          workspace,
          submission: detail(
            viewer,
            ws?.members ?? [],
            found,
            await db.events(found.id),
          ),
        }
      : { ...extra, workspace };
  }

  async function submit(
    caller: Caller,
    command: Extract<Command, { type: "submit" }>,
  ): Promise<CommandOutput> {
    const { db, ws, viewer } = await context(caller);
    if (!ws || !viewer.member)
      fail("FORBIDDEN", "You are not a member of this organization.");
    if (!has(viewer, "contributor"))
      fail("FORBIDDEN", "Only contributors can submit invoices.");
    if (!ws.active) fail("NOT_ACTIVE", "Billing is not active yet.");

    const invoice = invoiceSnapshot(command.invoice);
    const chosen = evidence(
      command.evidence,
      invoice.lineItems.map((l) => l.id),
    );
    const replaces = command.replaces ?? null;
    const contentHash = createHash("sha256")
      .update(stableJson({ invoice, evidence: chosen, replaces }))
      .digest("hex");

    const previous = await db.findByKey(
      caller.driveId,
      caller.address,
      command.submissionKey,
    );
    if (previous) return sameKey(caller, previous, contentHash);

    if (replaces) {
      const old = await db.getSubmission(caller.driveId, replaces);
      if (!old || old.contributor !== caller.address) return notFound();
      if (old.status !== "REJECTED" || old.finalRejected || old.replacedBy) {
        fail(
          "INVALID_STATE",
          "Only a returned, not finally rejected, submission can be replaced once.",
        );
      }
    }

    const invoiceNoKey = invoice.invoiceNo.toLowerCase();
    // A rejected number comes back only as the one linked correction of a
    // returned (not final, not yet replaced) submission.
    const rejected = await db.rejectedWithNumber(
      caller.driveId,
      caller.address,
      invoiceNoKey,
    );
    if (rejected.some((r) => r.finalRejected)) {
      fail(
        "DUPLICATE_INVOICE",
        "This invoice number was finally rejected and cannot be submitted again.",
      );
    }
    if (
      rejected.length > 0 &&
      !rejected.some((r) => r.id === replaces && !r.replacedBy)
    ) {
      fail(
        "DUPLICATE_INVOICE",
        "This invoice number was returned. Submit the corrected invoice as a replacement of the returned one.",
      );
    }
    const maxIssued = options.maxIssuedPerContributor ?? 50;
    if ((await db.countIssued(caller.driveId, caller.address)) >= maxIssued) {
      fail(
        "LIMIT_REACHED",
        `You already have ${maxIssued} submissions waiting for review.`,
      );
    }

    const at = now().toISOString();
    const state = buildIssuedInvoice(invoice, chosen, at.slice(0, 10));
    const id = randomUUID();
    const result = await db.insertSubmission(
      {
        id,
        driveId: caller.driveId,
        contributor: caller.address,
        submissionKey: command.submissionKey,
        contentHash,
        invoiceNoKey,
        status: "ISSUED",
        state,
        evidence: chosen,
        replaces,
        submittedAt: at,
        updatedAt: at,
      },
      {
        at,
        actor: caller.address,
        action: "SUBMITTED",
        detail: null,
        status: "ISSUED",
      },
    );
    switch (result) {
      case "inserted":
        return output(caller, id, { duplicate: false });
      case "duplicate-key": {
        const winner = await db.findByKey(
          caller.driveId,
          caller.address,
          command.submissionKey,
        );
        return sameKey(caller, winner!, contentHash);
      }
      case "duplicate-invoice":
        return fail(
          "DUPLICATE_INVOICE",
          "You already have a live submission with this invoice number.",
        );
      case "replace-conflict":
        return fail("INVALID_STATE", "That submission was already replaced.");
    }
  }

  function sameKey(
    caller: Caller,
    previous: StoredSubmission,
    contentHash: string,
  ) {
    if (previous.contentHash !== contentHash) {
      fail(
        "IDEMPOTENCY_CONFLICT",
        "This draft revision was already submitted with different content.",
      );
    }
    return output(caller, previous.id, { duplicate: true });
  }

  return {
    workspace: (
      args: { driveId: string },
      request: BillingRequest,
      host: BillingHost,
    ) =>
      toResult(
        async () => workspaceFor(await authorize(args.driveId, request, host)),
        options.onUnexpected,
      ).then((result) => JSON.stringify(result)),
    command: (
      args: { driveId: string; command: string },
      request: BillingRequest,
      host: BillingHost,
    ) =>
      toResult(async () => {
        const caller = await authorize(args.driveId, request, host);
        return run(caller, parseCommand(args.command));
      }, options.onUnexpected).then((result) => JSON.stringify(result)),
    now,
  };
}
