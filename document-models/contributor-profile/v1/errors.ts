/**
 * The errors the Contributor Profile reducers throw.
 *
 * The reactor stores only an operation's `error` message, not its
 * `errorCode`, so every message starts with its code (and the invalid field,
 * when there is one): `CODE: text` or `CODE [field]: text`.
 */
import { ph } from "document-model";
export const InvalidInput = ph.error("InvalidInput", {
  description: "The profile input breaks a rule; the message names the field.",
});
