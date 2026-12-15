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
import { BillingWorkspace } from "../../document-models/billing-workspace/index.js";
import type { BillingSigner } from "../../processors/billing-index/signer.js";
import { actionSignerIdentity, actionSigningTarget } from "document-model";
import { createHash, randomUUID } from "node:crypto";
import type {
  BillingDocuments,
  BillingRequest,
  WorkspaceAction,
  WorkspaceRef,
  WorkspaceState,
} from "./documents.js";
import { assertActionsApplied, fail, notFound, toResult } from "./errors.js";
import { buildIssuedInvoice, transition, type Transition } from "./invoice.js";
import { BillingStore, type StoredSubmission } from "./store.js";
import { evidence, invoiceSnapshot, parseCommand } from "./validation.js";
import { canRead, detail, has, workspaceView, type Viewer } from "./view.js";

export type { BillingRequest } from "./documents.js";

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

/**
 * Runs BOOTSTRAP through the reducer on an empty document and fails with the
 * reducer's error, so bad input never leaves an orphan ledger behind.
 */
function dryRunBootstrap(
  input: Parameters<typeof BillingWorkspace.actions.bootstrap>[0],
): void {
  let action;
  try {
    action = BillingWorkspace.actions.bootstrap(input);
  } catch {
    return fail(
      "INVALID_INPUT",
      "Check the organization and administrator details.",
    );
  }
  const result = BillingWorkspace.reducer(
    BillingWorkspace.utils.createDocument(),
    action,
  );
  const operation = result.operations.global.at(-1);
  if (operation?.error !== undefined) {
    assertActionsApplied(
      [
        {
          kind: "reducer-error",
          message: operation.error,
          ...(operation.errorCode !== undefined
            ? { code: operation.errorCode }
            : {}),
        },
      ],
      1,
    );
  }
}

const sameRoles = (a: readonly Role[], b: readonly Role[]) =>
  a.length === b.length && a.every((role) => b.includes(role));

/** The host permission service the resolvers rely on (the subgraph in production). */
export type BillingHost = {
  /** Switchboard authorization policy, e.g. "OPEN", "ADMIN_ONLY", "DOCUMENT_PERMISSIONS". */
  policy: string;
  /** True when the host provides a live DocumentPermissionService. */
  hasPermissionService: boolean;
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
  /**
   * The billing signing key K (design 07 A12). Without it, or when it fails,
   * bootstrap answers UNAVAILABLE.
   */
  loadSigner?: () => Promise<BillingSigner>;
  /**
   * The Switchboard host key's did, as BillingIndex recorded it. When given,
   * K is used only if this answers a did and K differs from it (07c SL2).
   */
  hostKeyDid?: () => Promise<string | null>;
  /**
   * How long a workspace this process just bootstrapped is served from its
   * write-through entry while the index has not listed it (default 2 min).
   * After that the index decides (07c SL6).
   */
  indexLagWindowMs?: number;
  /** How long a bootstrap waits for another one on the same drive (default 30 s). */
  bootstrapLockTimeoutMs?: number;
  onUnexpected?: (error: unknown) => void;
};

const SIGNER_UNAVAILABLE =
  "Billing needs its signing key on this Switchboard. Ask the operator.";

/**
 * `canWrite`: the request is a mutation. Query-bound host clients refuse
 * writes, so a query never writes (07c SM2).
 */
type Caller = {
  address: string;
  driveId: string;
  hostAdmin: boolean;
  canWrite: boolean;
};

/** A write-through entry; `graceUntil` is 0 once the index has listed it. */
type KnownWorkspace = { ref: WorkspaceRef; graceUntil: number };

export function createBillingApi(
  documents: BillingDocuments,
  relationalDb: IRelationalDb,
  options: BillingApiOptions = {},
) {
  const now = options.now ?? (() => new Date());
  // Write-through entries that cover processor lag (design D5), by app drive.
  const knownWorkspaces = new Map<string, KnownWorkspace>();
  const lagWindowMs = options.indexLagWindowMs ?? 120_000;
  // Workspaces this process created: the only ones it may retire with K.
  const createdHere = new Set<string>();
  const lockTimeoutMs = options.bootstrapLockTimeoutMs ?? 30_000;
  const bootstrapLocks = new Map<string, Promise<void>>();
  let opening: Promise<BillingStore> | undefined;
  const store = () => {
    opening ??= BillingStore.open(relationalDb).catch((error: unknown) => {
      opening = undefined;
      throw error;
    });
    return opening;
  };

  async function withBootstrapLock<T>(
    appDriveId: string,
    run: () => Promise<T>,
  ): Promise<T> {
    const previous = bootstrapLocks.get(appDriveId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => current);
    bootstrapLocks.set(appDriveId, tail);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timedOut = await Promise.race([
        previous.then(() => false),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(true), lockTimeoutMs);
        }),
      ]);
      if (timedOut) {
        fail(
          "UNAVAILABLE",
          "Another setup for this drive is still running. Try again shortly.",
        );
      }
      return await run();
    } finally {
      clearTimeout(timer);
      release();
      if (bootstrapLocks.get(appDriveId) === tail) {
        bootstrapLocks.delete(appDriveId);
      }
    }
  }

  async function authorize(
    driveId: unknown,
    request: BillingRequest,
    host: BillingHost,
    canWrite: boolean,
  ): Promise<Caller> {
    const address = request.user?.address;
    if (typeof address !== "string" || address === "") {
      fail("UNAUTHENTICATED", "Sign in with Renown to use Billing.");
    }
    const policyAllowed =
      (host.policy === "DOCUMENT_PERMISSIONS" && host.hasPermissionService) ||
      (host.policy === "OPEN" && options.allowOpenPolicy === true);
    if (!policyAllowed) {
      fail(
        "UNAVAILABLE",
        "Billing needs a Switchboard with document permissions enabled.",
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
      canWrite,
    };
  }

  async function billingSigner(): Promise<BillingSigner> {
    if (!options.loadSigner) return fail("UNAVAILABLE", SIGNER_UNAVAILABLE);
    let signer: BillingSigner;
    try {
      signer = await options.loadSigner();
      if (options.hostKeyDid) {
        // K must differ from the host key, which signs every generic write.
        const hostDid = await options.hostKeyDid();
        if (!hostDid || hostDid === signer.did) throw new Error("host key");
      }
    } catch {
      // Never pass the loader's error on: it may describe the key.
      return fail("UNAVAILABLE", SIGNER_UNAVAILABLE);
    }
    return signer;
  }

  /**
   * `action` signed with K for `documentId` (design 07 A12). Only BOOTSTRAP
   * and RETIRE_WORKSPACE, and only for a workspace this process created or
   * the lookup accepted; never for an id taken from input.
   */
  async function signWithK<A extends WorkspaceAction>(
    action: A,
    documentId: string,
  ): Promise<A> {
    const { signer } = await billingSigner();
    const signature = await signer.signAction(
      action,
      actionSigningTarget(action, documentId, "main"),
    );
    return {
      ...action,
      context: {
        ...action.context,
        signer: { ...actionSignerIdentity(signer), signatures: [signature] },
      },
    };
  }

  /**
   * K-signs RETIRE_WORKSPACE on a duplicate this process created. Mutations
   * only (07c SM2). True once it is retired; never throws.
   */
  async function retireDuplicate(
    duplicate: WorkspaceRef,
    winner: WorkspaceRef,
    actor: string,
    request: BillingRequest,
  ): Promise<boolean> {
    try {
      const action = await signWithK(
        BillingWorkspace.actions.retireWorkspace({
          reason: `Duplicate bootstrap; superseded by ${winner.workspaceId}.`,
          actor,
          at: now().toISOString(),
        }),
        duplicate.workspaceId,
      );
      const outcomes = await documents.dispatchWorkspace(
        duplicate.workspaceId,
        [action],
        request,
      );
      assertActionsApplied(outcomes, 1);
      createdHere.delete(duplicate.workspaceId);
      return true;
    } catch (error) {
      options.onUnexpected?.(error);
      return false;
    }
  }

  async function lookupWorkspaceRef(
    caller: Caller,
    request: BillingRequest,
  ): Promise<WorkspaceRef | null> {
    const appDriveId = caller.driveId;
    const lookup = await documents.findWorkspace(appDriveId);
    const cached = knownWorkspaces.get(appDriveId);
    // The entry covers processor lag only for a while after bootstrap (SL6).
    const lagging = !!cached && now().getTime() < cached.graceUntil;
    switch (lookup.kind) {
      case "found": {
        const winner = lookup.workspace;
        // Another replica's earlier workspace won over ours (07c review M3).
        // The duplicate is ignored here; only a mutation retires it, and the
        // entry moves to the winner once it has (07c SM2).
        if (
          cached &&
          cached.ref.workspaceId !== winner.workspaceId &&
          createdHere.has(cached.ref.workspaceId) &&
          !(
            caller.canWrite &&
            (await retireDuplicate(cached.ref, winner, caller.address, request))
          )
        ) {
          return winner;
        }
        knownWorkspaces.set(appDriveId, { ref: winner, graceUntil: 0 });
        return winner;
      }
      case "none":
        // Once the index has refused the entry, or the lag window is over
        // and the index still doesn't list it, drop it.
        if (
          cached &&
          lagging &&
          !lookup.rejected.includes(cached.ref.workspaceId)
        ) {
          return cached.ref;
        }
        knownWorkspaces.delete(appDriveId);
        return null;
      case "unavailable": {
        if (lookup.reason === "SIGNER_MISSING") {
          fail("UNAVAILABLE", SIGNER_UNAVAILABLE);
        }
        if (lookup.reason === "INDEX_CATCHING_UP") {
          fail(
            "UNAVAILABLE",
            "The billing workspace index is catching up. Try again shortly.",
          );
        }
        if (cached && lagging) return cached.ref;
        fail("UNAVAILABLE", "The billing workspace index is not ready yet.");
      }
    }
  }

  async function loadWorkspace(
    caller: Caller,
    request: BillingRequest,
  ): Promise<{ ref: WorkspaceRef; state: WorkspaceState } | null> {
    const appDriveId = caller.driveId;
    const ref = await lookupWorkspaceRef(caller, request);
    if (!ref) return null;
    const state = await documents.readWorkspace(ref.workspaceId, request);
    const organization = state.organization;
    // The document must belong to this drive and ledger (07c review M4).
    const belongs =
      !!organization &&
      organization.appDriveId === appDriveId &&
      organization.ledgerDriveId === ref.ledgerDriveId;
    if (!organization || !belongs || organization.retired) {
      if (organization && !belongs) {
        options.onUnexpected?.(
          new Error(
            `Workspace ${ref.workspaceId} does not belong to drive ${appDriveId}.`,
          ),
        );
      }
      if (
        knownWorkspaces.get(appDriveId)?.ref.workspaceId === ref.workspaceId
      ) {
        knownWorkspaces.delete(appDriveId);
      }
      return null;
    }
    return { ref, state };
  }

  function viewerOf(caller: Caller, ws: WorkspaceState | null): Viewer {
    const members =
      ws?.organization && !ws.organization.retired ? ws.members : [];
    return {
      address: caller.address,
      member: members.find((m) => m.address === caller.address) ?? null,
      now: now(),
    };
  }

  async function context(caller: Caller, request: BillingRequest) {
    const [db, loaded] = await Promise.all([
      store(),
      loadWorkspace(caller, request),
    ]);
    const ws = loaded?.state ?? null;
    const viewer = viewerOf(caller, ws);
    return { db, ref: loaded?.ref ?? null, ws, viewer };
  }

  async function workspaceFor(
    caller: Caller,
    request: BillingRequest,
  ): Promise<Workspace> {
    const loaded = await loadWorkspace(caller, request);
    const ws = loaded?.state ?? null;
    const viewer = viewerOf(caller, ws);
    return workspaceView(store, caller.driveId, ws, viewer, caller.hostAdmin);
  }

  async function run(
    caller: Caller,
    command: Command,
    request: BillingRequest,
  ): Promise<CommandOutput> {
    switch (command.type) {
      case "bootstrap":
        return bootstrap(caller, command, request);
      case "saveDirectory":
        return saveDirectory(caller, command.directory, request);
      case "submit":
        return submit(caller, command, request);
      case "getSubmission": {
        const { db, ws, viewer } = await context(caller, request);
        const found = await readable(db, caller, viewer, command.submissionId);
        return {
          workspace: await workspaceView(
            () => Promise.resolve(db),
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
        return act(caller, request, command.submissionId, {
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
        return act(caller, request, command.submissionId, {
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
        return act(caller, request, command.submissionId, {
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
        return act(caller, request, command.submissionId, {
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
        return act(caller, request, command.submissionId, {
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
        return act(caller, request, command.submissionId, {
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
    request: BillingRequest,
  ): Promise<CommandOutput> {
    if (!caller.hostAdmin) {
      fail("FORBIDDEN", "Only a listed Switchboard operator can start setup.");
    }
    await withBootstrapLock(caller.driveId, async () => {
      const at = now().toISOString();
      const bootstrapInput = (ledgerDriveId: string) => ({
        appDriveId: caller.driveId,
        ledgerDriveId,
        name: command.name,
        admin: { address: command.admin.address, name: command.admin.name },
        actor: caller.address,
        at,
      });
      // Refuse bad input before anything exists (07c review L2).
      dryRunBootstrap(bootstrapInput(caller.driveId));
      await billingSigner();

      const existing = await loadWorkspace(caller, request);
      if (existing) {
        fail("ALREADY_CONFIGURED", "Billing is already set up for this drive.");
      }
      const created = await documents.createLedger(
        caller.driveId,
        command.name,
        request,
      );
      const outcomes = await documents.dispatchWorkspace(
        created.workspaceId,
        [
          await signWithK(
            BillingWorkspace.actions.bootstrap(
              bootstrapInput(created.ledgerDriveId),
            ),
            created.workspaceId,
          ),
        ],
        request,
      );
      assertActionsApplied(outcomes, 1);
      // Cached before the post-check, so a failure there can't lead a retry
      // into a second workspace during processor lag (07c review M2).
      knownWorkspaces.set(caller.driveId, {
        ref: created,
        graceUntil: now().getTime() + lagWindowMs,
      });
      createdHere.add(created.workspaceId);

      // A concurrent bootstrap on another replica: the earliest workspace
      // wins and ours retires (design D2).
      let indexed;
      try {
        indexed = await documents.findWorkspace(caller.driveId);
      } catch (error) {
        options.onUnexpected?.(error);
        return;
      }
      if (
        indexed.kind === "found" &&
        indexed.workspace.workspaceId !== created.workspaceId
      ) {
        // On failure the entry stays, so the next mutation retries (SM2).
        if (
          await retireDuplicate(
            created,
            indexed.workspace,
            caller.address,
            request,
          )
        ) {
          knownWorkspaces.set(caller.driveId, {
            ref: indexed.workspace,
            graceUntil: 0,
          });
        }
        fail("ALREADY_CONFIGURED", "Billing is already set up for this drive.");
      }
    });
    return { workspace: await workspaceFor(caller, request) };
  }

  async function saveDirectory(
    caller: Caller,
    next: Directory,
    request: BillingRequest,
  ): Promise<CommandOutput> {
    const loaded = await loadWorkspace(caller, request);
    if (!loaded) {
      return fail("INVALID_STATE", "Billing is not set up for this drive yet.");
    }
    const { ref, state } = loaded;
    const organization = state.organization!;
    const viewer = viewerOf(caller, state);
    if (!has(viewer, "admin")) {
      fail("FORBIDDEN", "Only an administrator can change access.");
    }
    if (next.revision !== state.revision) {
      fail(
        "STALE_REVISION",
        "Access changed since you loaded it. Reload and try again.",
      );
    }
    if (!next.members.some((m) => m.roles.includes("admin"))) {
      fail("LAST_ADMIN", "Keep at least one administrator.");
    }
    const after = next.members.find((m) => m.address === caller.address);
    if (!after?.roles.includes("admin")) {
      fail(
        "SELF_ADMIN_CHANGE",
        "Another administrator must change your administrator access.",
      );
    }
    if (
      state.policies.adminRoleChangesNeedAnotherAdmin &&
      viewer.member &&
      !sameRoles(viewer.member.roles, after.roles)
    ) {
      fail(
        "SELF_ADMIN_CHANGE",
        "Only another administrator can change your roles.",
      );
    }
    if (organization.active && !next.active) {
      fail(
        "INVALID_INPUT",
        "An active workspace cannot be deactivated.",
        "directory.active",
      );
    }
    if (!organization.active && next.active) {
      const gap = activationGap(next.members);
      if (gap) fail("SETUP_INCOMPLETE", gap);
    }
    const outcomes = await documents.dispatchWorkspace(
      ref.workspaceId,
      [
        BillingWorkspace.actions.saveDirectory({
          expectedRevision: next.revision,
          name: next.name,
          members: next.members.map((m) => ({
            address: m.address,
            name: m.name,
            roles: [...m.roles],
          })),
          active: next.active,
          actor: caller.address,
          at: now().toISOString(),
        }),
      ],
      request,
    );
    assertActionsApplied(outcomes, 1);
    return { workspace: await workspaceFor(caller, request) };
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
    request: BillingRequest,
    id: string,
    step: Step,
  ): Promise<CommandOutput> {
    const { db, viewer } = await context(caller, request);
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
    return output(caller, request, id, {}, true);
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
    request: BillingRequest,
    id: string,
    extra: Partial<CommandOutput> = {},
    actedOn = false,
  ): Promise<CommandOutput> {
    const { db, ws, viewer } = await context(caller, request);
    const found = await db.getSubmission(caller.driveId, id);
    const workspace = await workspaceView(
      () => Promise.resolve(db),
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
    request: BillingRequest,
  ): Promise<CommandOutput> {
    const { db, ws, viewer } = await context(caller, request);
    const organization = ws?.organization;
    if (!organization || organization.retired || !viewer.member)
      fail("FORBIDDEN", "You are not a member of this organization.");
    if (!has(viewer, "contributor"))
      fail("FORBIDDEN", "Only contributors can submit invoices.");
    if (!organization.active) fail("NOT_ACTIVE", "Billing is not active yet.");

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
    if (previous) return sameKey(caller, request, previous, contentHash);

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
        return output(caller, request, id, { duplicate: false });
      case "duplicate-key": {
        const winner = await db.findByKey(
          caller.driveId,
          caller.address,
          command.submissionKey,
        );
        return sameKey(caller, request, winner!, contentHash);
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
    request: BillingRequest,
    previous: StoredSubmission,
    contentHash: string,
  ) {
    if (previous.contentHash !== contentHash) {
      fail(
        "IDEMPOTENCY_CONFLICT",
        "This draft revision was already submitted with different content.",
      );
    }
    return output(caller, request, previous.id, { duplicate: true });
  }

  return {
    workspace: (
      args: { driveId: string },
      request: BillingRequest,
      host: BillingHost,
    ) =>
      toResult(
        async () =>
          workspaceFor(
            await authorize(args.driveId, request, host, false),
            request,
          ),
        options.onUnexpected,
      ).then((result) => JSON.stringify(result)),
    command: (
      args: { driveId: string; command: string },
      request: BillingRequest,
      host: BillingHost,
    ) =>
      toResult(async () => {
        const caller = await authorize(args.driveId, request, host, true);
        return run(caller, parseCommand(args.command), request);
      }, options.onUnexpected).then((result) => JSON.stringify(result)),
    now,
  };
}
