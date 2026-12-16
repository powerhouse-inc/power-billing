/**
 * Where each account's private space settings and draft links live: the
 * device index, one Billing Private Index document in this device's
 * device-only drafts drive (ADR 0001).
 *
 * Trust: the device index is an index this device created. Its id is kept in
 * this browser's storage right after it is initialized (`device-anchor.ts`,
 * ADR 0012), and only anchored indexes are ever read. An index that arrived
 * by sync, or that sits in any other drive, is never read, whatever its
 * fields say; a document's own fields never decide trust. Reset retires the
 * anchors: never read again, but their drives stay watched for a sync with
 * the organization's host.
 *
 * Links stay in the device index too, also for drafts in the personal drive:
 * nothing about submissions goes to the personal Switchboard, and that host
 * needs no Billing model installed.
 *
 * Every write goes through the verified on-device client (the port) and is
 * checked by `assertPrivateIndexTarget`, against the sync remotes read right
 * before it, so the index never reaches the app drive or any host. It holds
 * no tokens and no invoice content.
 */
import { generateId } from "document-model";
import type { DeviceAnchors } from "./device-anchor.js";
import { assertPrivateIndexTarget } from "./guards.js";
import {
  comparableOrigin,
  NO_KNOWN_ORGANIZATION_HOSTS,
  organizationOriginsOf,
} from "./personal-endpoint.js";
import type {
  KnownOrganizationHosts,
  RemoteRegistration,
} from "./personal-endpoint.js";
import { BillingPrivateIndex } from "./private-index-model.js";
import type {
  PrivateIndexAction,
  PrivateIndexEntry,
} from "./private-index-model.js";
import type { DraftLocation, PrivateStoragePort } from "./workspace.js";

export type AccountKey = string & { readonly __brand: "AccountKey" };

export function accountKeyFor({
  address,
  chainId,
}: {
  address: string;
  chainId: number;
}): AccountKey | null {
  const normalized = address.trim().toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(normalized)) return null;
  if (!Number.isSafeInteger(chainId) || chainId <= 0) return null;
  return `eip155:${chainId}:${normalized}` as AccountKey;
}

export interface PersonalDriveRecord {
  driveId: string;
  name: string;
  url: string;
  origin: string;
  graphqlEndpoint: string;
  confirmedAt: string;
}

interface RecordBase {
  version: 1;
  /** This device's drive for device-only drafts, once created. */
  localDriveId: string | null;
}

/** New drafts go to the device unless a confirmed personal drive exists. */
export type WorkspaceRecord =
  | (RecordBase & {
      destination: "device";
      personal: PersonalDriveRecord | null;
    })
  | (RecordBase & { destination: "personal"; personal: PersonalDriveRecord });

/** A private draft's latest submission to one app drive. */
export interface PrivateDraftLink {
  organizationDriveId: string;
  draftId: string;
  submissionId: string;
  submissionKey: string;
  submittedAt: string;
  revision: number;
}

/**
 * What can end a refusal of the private space:
 * - `none`: nothing in Billing. The environment must change (Connect gets a
 *   local reactor, the browser keeps site storage) or Billing reloads.
 * - `reset`: Settings > Reset retires this device's index; the next draft
 *   starts a new device-only drafts drive.
 * - `settings`: the personal-drive settings are wrong; Disconnect or Reset.
 * - `connect`: a private drive syncs with the organization's host, or with a
 *   host Billing cannot identify, or a private document also sits in another
 *   drive. Only a change in Connect (removing that sync) ends it, and Billing
 *   reopens by itself once it is gone. Reset is not offered: it would turn
 *   the only warning off while that drive keeps syncing.
 */
export type RefusalRecovery = "none" | "reset" | "settings" | "connect";

/** The private space is closed, with what can end it. */
export class PrivateSpaceRefusal extends Error {
  readonly recovery: RefusalRecovery;
  constructor(reason: string, recovery: RefusalRecovery) {
    super(reason);
    this.name = "PrivateSpaceRefusal";
    this.recovery = recovery;
  }
}

export type RegistryRead =
  | {
      kind: "empty";
      /** Device-only drives of indexes Reset retired: watched, never read. */
      retiredDriveIds: string[];
    }
  | {
      kind: "ok";
      record: WorkspaceRecord;
      links: PrivateDraftLink[];
      /**
       * Every device-only drive this device created for the account: usually
       * one, two when tabs raced on first use. Drafts are listed from all.
       */
      deviceDriveIds: string[];
      /** The device index documents, so changes to them can be followed. */
      indexDocumentIds: string[];
      /** When the settings last changed; null when they never did. */
      settingsUpdatedAt: string | null;
      /** Device-only drives of indexes Reset retired: watched, never read. */
      retiredDriveIds: string[];
    }
  | { kind: "refused"; reason: string; recovery: RefusalRecovery };

export interface DeviceSetup {
  /** A device-only drive that already holds drafts (from the old settings). */
  preferDriveId?: string | null;
}

export interface WorkspaceRegistry {
  /** This device's settings for the account, and its links, from the device index. */
  read(account: AccountKey): Promise<RegistryRead>;
  /** The device-only drive, creating it and its index on first use. */
  ensureDeviceDrive(account: AccountKey, setup?: DeviceSetup): Promise<string>;
  connect(account: AccountKey, personal: PersonalDriveRecord): Promise<void>;
  /** Forgets the personal drive on this device; new drafts go to the device. */
  disconnect(account: AccountKey): Promise<void>;
  choose(account: AccountKey, destination: DraftLocation): Promise<void>;
  /**
   * Writes settings moved from old browser storage in one batch. Rejects with
   * `PrivateIndexRefusedError` when the model refuses them.
   */
  restoreSettings(
    account: AccountKey,
    personal: PersonalDriveRecord,
    destination: DraftLocation,
  ): Promise<void>;
  /** Links drafts to submissions in the device index. */
  recordSubmissions(
    account: AccountKey,
    links: readonly PrivateDraftLink[],
  ): Promise<void>;
  /**
   * Retires this device's indexes of the account (Settings > Reset), without
   * reading them: the next draft starts a new device-only drafts drive.
   * Nothing is deleted, and the retired drives stay watched for a sync with
   * the organization's host.
   */
  retire(account: AccountKey): void;
  /**
   * Every organization drive and host this device opened Billing from, read
   * from browser storage on each call (ADR 0012). Empty without storage, where
   * the private space stays closed anyway.
   */
  organizationHosts(): KnownOrganizationHosts;
  isDeviceDrive(driveId: string): boolean;
  /**
   * Remembers the app drive Billing is open on as an organization drive, with
   * the hosts it syncs with now. Call it only once the drive is known not to
   * be one of the account's private drives.
   */
  rememberOrganizationDrive(): void;
}

export type IndexPort = Pick<
  PrivateStoragePort,
  | "listRemotes"
  | "driveExists"
  | "listParents"
  | "createLocalDrive"
  | "listPrivateIndexes"
  | "createPrivateIndex"
  | "executePrivateIndex"
>;

/** Runs `run` alone among callers of the same name. */
export type Lock = <T>(name: string, run: () => Promise<T>) => Promise<T>;

const tabQueues = new Map<string, Promise<unknown>>();

/** One caller at a time per name, within this tab. */
export const tabLock: Lock = (name, run) => {
  const previous = tabQueues.get(name) ?? Promise.resolve();
  const next = previous.then(run, run);
  const settled = next.catch(() => undefined);
  tabQueues.set(name, settled);
  void settled.then(() => {
    if (tabQueues.get(name) === settled) tabQueues.delete(name);
  });
  return next;
};

/** One caller at a time per name across this browser's tabs, where it can. */
export function browserLock(): Lock {
  const locks =
    typeof navigator === "undefined"
      ? undefined
      : (navigator as { locks?: LockManager }).locks;
  if (!locks) return tabLock;
  return (name, run) => locks.request(name, run);
}

export const DEVICE_DRIVE_NAME = "Billing · private drafts (this device)";

export const DEVICE_DRIVE_SYNCING_REASON =
  "Your device-only drafts drive has started syncing somewhere Billing did not set up. Billing stopped writing to it to keep the drafts private. Remove that sync in Connect's drive settings, or reset this device's private space in Settings to start a new device-only drafts drive.";

/** Where a device-only drive syncs with the organization's host, or with a host Billing cannot identify. */
export function deviceDriveSyncingWithOrganizationReason(
  origins: readonly string[],
): string {
  return `Your device-only drafts drive has started syncing with your organization's host (${origins.join(", ")}). Billing stopped writing to it; drafts already in that drive may have reached that host. Remove that sync in Connect's drive settings; Billing checks again when it is gone.`;
}

export function retiredDriveSyncingWithOrganizationReason(
  origins: readonly string[],
): string {
  return `A device-only drafts drive you reset earlier has started syncing with your organization's host (${origins.join(", ")}). Its drafts may have reached that host. Remove that sync in Connect's drive settings; Billing checks again when it is gone.`;
}

export function documentInAnotherDriveReason(
  what: string,
  driveIds: readonly string[],
): string {
  return `${what} also sits in another drive (${driveIds.join(", ")}), so it could sync from there. Billing stopped; remove it from that drive in Connect, then reload Billing.`;
}

export const DEVICE_INDEX_MISSING_REASON =
  "Billing cannot find this device's private-draft settings in its device-only drafts drive. Reset this device's private space in Settings to start a new device-only drafts drive; no draft is deleted.";

export const NO_LOCAL_REACTOR_REASON =
  "This Connect has no local reactor, so a draft would be stored on a server. Private drafts need Connect's local storage.";

export const NO_BROWSER_STORAGE_REASON =
  "This browser keeps no site storage, so Billing cannot tell its own private-draft settings from synced ones. Private drafts need browser storage.";

const UNKNOWN_HOST = "a host Billing cannot identify";

export interface SyncProblem {
  reason: string;
  recovery: RefusalRecovery;
}

/**
 * Why device-only drives with these sync remotes cannot be used, or null when
 * none of them syncs. A remote on the organization's host, or on a host whose
 * URL Billing cannot read, can only be ended in Connect (`connect`); any other
 * remote can also be left behind with Reset.
 */
export function deviceDriveSyncProblem({
  driveIds,
  remotes,
  organizationOrigins,
}: {
  driveIds: readonly string[];
  remotes: readonly RemoteRegistration[];
  organizationOrigins: readonly string[];
}): SyncProblem | null {
  const syncing = remotes.filter((remote) => driveIds.includes(remote.driveId));
  if (syncing.length === 0) return null;
  const hosts = organizationHostsOf(syncing, organizationOrigins);
  return hosts.length > 0
    ? {
        reason: deviceDriveSyncingWithOrganizationReason(hosts),
        recovery: "connect",
      }
    : { reason: DEVICE_DRIVE_SYNCING_REASON, recovery: "reset" };
}

/** The organization's hosts (or "unknown") among these remotes. */
function organizationHostsOf(
  remotes: readonly RemoteRegistration[],
  organizationOrigins: readonly string[],
): string[] {
  const hosts = new Set<string>();
  for (const remote of remotes) {
    const origin = remote.url ? comparableOrigin(remote.url) : null;
    if (origin === null) hosts.add(UNKNOWN_HOST);
    else if (organizationOrigins.includes(origin)) hosts.add(origin);
  }
  return [...hosts];
}

export function recordOf(entry: PrivateIndexEntry): WorkspaceRecord {
  const { personalDrive, destination } = entry.state;
  if (destination === "PERSONAL" && personalDrive) {
    return {
      version: 1,
      localDriveId: entry.driveId,
      destination: "personal",
      personal: personalDrive,
    };
  }
  return {
    version: 1,
    localDriveId: entry.driveId,
    destination: "device",
    personal: personalDrive ?? null,
  };
}

function linksOf(entries: readonly PrivateIndexEntry[]): PrivateDraftLink[] {
  const latest = new Map<string, PrivateDraftLink>();
  for (const entry of entries) {
    for (const link of entry.state.links) {
      const key = `${link.organizationDriveId}\n${link.draftId}`;
      const known = latest.get(key);
      if (known && known.revision >= link.revision) continue;
      latest.set(key, {
        organizationDriveId: link.organizationDriveId,
        draftId: link.draftId,
        submissionId: link.submissionId,
        submissionKey: link.submissionKey,
        submittedAt: link.submittedAt,
        revision: link.revision,
      });
    }
  }
  return [...latest.values()];
}

type Snapshot =
  | { kind: "refused"; reason: string; recovery: RefusalRecovery }
  | {
      kind: "ready";
      device: PrivateIndexEntry[];
      retiredDriveIds: string[];
    };

const { actions } = BillingPrivateIndex;

export function createIndexRegistry({
  port,
  anchors,
  organizationDriveId,
  lock = tabLock,
  now = () => new Date().toISOString(),
  newId = generateId,
}: {
  port: IndexPort;
  /** The indexes this device created; null where the browser keeps none. */
  anchors: DeviceAnchors | null;
  /** The app drive Billing is open on: never a target. */
  organizationDriveId: string;
  lock?: Lock;
  now?: () => string;
  newId?: () => string;
}): WorkspaceRegistry {
  const refused = (reason: string, recovery: RefusalRecovery): Snapshot => ({
    kind: "refused",
    reason,
    recovery,
  });

  const organizationHosts = (): KnownOrganizationHosts =>
    anchors?.organizationHosts() ?? NO_KNOWN_ORGANIZATION_HOSTS;

  /** This device's indexes of the account, oldest first, or why not. */
  async function snapshot(account: AccountKey): Promise<Snapshot> {
    if (port.listRemotes() === null) {
      return refused(NO_LOCAL_REACTOR_REASON, "none");
    }
    if (anchors === null) return refused(NO_BROWSER_STORAGE_REASON, "none");
    const device: PrivateIndexEntry[] = [];
    for (const anchor of anchors.list(account)) {
      if (anchor.driveId === organizationDriveId) {
        return refused(DEVICE_INDEX_MISSING_REASON, "reset");
      }
      // A device-only drive removed in Connect: start again on next use.
      if (!(await port.driveExists(anchor.driveId))) continue;
      const entry = (await port.listPrivateIndexes(anchor.driveId)).find(
        (candidate) => candidate.documentId === anchor.documentId,
      );
      if (entry?.state.account !== account) {
        return refused(DEVICE_INDEX_MISSING_REASON, "reset");
      }
      // A drive that lists the index syncs it too, not only the drive it was
      // created in (reactor: an ADD_RELATIONSHIP from any drive makes the
      // target a member of that drive's collection).
      const elsewhere = (await port.listParents(anchor.documentId)).filter(
        (parent) => parent !== anchor.driveId,
      );
      if (elsewhere.length > 0) {
        return refused(
          documentInAnotherDriveReason(
            "This device's private-draft settings",
            elsewhere,
          ),
          "connect",
        );
      }
      device.push(entry);
    }
    const retiredDriveIds: string[] = [];
    for (const anchor of anchors.listRetired(account)) {
      if (
        !retiredDriveIds.includes(anchor.driveId) &&
        (await port.driveExists(anchor.driveId))
      ) {
        retiredDriveIds.push(anchor.driveId);
      }
    }

    // The sync remotes as they are now, after every read above.
    const remotes = port.listRemotes();
    if (remotes === null) return refused(NO_LOCAL_REACTOR_REASON, "none");
    const organizationOrigins = organizationOriginsOf({
      remotes,
      organizationDriveId,
      known: organizationHosts(),
    });
    const syncing = deviceDriveSyncProblem({
      driveIds: device.map((entry) => entry.driveId),
      remotes,
      organizationOrigins,
    });
    if (syncing) return refused(syncing.reason, syncing.recovery);
    const retiredHosts = organizationHostsOf(
      remotes.filter((remote) => retiredDriveIds.includes(remote.driveId)),
      organizationOrigins,
    ).filter((host) => host !== UNKNOWN_HOST);
    if (retiredHosts.length > 0) {
      return refused(
        retiredDriveSyncingWithOrganizationReason(retiredHosts),
        "connect",
      );
    }
    return { kind: "ready", device, retiredDriveIds };
  }

  async function ready(account: AccountKey): Promise<PrivateIndexEntry[]> {
    const snap = await snapshot(account);
    if (snap.kind === "refused") {
      throw new PrivateSpaceRefusal(snap.reason, snap.recovery);
    }
    return snap.device;
  }

  /** Checks the target against the sync remotes as they are now, then writes. */
  async function write(
    target: { documentId: string; driveId: string },
    list: PrivateIndexAction[],
  ): Promise<void> {
    assertPrivateIndexTarget({
      driveId: target.driveId,
      organizationDriveId,
      remotes: port.listRemotes(),
      known: organizationHosts(),
    });
    await port.executePrivateIndex(target.documentId, list);
  }

  async function createIndex(
    account: AccountKey,
    driveId: string,
  ): Promise<void> {
    assertPrivateIndexTarget({
      driveId,
      organizationDriveId,
      remotes: port.listRemotes(),
      known: organizationHosts(),
    });
    const documentId = await port.createPrivateIndex(driveId);
    await write({ documentId, driveId }, [
      actions.initializeIndex({ account, at: now() }),
    ]);
    // Anchored as soon as it is initialized, and before any other write: an
    // index that failed to set up is never read, and a later refused write
    // cannot make the next load create another drive and index.
    anchors?.add(account, { documentId, driveId });
  }

  function ensureDeviceDrive(
    account: AccountKey,
    setup: DeviceSetup = {},
  ): Promise<string> {
    // Two tabs, or create and connect at once, would each make a drive.
    return lock(`billing-device-index:${account}`, async () => {
      const existing = (await ready(account)).at(0);
      if (existing) return existing.driveId;
      let driveId: string | null = null;
      const preferred = setup.preferDriveId;
      if (
        preferred &&
        preferred !== organizationDriveId &&
        (await port.driveExists(preferred))
      ) {
        const remotes = port.listRemotes() ?? [];
        const syncing = deviceDriveSyncProblem({
          driveIds: [preferred],
          remotes,
          organizationOrigins: organizationOriginsOf({
            remotes,
            organizationDriveId,
            known: organizationHosts(),
          }),
        });
        if (syncing) {
          throw new PrivateSpaceRefusal(syncing.reason, syncing.recovery);
        }
        driveId = preferred;
      }
      driveId ??= await port.createLocalDrive(DEVICE_DRIVE_NAME);
      await createIndex(account, driveId);
      return driveId;
    });
  }

  async function updateDevice(
    account: AccountKey,
    list: PrivateIndexAction[],
  ): Promise<void> {
    await ensureDeviceDrive(account);
    const device = (await ready(account)).at(0);
    if (!device) throw new Error("Your private workspace is not open.");
    await write(device, list);
  }

  return {
    async read(account) {
      const snap = await snapshot(account);
      if (snap.kind === "refused") return snap;
      const primary = snap.device.at(0);
      if (!primary) {
        return { kind: "empty", retiredDriveIds: snap.retiredDriveIds };
      }
      return {
        kind: "ok",
        record: recordOf(primary),
        links: linksOf(snap.device),
        deviceDriveIds: [...new Set(snap.device.map((entry) => entry.driveId))],
        indexDocumentIds: snap.device.map((entry) => entry.documentId),
        settingsUpdatedAt: primary.state.settingsUpdatedAt ?? null,
        retiredDriveIds: snap.retiredDriveIds,
      };
    },

    ensureDeviceDrive,

    connect: (account, personal) =>
      updateDevice(account, [actions.connectPersonalDrive(personal)]),

    disconnect: (account) =>
      updateDevice(account, [actions.disconnectPersonalDrive({ at: now() })]),

    choose: (account, destination) =>
      updateDevice(account, [
        actions.setDraftDestination({
          destination: destination === "personal" ? "PERSONAL" : "DEVICE",
          at: now(),
        }),
      ]),

    restoreSettings: (account, personal, destination) =>
      updateDevice(account, [
        actions.connectPersonalDrive(personal),
        ...(destination === "personal"
          ? []
          : [
              actions.setDraftDestination({ destination: "DEVICE", at: now() }),
            ]),
      ]),

    async recordSubmissions(account, links) {
      if (links.length === 0) return;
      await updateDevice(
        account,
        links.map((link) =>
          actions.recordSubmission({ ...link, id: newId(), at: now() }),
        ),
      );
    },

    retire(account) {
      anchors?.retire(account);
    },

    organizationHosts,
    isDeviceDrive: (driveId) => anchors?.isDeviceDrive(driveId) ?? true,

    rememberOrganizationDrive() {
      const remotes = port.listRemotes() ?? [];
      anchors?.rememberOrganizationDrive({
        driveId: organizationDriveId,
        origins: remotes
          .filter((remote) => remote.driveId === organizationDriveId)
          .flatMap((remote) => (remote.url ? [remote.url] : [])),
      });
    },
  };
}
