import type {
  IProcessorHostModule,
  ProcessorFactoryBuilder,
  ProcessorFilter,
} from "@powerhousedao/reactor-browser";
import type { IRelationalDb } from "@powerhousedao/shared/processors";
import type { PHDocumentHeader } from "document-model";
import { shareRepairDispatch } from "./dispatch.js";
import { BillingIndex, type KeyRotation } from "./processor.js";
import type { DB } from "./schema.js";

/** The dids the index trusts, given the host key's did. Throws without K. */
export type LoadTrustedDids = (
  hostDid: string | undefined,
) => Promise<string[]>;

// Loaded lazily so that nothing outside Switchboard pulls the key loader in.
const loadTrustedFromProcess: LoadTrustedDids = async (hostDid) => {
  const { trustedBillingDids } = await import("./signer.js");
  return trustedBillingDids({ hostDid });
};

/** The operator's key rotation record (ADR 0019). */
export type LoadKeyRotation = () => Promise<KeyRotation>;

const loadRotationFromProcess: LoadKeyRotation = async () => {
  const { billingKeyRotation } = await import("./signer.js");
  return billingKeyRotation();
};

/** The factory builder over the key loaders (tests pass their own). */
export function createBillingIndexFactoryBuilder(
  loadTrustedDids: LoadTrustedDids,
  loadKeyRotation: LoadKeyRotation = loadRotationFromProcess,
): ProcessorFactoryBuilder {
  return (module: IProcessorHostModule) => {
    // ADR 0018: billing-api's background repair writes through this.
    shareRepairDispatch(module);
    // Once per host: K must differ from the host key (design 07 A12).
    const hostDid = module.host?.key;
    // Without the host key's did the index cannot tell K from a copy of the
    // host key, which signs every generic write: trust nothing, as without
    // K, and say why (final review 14 L5). billing-api refuses to sign then.
    const trusted: Promise<string[]> =
      hostDid === undefined
        ? Promise.resolve().then(() => {
            console.warn(
              "[billing-index] SIGNER_MISSING (HOST_KEY_UNKNOWN): the host reports no key, so no billing key is trusted; signed operations are recorded but none counts until the host reports its key.",
            );
            return [];
          })
        : loadTrustedDids(hostDid).catch((error: unknown) => {
            // Never log the error itself: a parser message can echo the key.
            const code = (error as { code?: unknown } | null)?.code;
            console.warn(
              `[billing-index] SIGNER_MISSING (${typeof code === "string" ? code : "SIGNER_INVALID"}): no billing signing key; signed operations are recorded but none counts until one is set.`,
            );
            return [] as string[];
          });

    // Without it no earlier key anchors anything (fails closed).
    const rotation: Promise<KeyRotation> = loadKeyRotation().catch(() => {
      console.warn(
        "[billing-index] SIGNER_CUTOFF_MISSING: the key rotation configuration could not be read, so no earlier billing key anchors anything.",
      );
      return {};
    });

    // Every drive's processor writes the same tables, so they are set up once
    // for all, not once for each.
    let opened: Promise<IRelationalDb<DB>> | undefined;
    /** The drive whose processor replays the history. */
    let replayedBy: string | undefined;

    return async (driveHeader: PHDocumentHeader) => {
      // One namespace shared by every drive (see BillingIndex.getNamespace).
      const namespace = BillingIndex.getNamespace(driveHeader.id);
      // An omitted field matches every value. Only `documentId` honours "*".
      // Scope "document" carries DELETE_DOCUMENT and PURGE_DOCUMENT.
      const filter: ProcessorFilter = {
        branch: ["main"],
        documentId: ["*"],
        documentType: ["billing/workspace"],
        scope: ["global", "document"],
      };
      const create = (
        store: IRelationalDb<DB>,
        trustedDids: string[],
        keyRotation: KeyRotation,
      ) =>
        // Only operations signed by a trusted billing key count. Without K
        // the processor still records signed operations (07c SL5) and the
        // query answers SIGNER_MISSING.
        new BillingIndex(
          namespace,
          filter,
          store,
          driveHeader.id,
          trustedDids,
          hostDid,
          keyRotation,
          replayedBy === driveHeader.id ? undefined : replayedBy,
        );
      const trustedDids = await trusted;
      const keyRotation = await rotation;
      opened ??= module.relationalDb
        .createNamespace<DB>(namespace)
        .then(async (store) => {
          // Runs the migration and records the trusted dids and the host did.
          // Nothing in the runtime calls this, so without it the first write
          // hits no tables.
          await create(store, trustedDids, keyRotation).initAndUpgrade();
          return store;
        });
      const opening = opened;
      let store: IRelationalDb<DB>;
      try {
        store = await opening;
      } catch (error) {
        // The next drive tries again.
        if (opened === opening) opened = undefined;
        throw error;
      }

      // Every version of the package is a new processor to the host, one for
      // each drive, and from the beginning each reads the whole log of the
      // Switchboard. One is enough for the shared tables. It can't be none:
      // an ordinal, on which trust rests (ADR 0019), is told only by a
      // delivery, never by a read of the document.
      replayedBy ??= driveHeader.id;
      return [
        {
          processor: create(store, trustedDids, keyRotation),
          filter,
          startFrom:
            replayedBy === driveHeader.id
              ? ("beginning" as const)
              : ("current" as const),
          // "exact" would carry the whole workspace state with every
          // operation (design 07 A12).
          replayState: "operations" as const,
        },
      ];
    };
  };
}

export const billingIndexFactoryBuilder: ProcessorFactoryBuilder =
  createBillingIndexFactoryBuilder(
    loadTrustedFromProcess,
    loadRotationFromProcess,
  );
