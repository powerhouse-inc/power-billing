/**
 * The errors the Billing Private Index reducers throw.
 *
 * The reactor stores only an operation's `error` message, not its
 * `errorCode`, so every message starts with its code (and the invalid field,
 * when there is one): `CODE: text` or `CODE [field]: text`.
 */
import { ph } from "document-model";
export const PRIVATE_INDEX_ERRORS = {
  AlreadyInitialized: {
    code: "ALREADY_INITIALIZED",
    description: "The index already belongs to an account.",
  },
  NotInitialized: {
    code: "NOT_INITIALIZED",
    description: "The index has no account yet.",
  },
  InvalidInput: {
    code: "INVALID_INPUT",
    description: "The input breaks a rule; the message names the field.",
  },
  OlderRevision: {
    code: "OLDER_REVISION",
    description: "A later revision of the draft is already linked.",
  },
  NoPersonalDrive: {
    code: "NO_PERSONAL_DRIVE",
    description: "No personal Switchboard drive is connected.",
  },
} as const;

/**
 * One `ph.error` class per declared error, under its key, with the code and
 * description above. An operation lists the ones it throws with `errorsOf`.
 */
export const PRIVATE_INDEX_ERROR_CLASSES = {
  AlreadyInitialized: ph.error(
    "AlreadyInitialized",
    PRIVATE_INDEX_ERRORS.AlreadyInitialized,
  ),
  NotInitialized: ph.error(
    "NotInitialized",
    PRIVATE_INDEX_ERRORS.NotInitialized,
  ),
  InvalidInput: ph.error("InvalidInput", PRIVATE_INDEX_ERRORS.InvalidInput),
  OlderRevision: ph.error("OlderRevision", PRIVATE_INDEX_ERRORS.OlderRevision),
  NoPersonalDrive: ph.error(
    "NoPersonalDrive",
    PRIVATE_INDEX_ERRORS.NoPersonalDrive,
  ),
} as const;

type ErrorKey = keyof typeof PRIVATE_INDEX_ERRORS;

/** The classes of the named errors, for an operation's `errors`. */
export function errorsOf<const K extends readonly ErrorKey[]>(
  ...keys: K
): { [I in keyof K]: (typeof PRIVATE_INDEX_ERROR_CLASSES)[K[I]] } {
  // A mapped array is typed by its union; the keys' order is the tuple's.
  return keys.map((key) => PRIVATE_INDEX_ERROR_CLASSES[key]) as unknown as {
    [I in keyof K]: (typeof PRIVATE_INDEX_ERROR_CLASSES)[K[I]];
  };
}
