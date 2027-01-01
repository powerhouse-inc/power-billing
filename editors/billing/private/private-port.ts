/**
 * Everything the private workspace reads and writes: the device-only
 * documents in this browser's own storage (`kept-documents.ts`, ADR 0029) and
 * the personal drive in Connect (`connect-port.ts`).
 *
 * Older versions of Billing kept the device-only documents in Connect too.
 * One that is missing here is taken over from there with its history the first
 * time it is read, and Connect's copy stays as it was. While an older version
 * is still open in another tab, what it changes there is added here.
 *
 * No drive can hold, and nothing can sync, a document that is only here. So
 * the questions about parents and sync go to Connect only for the others: the
 * personal drive's, and an old copy that was linked to a drive before it was
 * taken over, which stays where it is and closes the private space as before.
 */
import { utils as invoiceUtils } from "@powerhousedao/invoice/document-models/invoice";
import type { InvoiceDocument } from "@powerhousedao/invoice/document-models/invoice";
import type { Action, PHDocument } from "document-model";
import { INVOICE_DOCUMENT_TYPE } from "./invoice-document-type.js";
import type { ConnectPort } from "./connect-port.js";
import {
  ContributorProfile,
  ContributorProfileRefusedError,
  PROFILE_DOCUMENT_TYPE,
} from "./contributor-profile-model.js";
import { attachmentHashesIn } from "./draft-files.js";
import { isolationProblem } from "./isolation.js";
import { NOT_ON_DEVICE } from "./kept-documents.js";
import type { KeptDocuments, TakenOver } from "./kept-documents.js";
import {
  BillingPrivateIndex,
  PRIVATE_INDEX_DOCUMENT_TYPE,
  PrivateIndexRefusedError,
} from "./private-index-model.js";
import type { PrivateStoragePort } from "./workspace.js";

function takenOverAt(document: PHDocument): TakenOver {
  const changes = document.operations.global ?? [];
  return {
    revision: changes.length,
    lastActionId: changes.at(-1)?.action.id ?? null,
  };
}

function named<T extends PHDocument>(document: T, name: string): T {
  return { ...document, header: { ...document.header, name } };
}

export function createPrivatePort(
  connect: ConnectPort,
  kept: KeptDocuments,
): PrivateStoragePort {
  /** The documents this page knows to be kept here: no drive can hold them. */
  const here = new Set<string>();

  async function takeOver(document: PHDocument): Promise<boolean> {
    const problem = await isolationProblem(connect, {
      documentId: document.header.id,
      what: "An older copy of a private document",
    });
    if (problem) return false;
    const whole = await connect.withHistory(document);
    await kept.add(whole, takenOverAt(whole));
    return true;
  }

  /** What an older version, still open in another tab, changed in Connect since. */
  async function catchUp(document: PHDocument, from: TakenOver): Promise<void> {
    if ((document.header.revision.global ?? 0) <= from.revision) return;
    const whole = await connect.withHistory(document);
    const changes = whole.operations.global ?? [];
    const last = changes[from.revision - 1]?.action.id ?? null;
    if (last !== from.lastActionId) return;
    await kept.follow(
      document.header.id,
      from,
      changes.slice(from.revision),
      takenOverAt(whole),
    );
  }

  /** The documents of `type` among `ids`: kept here, or still in Connect. */
  async function bring(
    type: string,
    ids: readonly string[],
  ): Promise<PHDocument[]> {
    if (ids.length === 0) return [];
    const rows = await kept.rows(ids);
    const missing = ids.filter((_id, i) => rows[i] === undefined);
    const taken = new Map<string, TakenOver>();
    for (const [i, row] of rows.entries()) {
      if (row && "document" in row && row.takenOver) {
        taken.set(ids[i]!, row.takenOver);
      }
    }
    const elsewhere: PHDocument[] = [];
    for (const document of await connect.find(type, missing)) {
      if (!(await takeOver(document))) elsewhere.push(document);
    }
    try {
      for (const document of await connect.find(type, [...taken.keys()])) {
        const from = taken.get(document.header.id);
        if (from) await catchUp(document, from);
      }
    } catch (error) {
      // What is kept here counts; a later visit tries again.
      console.error("Couldn't look at the old copies of the drafts:", error);
    }
    const documents = await kept.read(ids);
    for (const { header } of documents) here.add(header.id);
    return [...documents, ...elsewhere].filter(
      ({ header }) => header.documentType === type,
    );
  }

  async function keep(
    document: PHDocument,
    beforeStore?: (id: string) => Promise<void>,
  ): Promise<string> {
    const { id } = document.header;
    await beforeStore?.(id);
    if (!(await kept.add(document))) {
      throw new Error("This draft or profile is already on this device.");
    }
    here.add(id);
    return id;
  }

  async function change(
    documentId: string,
    actions: readonly Action[],
    Refused: new (message: string) => Error,
  ): Promise<void> {
    const { refused } = await kept.apply(documentId, actions);
    if (refused[0]) throw new Refused(refused[0].why);
  }

  async function keptDocument(documentId: string): Promise<PHDocument | null> {
    return (await kept.read([documentId])).at(0) ?? null;
  }

  return {
    listRemotes: connect.listRemotes,
    driveExists: connect.driveExists,
    driveArrives: connect.driveArrives,
    addRemote: connect.addRemote,
    removeRemote: connect.removeRemote,
    isRemoteDown: connect.isRemoteDown,
    restartRemote: connect.restartRemote,
    listInvoices: connect.listInvoices,
    listProfiles: connect.listProfiles,

    listParents: async (documentId) =>
      here.has(documentId) ? [] : connect.listParents(documentId),
    hasUnexpectedParent: async (documentId, allowedParent) =>
      !here.has(documentId) &&
      connect.hasUnexpectedParent(documentId, allowedParent),
    hasSyncStatus: (documentId) =>
      !here.has(documentId) && connect.hasSyncStatus(documentId),

    readInvoices: async (ids) =>
      (await bring(INVOICE_DOCUMENT_TYPE, ids)) as InvoiceDocument[],

    async readPrivateIndex(documentId) {
      const document = (
        await bring(PRIVATE_INDEX_DOCUMENT_TYPE, [documentId])
      ).at(0);
      return document && BillingPrivateIndex.utils.isDocumentOfType(document)
        ? { documentId, state: document.state.global }
        : null;
    },

    readProfiles: async (ids) =>
      (await bring(PROFILE_DOCUMENT_TYPE, ids)).flatMap((document) =>
        ContributorProfile.utils.isDocumentOfType(document)
          ? [
              {
                driveId: null,
                documentId: document.header.id,
                state: document.state.global,
              },
            ]
          : [],
      ),

    createPrivateIndex: () =>
      keep(
        named(
          BillingPrivateIndex.utils.createDocument(),
          "Billing private index",
        ),
      ),

    executePrivateIndex: (documentId, actions) =>
      change(documentId, actions, PrivateIndexRefusedError),

    createProfile: ({ driveId, beforeStore }) =>
      driveId === null
        ? keep(
            named(ContributorProfile.utils.createDocument(), "My profile"),
            beforeStore,
          )
        : connect.createProfile({ driveId }),

    executeProfile: (documentId, actions, allowedParent = null) =>
      allowedParent === null
        ? change(documentId, actions, ContributorProfileRefusedError)
        : connect.executeProfile(documentId, actions, allowedParent),

    createInvoice: ({ driveId, name, beforeStore }) =>
      driveId === null
        ? keep(named(invoiceUtils.createDocument(), name), beforeStore)
        : connect.createInvoice({ driveId, name }),

    executeInvoice: (documentId, actions, allowedParent = null) =>
      allowedParent === null
        ? change(documentId, actions, Error)
        : connect.executeInvoice(documentId, actions, allowedParent),

    async readInvoiceFileHashes(documentId) {
      const document = await keptDocument(documentId);
      return document
        ? attachmentHashesIn([document.state, document.operations])
        : connect.readInvoiceFileHashes(documentId);
    },

    async readInvoiceOperations(documentId, scope) {
      const document = await keptDocument(documentId);
      if (document) return [...(document.operations[scope] ?? [])];
      if (here.has(documentId)) throw new Error(NOT_ON_DEVICE);
      return connect.readInvoiceOperations(documentId, scope);
    },

    async deleteInvoice(documentId, driveId) {
      // An old copy in Connect goes first: if that fails, the draft is still
      // listed, and deleting it again finishes.
      await connect.deleteInvoice(documentId, driveId);
      if (driveId === null) await kept.remove(documentId);
    },
  };
}
