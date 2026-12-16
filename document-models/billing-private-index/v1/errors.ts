/**
 * The errors the Billing Private Index reducers throw.
 *
 * The reactor stores only an operation's `error` message, not its
 * `errorCode`, so every message starts with its code (and the invalid field,
 * when there is one): `CODE: text` or `CODE [field]: text`.
 */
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

type ErrorKey = keyof typeof PRIVATE_INDEX_ERRORS;

export function errorsOf<const K extends ErrorKey>(
  ...keys: K[]
): { [P in K]: (typeof PRIVATE_INDEX_ERRORS)[P] } {
  const picked = {} as { [P in K]: (typeof PRIVATE_INDEX_ERRORS)[P] };
  for (const key of keys) picked[key] = PRIVATE_INDEX_ERRORS[key];
  return picked;
}
