/**
 * Live workspace change notifications for `billingChanged(driveId)` (ADR 0023).
 *
 * - Events carry only `{ seq, at }` — zero invoice, member, or organization data.
 * - Bursts on the same drive coalesce into a single flush per fixed window
 *   (`coalesceMs`, default 300 ms).
 * - Open subscriptions are bounded per caller (`maxSubscriptionsPerCaller`,
 *   default 5); excess requests fail with `LIMIT_REACHED`.
 * - Each subscriber re-checks its authorization right before every emitted
 *   event; a removed member receives no event and their stream ends.
 */
import type { BillingChangeEvent } from "../../billing/protocol.js";
import { fail } from "./errors.js";

export const DEFAULT_COALESCE_MS = 300;
export const DEFAULT_MAX_SUBSCRIPTIONS_PER_CALLER = 5;

/** How long the subscribers told of one change share what they read of it. */
const SHARED_READ_MS = 1_000;

/**
 * Reads the workspace once for all the subscribers told of one change. One
 * that takes the change later reads for itself: rights may have changed.
 */
export type SharedRead = <T>(read: () => Promise<T>) => Promise<T>;

export function sharedRead(clock: () => number = Date.now): SharedRead {
  let shared: { at: number; answer: Promise<unknown> } | undefined;
  return <T>(read: () => Promise<T>) => {
    if (!shared) shared = { at: clock(), answer: read() };
    else if (clock() - shared.at > SHARED_READ_MS) return read();
    return shared.answer as Promise<T>;
  };
}

/** `once` is for the workspace alone: a check asks nothing else through it. */
export type LiveEmitCheck = (
  once: SharedRead,
) => Promise<{ allowed: true; emit: boolean } | { allowed: false }>;

export type OpenLiveSubscription = {
  driveId: string;
  callerAddress: string;
  workspaceId: string;
  ledgerDriveId: string;
  checkBeforeEmit: LiveEmitCheck;
};

export type LiveChangeHubOptions = {
  now: () => Date;
  coalesceMs?: number;
  maxSubscriptionsPerCaller?: number;
  onUnexpected?: (error: unknown) => void;
};

class ChangeStream implements AsyncIterableIterator<BillingChangeEvent> {
  #closed = false;
  #dirty = false;
  #once: SharedRead | null = null;
  #seq = 0;
  #wake: (() => void) | null = null;
  readonly #now: () => Date;
  readonly #checkBeforeEmit: LiveEmitCheck;
  readonly #onClose: () => void;
  readonly #onUnexpected?: (error: unknown) => void;

  constructor(
    now: () => Date,
    checkBeforeEmit: LiveEmitCheck,
    onClose: () => void,
    onUnexpected?: (error: unknown) => void,
  ) {
    this.#now = now;
    this.#checkBeforeEmit = checkBeforeEmit;
    this.#onClose = onClose;
    this.#onUnexpected = onUnexpected;
  }

  /** Marks this stream as having a pending change and wakes any waiter. */
  notify(once: SharedRead): void {
    if (this.#closed) return;
    this.#dirty = true;
    this.#once = once;
    const wake = this.#wake;
    this.#wake = null;
    wake?.();
  }

  /** Terminates the stream and releases its registration immediately. */
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#dirty = false;
    this.#once = null;
    const wake = this.#wake;
    this.#wake = null;
    this.#onClose();
    wake?.();
  }

  #isClosed(): boolean {
    return this.#closed;
  }

  async next(): Promise<IteratorResult<BillingChangeEvent>> {
    while (!this.#isClosed()) {
      if (!this.#dirty) {
        await new Promise<void>((resolve) => {
          this.#wake = resolve;
        });
        if (this.#isClosed()) break;
      }
      this.#dirty = false;
      const once = this.#once ?? sharedRead();
      this.#once = null;
      let verdict: Awaited<ReturnType<LiveEmitCheck>>;
      try {
        verdict = await this.#checkBeforeEmit(once);
      } catch (error) {
        this.#onUnexpected?.(error);
        // Fail closed on unexpected error: do not emit without verifying access.
        continue;
      }
      if (this.#isClosed()) break;
      if (!verdict.allowed) {
        this.close();
        break;
      }
      if (verdict.emit) {
        this.#seq += 1;
        return {
          done: false,
          value: { seq: this.#seq, at: this.#now().toISOString() },
        };
      }
    }
    return { done: true, value: undefined };
  }

  return(): Promise<IteratorResult<BillingChangeEvent>> {
    this.close();
    return Promise.resolve({ done: true, value: undefined });
  }

  throw(error?: unknown): Promise<IteratorResult<BillingChangeEvent>> {
    this.close();
    return Promise.reject(
      error instanceof Error ? error : new Error(String(error)),
    );
  }

  [Symbol.asyncIterator](): AsyncIterableIterator<BillingChangeEvent> {
    return this;
  }
}

type DriveBucket = {
  streams: Set<ChangeStream>;
  timer: ReturnType<typeof setTimeout> | undefined;
  workspaceIds: Set<string>;
  ledgerDriveIds: Set<string>;
};

export function createLiveChangeHub(options: LiveChangeHubOptions) {
  const coalesceMs = Math.max(0, options.coalesceMs ?? DEFAULT_COALESCE_MS);
  const maxPerCaller = Math.max(
    1,
    options.maxSubscriptionsPerCaller ?? DEFAULT_MAX_SUBSCRIPTIONS_PER_CALLER,
  );
  const byDrive = new Map<string, DriveBucket>();
  const countByCaller = new Map<string, number>();
  const drivesByWorkspace = new Map<string, Set<string>>();
  const drivesByLedger = new Map<string, Set<string>>();

  function linkReverse(
    index: Map<string, Set<string>>,
    key: string,
    driveId: string,
  ): void {
    let set = index.get(key);
    if (!set) {
      set = new Set();
      index.set(key, set);
    }
    set.add(driveId);
  }

  function unlinkReverse(
    index: Map<string, Set<string>>,
    key: string,
    driveId: string,
  ): void {
    const set = index.get(key);
    if (!set) return;
    set.delete(driveId);
    if (set.size === 0) index.delete(key);
  }

  function open(
    params: OpenLiveSubscription,
  ): AsyncIterableIterator<BillingChangeEvent> {
    const caller = params.callerAddress.toLowerCase();
    const currentCount = countByCaller.get(caller) ?? 0;
    if (currentCount >= maxPerCaller) {
      fail(
        "LIMIT_REACHED",
        "Too many open live update subscriptions for this account.",
      );
    }
    countByCaller.set(caller, currentCount + 1);

    let bucket = byDrive.get(params.driveId);
    if (!bucket) {
      bucket = {
        streams: new Set(),
        timer: undefined,
        workspaceIds: new Set(),
        ledgerDriveIds: new Set(),
      };
      byDrive.set(params.driveId, bucket);
    }
    bucket.workspaceIds.add(params.workspaceId);
    bucket.ledgerDriveIds.add(params.ledgerDriveId);
    linkReverse(drivesByWorkspace, params.workspaceId, params.driveId);
    linkReverse(drivesByLedger, params.ledgerDriveId, params.driveId);

    const stream = new ChangeStream(
      options.now,
      params.checkBeforeEmit,
      () => {
        const remaining = (countByCaller.get(caller) ?? 1) - 1;
        if (remaining > 0) countByCaller.set(caller, remaining);
        else countByCaller.delete(caller);

        const active = byDrive.get(params.driveId);
        if (!active) return;
        active.streams.delete(stream);
        if (active.streams.size === 0) {
          if (active.timer !== undefined) {
            clearTimeout(active.timer);
            active.timer = undefined;
          }
          for (const wsId of active.workspaceIds) {
            unlinkReverse(drivesByWorkspace, wsId, params.driveId);
          }
          for (const ledgerId of active.ledgerDriveIds) {
            unlinkReverse(drivesByLedger, ledgerId, params.driveId);
          }
          byDrive.delete(params.driveId);
        }
      },
      options.onUnexpected,
    );
    bucket.streams.add(stream);
    return stream;
  }

  function flushDrive(driveId: string): void {
    const bucket = byDrive.get(driveId);
    if (!bucket) return;
    bucket.timer = undefined;
    const once = sharedRead();
    for (const stream of [...bucket.streams]) {
      stream.notify(once);
    }
  }

  /** Schedules one coalesced change event for every active subscriber on `driveId`. */
  function notifyDrive(driveId: string): void {
    const bucket = byDrive.get(driveId);
    if (!bucket || bucket.streams.size === 0) return;
    if (bucket.timer !== undefined) return;
    if (coalesceMs === 0) {
      flushDrive(driveId);
      return;
    }
    bucket.timer = setTimeout(() => flushDrive(driveId), coalesceMs);
    bucket.timer.unref();
  }

  /** Forwards a reactor `billing/workspace` document change only for verified tracked workspaces. */
  function notifyWorkspaceDocument(workspaceId: string): void {
    const drives = drivesByWorkspace.get(workspaceId);
    if (!drives) return;
    for (const driveId of [...drives]) {
      notifyDrive(driveId);
    }
  }

  /** Forwards a reactor `powerhouse/invoice` change whose parent is a verified tracked ledger drive. */
  function notifyLedgerDocument(ledgerDriveId: string): void {
    const drives = drivesByLedger.get(ledgerDriveId);
    if (!drives) return;
    for (const driveId of [...drives]) {
      notifyDrive(driveId);
    }
  }

  /** True while any drive with active subscribers is tracking a ledger drive. */
  function hasTrackedLedgers(): boolean {
    return drivesByLedger.size > 0;
  }

  /** Clears all pending timers and cleanly ends every open subscription. */
  function dispose(): void {
    for (const bucket of [...byDrive.values()]) {
      if (bucket.timer !== undefined) {
        clearTimeout(bucket.timer);
        bucket.timer = undefined;
      }
      for (const stream of [...bucket.streams]) {
        stream.close();
      }
    }
    byDrive.clear();
    countByCaller.clear();
    drivesByWorkspace.clear();
    drivesByLedger.clear();
  }

  return {
    open,
    notifyDrive,
    notifyWorkspaceDocument,
    notifyLedgerDocument,
    hasTrackedLedgers,
    dispose,
  };
}
