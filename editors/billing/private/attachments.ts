/**
 * Attachments while a private draft or a published snapshot is open.
 *
 * The invoice editor uploads files to whatever attachment service Connect
 * holds, and installs one pointing at the organization's Switchboard when
 * Connect has none. For a private draft that would send receipts and invoice
 * PDFs to the organization before the contributor chose to publish them.
 *
 * While held, Billing installs a service that refuses every upload and read.
 * The editor only installs its own when none exists, so it keeps this one.
 * A private attachment store (device or personal Switchboard) is a follow-up:
 * see the ticket's limitations.
 */
import {
  getPHStore,
  setAttachmentService,
} from "@powerhousedao/reactor-browser";

type AttachmentService = NonNullable<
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
  "Files are not attached to private drafts yet, so nothing is uploaded to the organization. Add evidence when you submit for payment.";

function refuse(): Promise<never> {
  return Promise.reject(new Error(PRIVATE_ATTACHMENTS_MESSAGE));
}

const refusingService: AttachmentService = {
  reserve: refuse,
  stat: refuse,
  get: refuse,
  getDownloadTarget: refuse,
};

const holds = new WeakMap<
  AttachmentServiceSlot,
  { count: number; previous: AttachmentService | undefined }
>();

/** Installs the refusing service until every holder releases. */
export function holdPrivateAttachmentService(
  slot: AttachmentServiceSlot = connectAttachmentSlot,
): () => void {
  let hold = holds.get(slot);
  if (!hold) {
    hold = { count: 0, previous: slot.get() };
    holds.set(slot, hold);
    slot.set(refusingService);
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
    if (slot.get() === refusingService) slot.set(current.previous);
  };
}
