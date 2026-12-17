/**
 * The errors the Contributor Profile reducers throw.
 *
 * The reactor stores only an operation's `error` message, not its
 * `errorCode`, so every message starts with its code (and the invalid field,
 * when there is one): `CODE: text` or `CODE [field]: text`.
 */
import { ph } from "document-model";
export const PROFILE_ERRORS = {
  InvalidInput: {
    code: "INVALID_INPUT",
    description:
      "The profile input breaks a rule; the message names the field.",
  },
} as const;

/**
 * One `ph.error` class per declared error, under its key, with the code and
 * description above. An operation lists the ones it throws with `errorsOf`.
 */
export const PROFILE_ERROR_CLASSES = {
  InvalidInput: ph.error("InvalidInput", PROFILE_ERRORS.InvalidInput),
} as const;

type ErrorKey = keyof typeof PROFILE_ERRORS;

/** The classes of the named errors, for an operation's `errors`. */
export function errorsOf<const K extends readonly ErrorKey[]>(
  ...keys: K
): { [I in keyof K]: (typeof PROFILE_ERROR_CLASSES)[K[I]] } {
  // A mapped array is typed by its union; the keys' order is the tuple's.
  return keys.map((key) => PROFILE_ERROR_CLASSES[key]) as unknown as {
    [I in keyof K]: (typeof PROFILE_ERROR_CLASSES)[K[I]];
  };
}
