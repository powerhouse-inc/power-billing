/**
 * Ticket 38: live updates via `billingChanged(driveId)`.
 *
 * Uses the real compiled GraphQL schema (`graphql`'s `subscribe`) and the
 * `billing-api` test harness: authorization, removal, former members,
 * data-free payloads, burst coalescing, per-caller limits, sweep repairs,
 * and reactor document event forwarding.
 */
import { parse, subscribe, type ExecutionResult } from "graphql";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BILLING_CHANGED_SUBSCRIPTION,
  billingErrorOf,
} from "../../../billing/protocol.js";
import type { BillingChangeEvent } from "../../../billing/protocol.js";
import {
  ADMIN,
  ALICE,
  BOB,
  DRIVE,
  DRIVE_SLUG,
  OPERATOR,
  OTHER_DRIVE,
  PAYER,
  REVIEWER,
  STRANGER,
  TEAM,
  activeTeam,
  advance,
  as,
  ok,
  setup,
  submitCommand,
} from "./harness.js";
import { STALE } from "./access-fixtures.js";

type SubscriptionResult =
  | {
      ok: true;
      iterator: AsyncIterableIterator<ExecutionResult>;
    }
  | {
      ok: false;
      code: string;
      message: string;
    };

async function openSubscription(
  t: ReturnType<typeof setup>,
  who: string | undefined,
  driveId = DRIVE,
): Promise<SubscriptionResult> {
  const request = as(who);
  t.documents.markQuery(request);
  const result = await subscribe({
    schema: t.schema,
    document: parse(BILLING_CHANGED_SUBSCRIPTION),
    variableValues: { driveId },
    contextValue: request,
  });
  if (Symbol.asyncIterator in result) {
    return {
      ok: true,
      iterator: result as AsyncIterableIterator<ExecutionResult>,
    };
  }
  const firstError = result.errors?.[0];
  const parsed = billingErrorOf(
    firstError ? JSON.parse(JSON.stringify(firstError)) : {},
  );
  return { ok: false, code: parsed.code, message: parsed.message };
}

async function nextEvent(
  iterator: AsyncIterableIterator<ExecutionResult>,
  advanceMs?: number,
): Promise<IteratorResult<BillingChangeEvent>> {
  const pending = iterator.next();
  if (advanceMs !== undefined) {
    await vi.advanceTimersByTimeAsync(advanceMs);
  }
  const step = await pending;
  if (step.done) return { done: true, value: undefined };
  expect(step.value.errors).toBeUndefined();
  const payload = step.value.data?.billingChanged as BillingChangeEvent;
  return { done: false, value: payload };
}

describe("billingChanged subscription", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("refuses unauthenticated callers, strangers, non-members, and unconfigured drives", async () => {
    const unconfigured = setup();
    expect(await openSubscription(unconfigured, undefined)).toMatchObject({
      ok: false,
      code: "UNAUTHENTICATED",
    });
    expect(await openSubscription(unconfigured, ALICE)).toMatchObject({
      ok: false,
      code: "FORBIDDEN",
    });
    expect(await openSubscription(unconfigured, OPERATOR)).toMatchObject({
      ok: false,
      code: "FORBIDDEN",
    });

    const t = await activeTeam();
    expect(await openSubscription(t, undefined)).toMatchObject({
      ok: false,
      code: "UNAUTHENTICATED",
    });
    expect(await openSubscription(t, STRANGER)).toMatchObject({
      ok: false,
      code: "FORBIDDEN",
    });
    expect(await openSubscription(t, ALICE, "no-such-drive")).toMatchObject({
      ok: false,
      code: "FORBIDDEN",
    });
    expect(await openSubscription(t, ALICE, "note-1")).toMatchObject({
      ok: false,
      code: "FORBIDDEN",
    });
    // Even a host-listed operator who is not a Billing member cannot subscribe.
    expect(await openSubscription(t, OPERATOR)).toMatchObject({
      ok: false,
      code: "FORBIDDEN",
    });
  });

  it("notifies a member after another member's command with no invoice or organization data", async () => {
    vi.useFakeTimers();
    const t = await activeTeam(undefined, DRIVE, { coalesceMs: 300 });
    const sub = await openSubscription(t, ALICE, DRIVE_SLUG);
    expect(sub.ok).toBe(true);
    if (!sub.ok) return;

    const submitted = ok(
      await t.command(ALICE, submitCommand("k1")),
    ).submission!;
    const first = await nextEvent(sub.iterator, 300);
    expect(first.done).toBe(false);
    if (!first.done) {
      expect(Object.keys(first.value).sort()).toEqual(["at", "seq"]);
      expect(first.value.seq).toBe(1);
      expect(typeof first.value.at).toBe("string");
      // No invoice number, organization name, drive id, or submission id in payload.
      const serialized = JSON.stringify(first.value);
      expect(serialized).not.toContain("INV-005");
      expect(serialized).not.toContain("Acme");
      expect(serialized).not.toContain(DRIVE);
      expect(serialized).not.toContain(submitted.id);
    }

    // Finance accepts Alice's invoice: Alice receives the next change notice.
    ok(
      await t.command(REVIEWER, { type: "accept", submissionId: submitted.id }),
    );
    const second = await nextEvent(sub.iterator, 300);
    expect(second.done).toBe(false);
    if (!second.done) {
      expect(second.value.seq).toBe(2);
    }

    // Read-only commands emit no change event.
    ok(
      await t.command(REVIEWER, {
        type: "getSubmission",
        submissionId: submitted.id,
      }),
    );
    let settled = false;
    const idle = sub.iterator.next().then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(settled).toBe(false);

    await sub.iterator.return?.();
    await idle;
  });

  it("coalesces a burst of commands on one drive into a single event", async () => {
    vi.useFakeTimers();
    const t = await activeTeam(undefined, DRIVE, { coalesceMs: 300 });
    const sub = await openSubscription(t, PAYER);
    expect(sub.ok).toBe(true);
    if (!sub.ok) return;

    const first = ok(await t.command(ALICE, submitCommand("k1"))).submission!;
    ok(await t.command(REVIEWER, { type: "accept", submissionId: first.id }));
    ok(
      await t.command(ADMIN, {
        type: "setPolicies",
        revision: ok(await t.workspace(ADMIN)).directory!.revision,
        policies: {
          separateApproverAndPayer: true,
          adminRoleChangesNeedAnotherAdmin: false,
        },
      }),
    );

    // All three commands happened inside one 300 ms window -> one event.
    const event = await nextEvent(sub.iterator, 300);
    expect(event.done).toBe(false);
    if (!event.done) {
      expect(event.value.seq).toBe(1);
    }

    // No second event arrives after advancing further.
    let secondArrived = false;
    const waiting = sub.iterator.next().then((r) => {
      if (!r.done) secondArrived = true;
    });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(secondArrived).toBe(false);

    await sub.iterator.return?.();
    await waiting;
  });

  it("stops delivering events to a removed member and closes their subscription", async () => {
    vi.useFakeTimers();
    const t = await activeTeam(undefined, DRIVE, { coalesceMs: 300 });
    const bobSub = await openSubscription(t, BOB);
    const aliceSub = await openSubscription(t, ALICE);
    expect(bobSub.ok).toBe(true);
    expect(aliceSub.ok).toBe(true);
    if (!bobSub.ok || !aliceSub.ok) return;

    // Admin removes Bob from the directory.
    const revision = ok(await t.workspace(ADMIN)).directory!.revision;
    ok(
      await t.command(ADMIN, {
        type: "saveDirectory",
        directory: {
          name: "Acme",
          members: TEAM.filter((m) => m.address !== BOB),
          active: true,
          revision,
        },
      }),
    );

    // Bob receives no event and his subscription ends.
    const bobStep = await nextEvent(bobSub.iterator, 300);
    expect(bobStep.done).toBe(true);

    // Alice (still a member) receives the directory change event.
    const aliceStep = await nextEvent(aliceSub.iterator, 300);
    expect(aliceStep.done).toBe(false);

    // Subsequent commands emit nothing to Bob, and Bob cannot resubscribe.
    ok(await t.command(ALICE, submitCommand("k-after-removal")));
    await vi.advanceTimersByTimeAsync(300);
    expect((await bobSub.iterator.next()).done).toBe(true);
    expect(await openSubscription(t, BOB)).toMatchObject({
      ok: false,
      code: "FORBIDDEN",
    });

    await aliceSub.iterator.return?.();
  });

  it("allows a former member to subscribe only to changes affecting their own invoices", async () => {
    vi.useFakeTimers();
    const t = await activeTeam(undefined, DRIVE, { coalesceMs: 300 });
    const aliceInvoice = ok(
      await t.command(ALICE, submitCommand("alice-1", { invoiceNo: "INV-A1" })),
    ).submission!;

    // Remove Alice: she has a published invoice, so she is a former member (ADR 0008).
    const revision = ok(await t.workspace(ADMIN)).directory!.revision;
    ok(
      await t.command(ADMIN, {
        type: "saveDirectory",
        directory: {
          name: "Acme",
          members: TEAM.filter((m) => m.address !== ALICE),
          active: true,
          revision,
        },
      }),
    );

    const formerSub = await openSubscription(t, ALICE, DRIVE);
    expect(formerSub.ok).toBe(true);
    if (!formerSub.ok) return;

    // Bob submits an invoice: Alice (former member) must learn nothing.
    ok(await t.command(BOB, submitCommand("bob-1", { invoiceNo: "INV-B1" })));
    let leaked = false;
    const waitOwn = formerSub.iterator.next().then((r) => {
      if (!r.done) leaked = true;
      return r;
    });
    await vi.advanceTimersByTimeAsync(500);
    expect(leaked).toBe(false);

    // Reviewer accepts Alice's own invoice: Alice DOES receive a change event.
    ok(
      await t.command(REVIEWER, {
        type: "accept",
        submissionId: aliceInvoice.id,
      }),
    );
    await vi.advanceTimersByTimeAsync(300);
    const received = await waitOwn;
    expect(received.done).toBe(false);
    if (!received.done) {
      expect(received.value.data?.billingChanged).toMatchObject({ seq: 1 });
    }

    await formerSub.iterator.return?.();
  });

  it("bounds open subscriptions per caller and frees slots on close", async () => {
    const t = await activeTeam(undefined, DRIVE, {
      maxSubscriptionsPerCaller: 2,
    });
    const s1 = await openSubscription(t, ALICE);
    const s2 = await openSubscription(t, ALICE);
    const s3 = await openSubscription(t, ALICE);
    expect(s1.ok).toBe(true);
    expect(s2.ok).toBe(true);
    expect(s3).toMatchObject({ ok: false, code: "LIMIT_REACHED" });

    // Another caller has their own quota.
    const bob = await openSubscription(t, BOB);
    expect(bob.ok).toBe(true);

    // Closing one frees a slot for Alice.
    if (s1.ok) await s1.iterator.return?.();
    const s4 = await openSubscription(t, ALICE);
    expect(s4.ok).toBe(true);

    if (s2.ok) await s2.iterator.return?.();
    if (s4.ok) await s4.iterator.return?.();
    if (bob.ok) await bob.iterator.return?.();
  });

  it("emits on background sweep repairs and reactor workspace notifications, isolated per drive", async () => {
    vi.useFakeTimers();
    const t = await activeTeam(undefined, DRIVE, { coalesceMs: 300 });
    await activeTeam(t.db, OTHER_DRIVE, { coalesceMs: 300 });

    const sub = await openSubscription(t, ALICE, DRIVE);
    expect(sub.ok).toBe(true);
    if (!sub.ok) return;

    // A command on OTHER_DRIVE must not notify subscribers on DRIVE.
    ok(await t.command(ALICE, submitCommand("other-1"), OTHER_DRIVE));
    let wrongDrive = false;
    const pending = sub.iterator.next().then((r) => {
      if (!r.done) wrongDrive = true;
      return r;
    });
    await vi.advanceTimersByTimeAsync(500);
    expect(wrongDrive).toBe(false);

    // A sweep repair on DRIVE notifies DRIVE subscribers.
    const submitted = ok(
      await t.command(ALICE, submitCommand("repair-1")),
    ).submission!;
    await vi.advanceTimersByTimeAsync(300);
    const afterSubmit = await pending;
    expect(afterSubmit.done).toBe(false);

    // Leave a transition half-done, make it stale, and let the sweep repair it.
    const lose = () => {
      t.documents.beforeWorkspaceDispatch = (actions) => {
        if (actions.some((a) => a.type === "COMPLETE_TRANSITION")) {
          t.documents.beforeWorkspaceDispatch = undefined;
          return Promise.reject(new Error("lost completion"));
        }
        return Promise.resolve();
      };
    };
    lose();
    await t.command(REVIEWER, { type: "accept", submissionId: submitted.id });
    advance(STALE);
    const report = await t.api.sweep({ repair: {} });
    expect(report.repaired).toBe(1);

    const afterRepair = await nextEvent(sub.iterator, 300);
    expect(afterRepair.done).toBe(false);

    await sub.iterator.return?.();
  });

  it("forwards verified workspace and ledger document events while ignoring unknown documents", async () => {
    vi.useFakeTimers();
    const t = await activeTeam(undefined, DRIVE, { coalesceMs: 300 });
    const lookup = await t.documents.findWorkspace(DRIVE);
    expect(lookup.kind).toBe("found");
    if (lookup.kind !== "found") return;
    const { workspaceId, ledgerDriveId } = lookup.workspace;

    const sub = await openSubscription(t, ALICE, DRIVE);
    expect(sub.ok).toBe(true);
    if (!sub.ok) return;

    // A forged or unrelated workspace/ledger id must emit nothing.
    t.api.notifyWorkspaceDocument("forged-workspace-id");
    t.api.notifyLedgerDocument("forged-ledger-id");
    let spurious = false;
    const waiting = sub.iterator.next().then((r) => {
      if (!r.done) spurious = true;
      return r;
    });
    await vi.advanceTimersByTimeAsync(500);
    expect(spurious).toBe(false);

    // Verified workspace document change notifies subscribers.
    t.api.notifyWorkspaceDocument(workspaceId);
    await vi.advanceTimersByTimeAsync(300);
    const fromWorkspace = await waiting;
    expect(fromWorkspace.done).toBe(false);

    // Verified ledger invoice change notifies subscribers.
    t.api.notifyLedgerDocument(ledgerDriveId);
    const fromLedger = await nextEvent(sub.iterator, 300);
    expect(fromLedger.done).toBe(false);

    // Out-of-band app-drive READ revocation ends a member subscription on next event.
    t.host.revokeDriveRead(ALICE);
    t.api.notifyWorkspaceDocument(workspaceId);
    const revoked = await nextEvent(sub.iterator, 300);
    expect(revoked.done).toBe(true);
  });

  it("closes all open streams on dispose", async () => {
    const t = await activeTeam();
    const sub = await openSubscription(t, ALICE, DRIVE);
    expect(sub.ok).toBe(true);
    if (!sub.ok) return;

    const pending = sub.iterator.next();
    t.api.dispose();
    expect((await pending).done).toBe(true);
  });
});
