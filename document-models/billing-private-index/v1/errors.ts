/**
 * The errors the Billing Private Index reducers throw.
 *
 * The reactor stores only an operation's `error` message, not its
 * `errorCode`, so every message starts with its code (and the invalid field,
 * when there is one): `CODE: text` or `CODE [field]: text`.
 */
import { ph } from "document-model";

export const AlreadyInitialized = ph.error("AlreadyInitialized", {
  description: "The index already belongs to an account.",
});

export const NotInitialized = ph.error("NotInitialized", {
  description: "The index has no account yet.",
});

export const InvalidInput = ph.error("InvalidInput", {
  description: "The input breaks a rule; the message names the field.",
});

export const OlderRevision = ph.error("OlderRevision", {
  description: "A later revision of the draft is already linked.",
});

export const NoPersonalDrive = ph.error("NoPersonalDrive", {
  description: "No personal Switchboard drive is connected.",
});
