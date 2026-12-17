/**
 * The errors the Billing Workspace reducers throw. Each declared error's code
 * is one `BillingErrorCode` of billing/protocol.ts, and its key is that code
 * in PascalCase, so the mapping is 1:1.
 *
 * The reactor stores only an operation's `error` message, not its
 * `errorCode`. Every message therefore starts with its code (and the invalid
 * field, when there is one): `CODE: text` or `CODE [field]: text`.
 * `parseWorkspaceError` turns a stored message back into a protocol error.
 */
import { ph } from "document-model";

export const WORKSPACE_ERRORS = {
  Forbidden: {
    code: "FORBIDDEN",
    description: "The actor's membership or role does not allow this.",
  },
  NotFound: {
    code: "NOT_FOUND",
    description: "No submission record with this id is available.",
  },
  InvalidInput: {
    code: "INVALID_INPUT",
    description: "The input breaks a rule; the message names the field.",
  },
  InvalidState: {
    code: "INVALID_STATE",
    description:
      "The workspace or the record is not in a state that allows this.",
  },
  StaleRevision: {
    code: "STALE_REVISION",
    description: "The directory changed since the actor read it.",
  },
  LastAdmin: {
    code: "LAST_ADMIN",
    description: "The change would leave no administrator.",
  },
  SelfAdminChange: {
    code: "SELF_ADMIN_CHANGE",
    description:
      "The actor would drop their own administrator role, or change their own roles while the policy forbids it.",
  },
  SetupIncomplete: {
    code: "SETUP_INCOMPLETE",
    description: "Activation needs every role and separated finance roles.",
  },
  NotActive: {
    code: "NOT_ACTIVE",
    description: "The workspace is not set up or not active yet.",
  },
  AlreadyConfigured: {
    code: "ALREADY_CONFIGURED",
    description: "The workspace was already bootstrapped.",
  },
  SelfAction: {
    code: "SELF_ACTION",
    description:
      "Nobody decides on their own invoice; with the separation policy, the approver does not pay.",
  },
  IdempotencyConflict: {
    code: "IDEMPOTENCY_CONFLICT",
    description: "The submission key was already claimed with other content.",
  },
  DuplicateInvoice: {
    code: "DUPLICATE_INVOICE",
    description: "The invoice number is live, returned or finally rejected.",
  },
  PayAfterNotReached: {
    code: "PAY_AFTER_NOT_REACHED",
    description: "The invoice cannot be scheduled before its pay-after date.",
  },
  LimitReached: {
    code: "LIMIT_REACHED",
    description: "Too many of the contributor's submissions wait for review.",
  },
  SecondAdminRequired: {
    code: "SECOND_ADMIN_REQUIRED",
    description:
      "Turning a policy off needs a second administrator to confirm (ADR 0013).",
  },
} as const;

/**
 * One `ph.error` class per declared error, under its key, with the code and
 * description above. An operation lists the ones it throws with `errorsOf`.
 */
export const WORKSPACE_ERROR_CLASSES = {
  Forbidden: ph.error("Forbidden", WORKSPACE_ERRORS.Forbidden),
  NotFound: ph.error("NotFound", WORKSPACE_ERRORS.NotFound),
  InvalidInput: ph.error("InvalidInput", WORKSPACE_ERRORS.InvalidInput),
  InvalidState: ph.error("InvalidState", WORKSPACE_ERRORS.InvalidState),
  StaleRevision: ph.error("StaleRevision", WORKSPACE_ERRORS.StaleRevision),
  LastAdmin: ph.error("LastAdmin", WORKSPACE_ERRORS.LastAdmin),
  SelfAdminChange: ph.error(
    "SelfAdminChange",
    WORKSPACE_ERRORS.SelfAdminChange,
  ),
  SetupIncomplete: ph.error(
    "SetupIncomplete",
    WORKSPACE_ERRORS.SetupIncomplete,
  ),
  NotActive: ph.error("NotActive", WORKSPACE_ERRORS.NotActive),
  AlreadyConfigured: ph.error(
    "AlreadyConfigured",
    WORKSPACE_ERRORS.AlreadyConfigured,
  ),
  SelfAction: ph.error("SelfAction", WORKSPACE_ERRORS.SelfAction),
  IdempotencyConflict: ph.error(
    "IdempotencyConflict",
    WORKSPACE_ERRORS.IdempotencyConflict,
  ),
  DuplicateInvoice: ph.error(
    "DuplicateInvoice",
    WORKSPACE_ERRORS.DuplicateInvoice,
  ),
  PayAfterNotReached: ph.error(
    "PayAfterNotReached",
    WORKSPACE_ERRORS.PayAfterNotReached,
  ),
  LimitReached: ph.error("LimitReached", WORKSPACE_ERRORS.LimitReached),
  SecondAdminRequired: ph.error(
    "SecondAdminRequired",
    WORKSPACE_ERRORS.SecondAdminRequired,
  ),
} as const;

export type WorkspaceErrorKey = keyof typeof WORKSPACE_ERRORS;
export type WorkspaceErrorCode =
  (typeof WORKSPACE_ERRORS)[WorkspaceErrorKey]["code"];

export const WORKSPACE_ERROR_CODES = Object.values(WORKSPACE_ERRORS).map(
  (error) => error.code,
) as readonly WorkspaceErrorCode[];

/** The declared error classes a reducer receives in `context.errors`. */
type ErrorClass = new (message?: string) => Error & {
  readonly errorCode: string;
};

/** The stored message: `CODE: text` or `CODE [field]: text`. */
export function formatWorkspaceError(
  code: string,
  text: string,
  field?: string,
): string {
  return field === undefined
    ? `${code}: ${text}`
    : `${code} [${field}]: ${text}`;
}

/** Throws a declared error whose message carries its code and field. */
export function fail(
  ErrorType: ErrorClass,
  text: string,
  field?: string,
): never {
  const code = new ErrorType().errorCode;
  throw new ErrorType(formatWorkspaceError(code, text, field));
}

export type ParsedWorkspaceError = {
  code: WorkspaceErrorCode;
  message: string;
  field?: string;
};

const MESSAGE = /^([A-Z_]+)(?: \[([^\]]+)\])?: ([\s\S]*)$/;

/**
 * The protocol error behind a stored operation `error`, or null when the
 * message is not one of this model's errors (for example an input that failed
 * validation).
 */
export function parseWorkspaceError(
  error: string,
): ParsedWorkspaceError | null {
  const match = MESSAGE.exec(error);
  if (!match) return null;
  const [, code, , message] = match;
  // An optional group that did not match is undefined, which the type omits.
  const field = match[2] as string | undefined;
  if (!(WORKSPACE_ERROR_CODES as readonly string[]).includes(code)) {
    return null;
  }
  return field === undefined
    ? { code: code as WorkspaceErrorCode, message }
    : { code: code as WorkspaceErrorCode, message, field };
}
