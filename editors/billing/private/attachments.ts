/**
 * Attachments while a private draft or a published snapshot is open (ADR 0020).
 *
 * The invoice editor uploads files to whatever attachment service Connect
 * holds, and installs one pointing at the organization's Switchboard when
 * Connect has none. For a private draft that would send receipts and invoice
 * PDFs to the organization before the contributor chose to publish them.
 *
 * While held, Billing installs a guard service instead. The editor only
 * installs its own when none exists, so it keeps this one. The guard hands
 * each call to the private store of the draft open in Billing
 * (`openDraftAttachments`): this browser for a device-only draft, the
 * personal Switchboard for a synced one. Uploads go only to that draft, and a
 * read must name it. Everything else, such as Connect's own editor or the
 * published snapshot, is refused.
 */
import {
  getPHStore,
  setAttachmentService,
} from "@powerhousedao/reactor-browser";
import { readDraftFile } from "./draft-files.js";
import type { DraftFileRead } from "./draft-files.js";
import type { DraftLocation } from "./workspace.js";

export type AttachmentService = NonNullable<
  Parameters<typeof setAttachmentService>[0]
>;

export interface AttachmentServiceSlot {
  get(): AttachmentService | undefined;
  set(service: AttachmentService | undefined): void;
}

export const connectAttachmentSlot: AttachmentServiceSlot = {
  get: () => getPHStore()?.attachmentService,
  set: (service) => setAttachmentService(service),
};

export const PRIVATE_ATTACHMENTS_MESSAGE =
  "Open the draft in Billing to attach or view its files. Files in private drafts never upload to the organization before you submit.";

export const DRAFT_NOT_OPEN_MESSAGE =
  "Open the draft in Billing to use its files.";

function refuse(): Promise<never> {
  return Promise.reject(new Error(PRIVATE_ATTACHMENTS_MESSAGE));
}

/** The private store of a draft open in Billing. */
export interface OpenDraftFiles {
  draftId: string;
  location: DraftLocation;
  service: AttachmentService;
}

/** Drafts open in Billing, most recent last; the last one gets the calls. */
const openDrafts: OpenDraftFiles[] = [];

function draftFor(documentId: string | undefined): OpenDraftFiles | null {
  const top = openDrafts.at(-1);
  if (!top || documentId !== top.draftId) return null;
  return top;
}

function documentIdOf(options: unknown): string | undefined {
  if (typeof options !== "object" || options === null) return undefined;
  const id = (options as { documentId?: unknown }).documentId;
  return typeof id === "string" ? id : undefined;
}

/**
 * Lets the guard use `files` for the draft until the returned release runs.
 * Only `DraftEditor` calls it, for a draft the private space listed.
 */
export function openDraftAttachments(files: OpenDraftFiles): () => void {
  const entry = { ...files };
  openDrafts.push(entry);
  return () => {
    const index = openDrafts.indexOf(entry);
    if (index >= 0) openDrafts.splice(index, 1);
  };
}

/**
 * Reads a file of the draft open in Billing from its private store, for the
 * submit dialog. Missing when the draft is not open here.
 */
export function readOpenDraftFile(
  draftId: string,
  ref: string,
): Promise<DraftFileRead> {
  const open = draftFor(draftId);
  if (!open) {
    return Promise.resolve({ kind: "missing", reason: DRAFT_NOT_OPEN_MESSAGE });
  }
  return readDraftFile(open.service, ref, draftId, open.location);
}

const guardService: AttachmentService = {
  reserve: (options) => {
    // The invoice editor reserves without naming its document; the upload
    // goes to the draft open in Billing, never anywhere else.
    const top = openDrafts.at(-1);
    if (!top) return refuse();
    if (options.documentId !== undefined && options.documentId !== top.draftId)
      return refuse();
    return top.service.reserve(options);
  },
  stat: (ref, options) => {
    const open = draftFor(options?.documentId);
    return open ? open.service.stat(ref, options) : refuse();
  },
  get: (ref, options) => {
    const open = draftFor(documentIdOf(options));
    return open ? open.service.get(ref, options) : refuse();
  },
  getDownloadTarget: (ref, options) => {
    const open = draftFor(options.documentId);
    return open ? open.service.getDownloadTarget(ref, options) : refuse();
  },
};

const holds = new WeakMap<
  AttachmentServiceSlot,
  { count: number; previous: AttachmentService | undefined }
>();

/** Installs the guard service until every holder releases. */
export function holdPrivateAttachmentService(
  slot: AttachmentServiceSlot = connectAttachmentSlot,
): () => void {
  let hold = holds.get(slot);
  if (!hold) {
    hold = { count: 0, previous: slot.get() };
    holds.set(slot, hold);
    slot.set(guardService);
  }
  hold.count += 1;
  const current = hold;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    current.count -= 1;
    if (current.count > 0) return;
    holds.delete(slot);
    if (slot.get() === guardService) slot.set(current.previous);
  };
}
