import type { Action } from "document-model";
import { guardDraftDispatch } from "./guards.js";
import { draftAccessOf } from "./draft-index.js";
import type { InvoiceDocument } from "@powerhousedao/invoice/document-models/invoice";
import {
  ambientRenownTokenProvider,
  useReactorClient,
  useSync,
  useUser,
  waitForDocumentReady,
} from "@powerhousedao/reactor-browser";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import {
  createConnectStoragePort,
  INVOICE_DOCUMENT_TYPE,
  resolveLocalReactor,
} from "./connect-port.js";
import { browserDeviceAnchors } from "./device-anchor.js";
import {
  createDeviceAttachmentService,
  createPersonalAttachmentService,
  indexedDbFileBackend,
  withWriteCheck,
} from "./draft-files.js";
import { publishDraftIndex, revokeDraftIndex } from "./draft-index.js";
import type { DraftEntry } from "./draft-index.js";
import { browserLegacyStorage } from "./legacy-storage.js";
import {
  discoverPersonalDrive,
  organizationOriginsOf,
} from "./personal-endpoint.js";
import type {
  ParsedDriveUrl,
  RemoteRegistration,
} from "./personal-endpoint.js";
import { PrivateWorkspaceSettings } from "./PrivateWorkspaceSettings.js";
import type { SettingsModel } from "./PrivateWorkspaceSettings.js";
import { PRIVATE_INDEX_DOCUMENT_TYPE } from "./private-index-model.js";
import { PROFILE_DOCUMENT_TYPE } from "./contributor-profile-model.js";
import type { ContributorProfileState } from "./contributor-profile-model.js";
import type { ContributorProfileValues } from "../../../billing/contributorProfile.js";
import { concernsPrivateSpace, debounce } from "./refresh-filter.js";
import type { PrivateScope } from "./refresh-filter.js";
import { browserLock, createIndexRegistry } from "./registry.js";
import type { PrivateDraftLink, WorkspaceRegistry } from "./registry.js";
import {
  connectPersonalDrive,
  deletePrivateDraft,
  disconnectPersonalDrive,
  DRAFT_NOT_IN_SPACE_REASON,
  draftWriteProblem,
  loadPrivateWorkspace,
  privateSpaceProblem,
  resetPrivateSpace,
  savePrivateProfile,
  setDraftDestination,
} from "./workspace.js";
import type {
  CreatePrivateDraftOptions,
  DraftLocation,
  PrivateStoragePort,
  PrivateWorkspaceView,
} from "./workspace.js";

export interface PrivateWorkspace {
  /** This account's private invoices on this device: device-only and synced personal drafts. */
  drafts: InvoiceDocument[];
  /** Where each draft lives, by document id. */
  locations: Readonly<Record<string, DraftLocation>>;
  loading: boolean;
  /** Why the private workspace is closed, or null. When set, `drafts` is empty and `create` rejects. */
  error: string | null;
  /** Apply invoice content changes through the editor guard. */
  editDraft: (id: string, actions: Action[]) => Promise<void>;
  /** Creates a new private draft where the contributor chose. */
  create: (options?: CreatePrivateDraftOptions) => Promise<string>;
  /** Where new drafts are saved, e.g. "This device" or "Personal Switchboard · alice.example". */
  sourceLabel: string;
  /** The connected personal Switchboard drive, or null (top-bar sync state). */
  personalDriveId: string | null;
  /** The saved private profile used to prefill new drafts, or null. */
  profile: ContributorProfileState | null;
  /** Saves the private profile in the private workspace. */
  saveProfile: (values: ContributorProfileValues) => Promise<void>;
  /** The Settings > Private workspace panel (no heading: the shell owns it). */
  settings: ReactNode;
  /** Each private draft's latest submission to this app drive, by draft id. */
  links: ReadonlyMap<string, DraftSubmissionLink>;
  /**
   * Links a private draft to its submission in the private index of the drive
   * holding the draft. Never written to the app drive.
   */
  recordSubmission: (link: DraftSubmissionLink) => Promise<void>;
  /**
   * Deletes one of this account's private drafts, its files on this device,
   * its id and links in the private index (ticket 41). Never touches the
   * organization. Rejects with a user-facing message, leaving the draft listed.
   */
  deleteDraft: (draftId: string) => Promise<void>;
}

/** A private draft's submission, as the Billing shell shows it. */
export type DraftSubmissionLink = Omit<PrivateDraftLink, "organizationDriveId">;

const NO_LINKS: ReadonlyMap<string, DraftSubmissionLink> = new Map();

const LOADING_LABEL = "Private drafts";
const INITIAL_SYNC_TIMEOUT_MS = 30_000;
const REFRESH_DEBOUNCE_MS = 250;
/**
 * How often the open space re-checks its drives' sync remotes without a sync
 * event. It reads the in-memory remote list only; reactor-browser's own
 * `useConnectionStates` re-reads remotes every 5 s for the same reason (no
 * event announces a new remote in-process).
 */
const SYNC_CHECK_INTERVAL_MS = 2_000;
const NO_SCOPE: PrivateScope = { documentIds: new Set(), driveIds: new Set() };

const LOOSE_DOCUMENT_SYNCING_REASON =
  "A document of your private space on this device has started to sync. Billing stopped writing to it. Reload Billing to see which one and how to stop it.";

function messageOf(error: unknown): string {
  return error instanceof Error
    ? error.message
    : "Something went wrong with the private workspace.";
}

/**
 * The signed-in contributor's private workspace for the organization drive
 * `driveId`. Drafts never go to `driveId`; they live on this device as loose
 * documents in no drive (ADR 0021), or in a personal Switchboard drive the
 * contributor deliberately connected.
 */
export function usePrivateWorkspace({
  address,
  driveId,
}: {
  address: string;
  driveId: string;
}): PrivateWorkspace {
  const user = useUser();
  const reactorReady = useReactorClient() !== undefined;
  // Subscribe to sync availability so effects re-run when Connect boots or swaps
  // its reactor module; `connect-port` reads client and sync atomically at call time.
  const sync = useSync();
  const port = useMemo(() => createConnectStoragePort(), []);
  const [revision, refresh] = useReducer((n: number) => n + 1, 0);
  const userAddress = user?.address;
  const userChainId = user?.chainId;
  const identityKey = `${address}|${userAddress ?? ""}|${userChainId ?? ""}|${driveId}`;
  const sessionOwner = useMemo(() => ({ identityKey }), [identityKey]);
  const latestIdentity = useRef(identityKey);
  useLayoutEffect(() => {
    latestIdentity.current = identityKey;
  }, [identityKey]);

  // Revoke this session's published draft access immediately on sign-out
  // unmount or account change without touching a newer mount's publication (M6).
  useLayoutEffect(() => {
    const owner = sessionOwner;
    return () => {
      revokeDraftIndex(owner);
    };
  }, [sessionOwner]);

  // One registry per app drive: it refuses that drive as an index target.
  const registry = useMemo(
    () =>
      createIndexRegistry({
        port,
        anchors: browserDeviceAnchors(),
        organizationDriveId: driveId,
        lock: browserLock(),
      }),
    [port, driveId],
  );

  const [loaded, setLoaded] = useState<{
    key: string;
    view: PrivateWorkspaceView;
  } | null>(null);

  useEffect(() => {
    if (!reactorReady) return;
    let cancelled = false;
    const renownUser =
      userAddress && userChainId !== undefined
        ? { address: userAddress, chainId: userChainId }
        : undefined;
    void loadPrivateWorkspace({
      shellAddress: address,
      user: renownUser,
      organizationDriveId: driveId,
      registry,
      port,
      legacy: browserLegacyStorage(),
    })
      .catch((error: unknown): PrivateWorkspaceView => ({
        kind: "refused",
        reason: messageOf(error),
        account: null,
        recovery: "none",
      }))
      .then((view) => {
        if (!cancelled) setLoaded({ key: identityKey, view });
      });
    return () => {
      cancelled = true;
    };
  }, [
    address,
    driveId,
    userAddress,
    userChainId,
    identityKey,
    reactorReady,
    sync,
    port,
    registry,
    revision,
  ]);

  // Derived during render: a view loaded for another identity is never shown.
  const view = loaded?.key === identityKey ? loaded.view : null;

  // This account's device file store (ADR 0020): one IndexedDB database per
  // account, opened on first use; null without browser storage.
  const viewAccount = view?.kind === "ready" ? view.account : null;
  const deviceFileBackend = useMemo(
    () => (viewAccount === null ? null : indexedDbFileBackend(viewAccount)),
    [viewAccount],
  );
  const deviceFiles = useMemo(
    () =>
      deviceFileBackend
        ? createDeviceAttachmentService(deviceFileBackend)
        : null,
    [deviceFileBackend],
  );

  // The documents and drives whose changes reload the space.
  const scope = useRef<PrivateScope>(NO_SCOPE);
  useEffect(() => {
    scope.current =
      view?.kind === "ready"
        ? {
            documentIds: new Set([
              ...view.drafts.map((draft) => draft.document.header.id),
              ...view.indexDocumentIds,
              ...view.profileDocumentIds,
            ]),
            driveIds: new Set(view.privateDriveIds),
          }
        : view?.kind === "refused" && view.recovery === "connect"
          ? { ...NO_SCOPE, reopenOnUnlink: true }
          : NO_SCOPE;
  }, [view]);

  // Refresh, once per burst, when a private draft or this device's index
  // changes in the local reactor (edits, sync arrivals) or is added to a
  // drive (ADR 0021); other documents, such as the organization's
  // submissions, do not reload the space.
  useEffect(() => {
    if (!reactorReady) return;
    const local = resolveLocalReactor();
    if (local.kind === "unavailable") return;
    const later = debounce(refresh, REFRESH_DEBOUNCE_MS);
    const stops = [
      INVOICE_DOCUMENT_TYPE,
      PRIVATE_INDEX_DOCUMENT_TYPE,
      PROFILE_DOCUMENT_TYPE,
    ].map((type) =>
      local.client.read.subscribe({ type }, (event) => {
        if (concernsPrivateSpace(event, scope.current)) later.call();
      }),
    );
    return () => {
      later.cancel();
      for (const stop of stops) stop();
    };
  }, [reactorReady, sync]);

  useLayoutEffect(() => {
    if (view === null) {
      publishDraftIndex(null, sessionOwner);
    } else if (view.kind === "refused") {
      publishDraftIndex({ kind: "closed", reason: view.reason }, sessionOwner);
    } else {
      publishDraftIndex(
        {
          kind: "open",
          drafts: new Map(
            view.drafts.map((draft): [string, DraftEntry] => [
              draft.document.header.id,
              { location: draft.location, driveId: draft.driveId },
            ]),
          ),
          // Read right before each write of an open draft: ownership, live sync
          // remotes and authoritative parent checks as they are then.
          writeProblem: (id, entry) =>
            draftWriteProblem({
              ...entry,
              port,
              documentId: id,
              what: "This draft",
              record: view.record,
              organizationDriveId: driveId,
              remotes: port.listRemotes(),
              known: registry.organizationHosts(),
              verifyOwnership: () =>
                registry.isOwnedDocument(view.account, id, "draft"),
            }),
          onWriteStopped: refresh,
          // The history of an open draft, from the on-device reactor only.
          readOperations: (id, scope) => port.readInvoiceOperations(id, scope),
          // Files stay where the draft is: this browser, or the personal
          // Switchboard named explicitly (never Connect's first backend).
          attachmentsFor: (entry, checkWrite, signal) => {
            if (entry.location === "device") {
              return deviceFiles
                ? withWriteCheck(deviceFiles, checkWrite, { signal })
                : null;
            }
            const personal = view.record.personal;
            if (personal?.driveId !== entry.driveId) return null;
            return createPersonalAttachmentService({
              origin: personal.origin,
              getToken: ambientRenownTokenProvider,
              checkWrite,
              signal,
            });
          },
        },
        sessionOwner,
      );
    }
  }, [view, driveId, port, registry, deviceFiles, sessionOwner]);

  // Close the space, and any open draft, as soon as a private drive starts
  // syncing somewhere it must not; while a sync only Connect can remove keeps
  // it closed, reload once the remotes change. Adding or removing a remote
  // makes no document event. The documented signal is each document's sync
  // status: a new remote queues the drive's documents in its outbox and each
  // reports a status (reactor `SyncManager.add` → `activateRemote` → outbox
  // backfill → `onSyncStatusChange`), and a removed remote reports its
  // documents again (`untrackRemote`). The interval covers a status that
  // arrives before the remote list does (Connect's worker mode).
  useEffect(() => {
    if (view === null) return;
    if (view.kind === "refused" && view.recovery !== "connect") return;
    const local = resolveLocalReactor();
    if (local.kind === "unavailable") return;
    const remotesAtLoad = remotesKey(port.listRemotes());
    // Loose private documents are in no sync collection (ADR 0021): one that
    // reports a sync status has started to sync, so the space closes.
    const loose = new Set(view.kind === "ready" ? view.looseDocumentIds : []);
    let done = false;
    const check = (documentId?: string) => {
      if (done) return;
      if (view.kind === "ready" && documentId && loose.has(documentId)) {
        done = true;
        publishDraftIndex(
          {
            kind: "closed",
            reason: LOOSE_DOCUMENT_SYNCING_REASON,
          },
          sessionOwner,
        );
        refresh();
        return;
      }
      const remotes = port.listRemotes();
      if (view.kind === "refused") {
        if (remotesKey(remotes) === remotesAtLoad) return;
        done = true;
        refresh();
        return;
      }
      const problem = privateSpaceProblem({
        view,
        organizationDriveId: driveId,
        remotes,
        known: registry.organizationHosts(),
      });
      if (problem === null) return;
      done = true;
      publishDraftIndex({ kind: "closed", reason: problem }, sessionOwner);
      refresh();
    };
    const unsubscribe = local.sync.onSyncStatusChange((documentId) =>
      check(documentId),
    );
    const timer = setInterval(check, SYNC_CHECK_INTERVAL_MS);
    check();
    return () => {
      done = true;
      unsubscribe();
      clearInterval(timer);
    };
  }, [view, driveId, port, registry, sync, sessionOwner]);

  const create = useCallback(
    async (options?: CreatePrivateDraftOptions) => {
      if (!view) throw new Error("Your private workspace is still loading.");
      if (view.kind === "refused") throw new Error(view.reason);
      if (latestIdentity.current !== identityKey) {
        throw new Error("The signed-in account changed. Try again.");
      }
      const id = await view.create(options);
      refresh();
      return id;
    },
    [view, identityKey],
  );

  const recordSubmission = useCallback(
    async (link: DraftSubmissionLink) => {
      if (view?.kind !== "ready") {
        throw new Error("Your private workspace is not open.");
      }
      if (latestIdentity.current !== identityKey) {
        throw new Error("The signed-in account changed. Try again.");
      }
      if (
        !view.drafts.some(
          (candidate) => candidate.document.header.id === link.draftId,
        )
      ) {
        throw new Error("That draft is not in your private workspace.");
      }
      await registry.recordSubmissions(view.account, [
        { ...link, organizationDriveId: driveId },
      ]);
      refresh();
    },
    [view, identityKey, registry, driveId],
  );

  const deleteDraft = useCallback(
    async (draftId: string) => {
      if (view?.kind !== "ready") {
        throw new Error("Your private workspace is not open.");
      }
      if (latestIdentity.current !== identityKey) {
        throw new Error("The signed-in account changed. Try again.");
      }
      if (!view.drafts.some((draft) => draft.document.header.id === draftId)) {
        throw new Error(DRAFT_NOT_IN_SPACE_REASON);
      }
      try {
        await deletePrivateDraft({
          account: view.account,
          registry,
          port,
          organizationDriveId: driveId,
          draftId,
          deviceFiles: deviceFileBackend,
        });
      } finally {
        // Reload either way: a step that ran is shown as it is now.
        refresh();
      }
    },
    [view, identityKey, registry, port, driveId, deviceFileBackend],
  );

  const model = useSettingsModel({
    view,
    address,
    organizationDriveId: driveId,
    identityKey,
    latestIdentity,
    port,
    registry,
    refresh,
  });

  return useMemo(() => {
    const ready = view?.kind === "ready" ? view : null;
    const locations: Record<string, DraftLocation> = {};
    for (const draft of ready?.drafts ?? [])
      locations[draft.document.header.id] = draft.location;
    const links: ReadonlyMap<string, DraftSubmissionLink> = ready
      ? new Map(
          ready.links.map(({ organizationDriveId: _drive, ...link }) => [
            link.draftId,
            link,
          ]),
        )
      : NO_LINKS;
    return {
      drafts: ready ? ready.drafts.map((draft) => draft.document) : [],
      locations,
      loading: view === null,
      error: view?.kind === "refused" ? view.reason : null,
      create,
      async editDraft(id, actions) {
        const draft = ready?.drafts.find((d) => d.document.header.id === id);
        const access = draftAccessOf(id);
        if (!draft || access.kind !== "open")
          throw new Error("Draft unavailable");
        if (latestIdentity.current !== identityKey)
          throw new Error("Account changed");
        await new Promise<void>((resolve, reject) => {
          const dispatch = guardDraftDispatch<Action>(() => {
            void port
              .executeInvoice(id, actions, draft.driveId)
              .then(resolve, reject);
          }, access.checkWrite);
          dispatch(actions, (errors) => reject(errors[0]));
        });
        refresh();
      },
      sourceLabel: ready ? destinationLabel(ready) : LOADING_LABEL,
      personalDriveId: ready?.record.personal?.driveId ?? null,
      profile: ready?.profile?.state ?? null,
      saveProfile: model.saveProfile,
      settings: <PrivateWorkspaceSettings model={model} />,
      links,
      recordSubmission,
      deleteDraft,
    };
  }, [
    view,
    create,
    model,
    recordSubmission,
    deleteDraft,
    port,
    refresh,
    identityKey,
  ]);
}

/** The sync remotes as one comparable string. */
function remotesKey(remotes: readonly RemoteRegistration[] | null): string {
  if (remotes === null) return "none";
  return JSON.stringify(
    remotes
      .map((remote) => `${remote.driveId} ${remote.url ?? ""}`)
      .sort((a, b) => a.localeCompare(b)),
  );
}

function destinationLabel(
  view: Extract<PrivateWorkspaceView, { kind: "ready" }>,
): string {
  const { record } = view;
  if (record.destination === "personal") {
    return `Personal Switchboard · ${new URL(record.personal.origin).host}`;
  }
  return "This device";
}

function useSettingsModel({
  view,
  address,
  organizationDriveId,
  identityKey,
  latestIdentity,
  port,
  registry,
  refresh,
}: {
  view: PrivateWorkspaceView | null;
  address: string;
  organizationDriveId: string;
  identityKey: string;
  latestIdentity: { readonly current: string };
  port: PrivateStoragePort;
  registry: WorkspaceRegistry;
  refresh: () => void;
}): SettingsModel {
  return useMemo((): SettingsModel => {
    const account =
      view?.kind === "ready" ? view.account : (view?.account ?? null);
    const assertCurrent = ({ needsOpen }: { needsOpen: boolean }) => {
      if (latestIdentity.current !== identityKey) {
        throw new Error("The signed-in account changed. Reopen Settings.");
      }
      if (!account || (needsOpen && view?.kind !== "ready")) {
        throw new Error("Your private workspace is not open.");
      }
      return { account, registry };
    };
    return {
      view,
      connect: async ({ drive, trustedOrigin, expectedDriveId }) => {
        const { account: key, registry: reg } = assertCurrent({
          needsOpen: true,
        });
        // Hosts that serve the organisation drive are never a private
        // destination. Without the sync list we cannot tell, so stop here
        // rather than send a token anywhere.
        const remotes = port.listRemotes();
        if (remotes === null) {
          throw new Error(
            "This device cannot list its sync channels, so a personal drive cannot be checked safely.",
          );
        }
        const verified = await discoverPersonalDrive({
          drive,
          trustedOrigin,
          expectedDriveId: expectedDriveId || undefined,
          organizationDriveId,
          organizationOrigins: organizationOriginsOf({
            remotes,
            organizationDriveId,
            known: registry.organizationHosts(),
          }),
          fetchFn: window.fetch.bind(window),
          tokenProvider: ambientRenownTokenProvider,
        });
        if (!verified.ok) throw new Error(verified.error);
        assertCurrent({ needsOpen: true });
        await connectPersonalDrive({
          account: key,
          registry: reg,
          port,
          organizationDriveId,
          verified: verified.value,
          now: new Date(),
        });
        refresh();
        const local = resolveLocalReactor();
        if (local.kind === "local") {
          try {
            await waitForDocumentReady(
              local.client.read,
              verified.value.driveId,
              {
                timeoutMs: INITIAL_SYNC_TIMEOUT_MS,
              },
            );
          } catch {
            refresh();
            return { kind: "pending" as const };
          }
        }
        refresh();
        return { kind: "synced" as const };
      },
      disconnect: async () => {
        const current = assertCurrent({ needsOpen: false });
        await disconnectPersonalDrive({
          account: current.account,
          registry: current.registry,
          port,
          organizationDriveId,
        });
        refresh();
      },
      choose: async (destination) => {
        const current = assertCurrent({ needsOpen: true });
        await setDraftDestination({
          account: current.account,
          registry: current.registry,
          destination,
        });
        refresh();
      },
      reset: async () => {
        // Forgets this device's personal-drive choice, or, when the refusal
        // allows it, retires its index; sync remotes and drafts stay.
        const current = assertCurrent({ needsOpen: false });
        const storage = browserLegacyStorage();
        await resetPrivateSpace({
          ...current,
          refusal: view?.kind === "refused" ? view : null,
          legacy: storage
            ? {
                storage,
                organizationDriveId,
                address: address.trim().toLowerCase(),
              }
            : null,
        });
        refresh();
      },
      saveProfile: async (values: ContributorProfileValues) => {
        const { account: key, registry: reg } = assertCurrent({
          needsOpen: true,
        });
        await savePrivateProfile({
          account: key,
          registry: reg,
          port,
          organizationDriveId,
          values,
        });
        refresh();
      },
    };
  }, [
    view,
    address,
    organizationDriveId,
    identityKey,
    latestIdentity,
    port,
    registry,
    refresh,
  ]);
}

export type { ParsedDriveUrl };
