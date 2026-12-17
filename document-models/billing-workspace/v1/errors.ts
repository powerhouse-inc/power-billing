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

export const Forbidden = ph.error("Forbidden", {
  description: "The actor's membership or role does not allow this.",
});

export const NotFound = ph.error("NotFound", {
  description: "No submission record with this id is available.",
});

export const InvalidInput = ph.error("InvalidInput", {
  description: "The input breaks a rule; the message names the field.",
});

export const InvalidState = ph.error("InvalidState", {
  description:
    "The workspace or the record is not in a state that allows this.",
});

export const StaleRevision = ph.error("StaleRevision", {
  description: "The directory changed since the actor read it.",
});

export const LastAdmin = ph.error("LastAdmin", {
  description: "The change would leave no administrator.",
});

export const SelfAdminChange = ph.error("SelfAdminChange", {
  description:
    "The actor would drop their own administrator role, or change their own roles while the policy forbids it.",
});

export const SetupIncomplete = ph.error("SetupIncomplete", {
  description: "Activation needs every role and separated finance roles.",
});

export const NotActive = ph.error("NotActive", {
  description: "The workspace is not set up or not active yet.",
});

export const AlreadyConfigured = ph.error("AlreadyConfigured", {
  description: "The workspace was already bootstrapped.",
});

export const SelfAction = ph.error("SelfAction", {
  description:
    "Nobody decides on their own invoice; with the separation policy, the approver does not pay.",
});

export const IdempotencyConflict = ph.error("IdempotencyConflict", {
  description: "The submission key was already claimed with other content.",
});

export const DuplicateInvoice = ph.error("DuplicateInvoice", {
  description: "The invoice number is live, returned or finally rejected.",
});

export const PayAfterNotReached = ph.error("PayAfterNotReached", {
  description: "The invoice cannot be scheduled before its pay-after date.",
});

export const LimitReached = ph.error("LimitReached", {
  description: "Too many of the contributor's submissions wait for review.",
});

export const SecondAdminRequired = ph.error("SecondAdminRequired", {
  description:
    "Turning a policy off needs a second administrator to confirm (ADR 0013).",
});

/** Every error of the model, under its name. */
export const WORKSPACE_ERRORS = {
  Forbidden,
  NotFound,
  InvalidInput,
  InvalidState,
  StaleRevision,
  LastAdmin,
  SelfAdminChange,
  SetupIncomplete,
  NotActive,
  AlreadyConfigured,
  SelfAction,
  IdempotencyConflict,
  DuplicateInvoice,
  PayAfterNotReached,
  LimitReached,
  SecondAdminRequired,
} as const;

export type WorkspaceErrorKey = keyof typeof WORKSPACE_ERRORS;
export type WorkspaceErrorCode =
  (typeof WORKSPACE_ERRORS)[WorkspaceErrorKey]["errorCode"];

export const WORKSPACE_ERROR_CODES = Object.values(WORKSPACE_ERRORS).map(
  (error) => error.errorCode,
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
