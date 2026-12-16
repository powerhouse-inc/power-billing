/**
 * The errors the Contributor Profile reducers throw.
 *
 * The reactor stores only an operation's `error` message, not its
 * `errorCode`, so every message starts with its code (and the invalid field,
 * when there is one): `CODE: text` or `CODE [field]: text`.
 */
export const PROFILE_ERRORS = {
  InvalidInput: {
    code: "INVALID_INPUT",
    description:
      "The profile input breaks a rule; the message names the field.",
  },
} as const;

type ErrorKey = keyof typeof PROFILE_ERRORS;

export function errorsOf<const K extends ErrorKey>(
  ...keys: K[]
): { [P in K]: (typeof PROFILE_ERRORS)[P] } {
  const picked = {} as { [P in K]: (typeof PROFILE_ERRORS)[P] };
  for (const key of keys) picked[key] = PROFILE_ERRORS[key];
  return picked;
}
