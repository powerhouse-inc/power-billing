/**
 * Domain failures of the billing API. They are returned to the client as a
 * `BillingResult` with `ok: false`; anything else that throws is reported as
 * `UNAVAILABLE` without its message, so internals never leak.
 */
import type {
  BillingError,
  BillingErrorCode,
  BillingResult,
} from "../../billing/protocol.js";
import type { ActionOutcome } from "./documents.js";

const BILLING_ERROR_CODES: ReadonlySet<string> = new Set<BillingErrorCode>([
  "UNAUTHENTICATED",
  "FORBIDDEN",
  "NOT_FOUND",
  "INVALID_INPUT",
  "INVALID_STATE",
  "STALE_REVISION",
  "LAST_ADMIN",
  "SELF_ADMIN_CHANGE",
  "SETUP_INCOMPLETE",
  "NOT_ACTIVE",
  "ALREADY_CONFIGURED",
  "SELF_ACTION",
  "IDEMPOTENCY_CONFLICT",
  "DUPLICATE_INVOICE",
  "PAY_AFTER_NOT_REACHED",
  "UNAVAILABLE",
  "LIMIT_REACHED",
  "EVIDENCE_PENDING",
]);

function isBillingErrorCode(value: string): value is BillingErrorCode {
  return BILLING_ERROR_CODES.has(value);
}

const WORKSPACE_ERROR_PATTERN = /^([A-Z_]+)(?: \[([^\]]+)\])?: ([\s\S]*)$/;

/**
 * Parses a Billing Workspace reducer error message (`CODE: text` or
 * `CODE [field]: text`, falling back to `fallbackCode` when present) into a
 * protocol `BillingError`, or null when the error is not a declared code.
 */
export function parseWorkspaceReducerError(
  error: string,
  fallbackCode?: string,
): BillingError | null {
  const match = WORKSPACE_ERROR_PATTERN.exec(error);
  if (match) {
    const [, code, , message] = match;
    const field = match.at(2);
    if (isBillingErrorCode(code)) {
      return field === undefined ? { code, message } : { code, message, field };
    }
  }
  if (fallbackCode && isBillingErrorCode(fallbackCode)) {
    return { code: fallbackCode, message: error };
  }
  return null;
}

/**
 * Verifies every dispatched workspace action applied; maps declared reducer
 * errors to `BillingFailure` and fails closed with `UNAVAILABLE` otherwise.
 */
export function assertActionsApplied(
  outcomes: readonly ActionOutcome[],
  expectedCount: number,
): void {
  for (const outcome of outcomes) {
    if (outcome.kind === "applied") continue;
    if (outcome.kind === "reducer-error") {
      const parsed = parseWorkspaceReducerError(outcome.message, outcome.code);
      if (parsed) fail(parsed.code, parsed.message, parsed.field);
      fail(
        "UNAVAILABLE",
        "The billing service could not complete the request.",
      );
    }
    fail("UNAVAILABLE", "The billing service could not complete the request.");
  }
  if (outcomes.length !== expectedCount) {
    fail("UNAVAILABLE", "The billing service could not complete the request.");
  }
}

export class BillingFailure extends Error {
  readonly code: BillingErrorCode;
  readonly field?: string;

  constructor(code: BillingErrorCode, message: string, field?: string) {
    super(message);
    this.name = "BillingFailure";
    this.code = code;
    this.field = field;
  }

  toError(): BillingError {
    return this.field === undefined
      ? { code: this.code, message: this.message }
      : { code: this.code, message: this.message, field: this.field };
  }
}

// Function declarations, not arrows: TypeScript narrows after a call only
// when a `never`-returning function is declared this way.
export function fail(
  code: BillingErrorCode,
  message: string,
  field?: string,
): never {
  throw new BillingFailure(code, message, field);
}

export function invalid(field: string, message: string): never {
  throw new BillingFailure("INVALID_INPUT", message, field);
}

/** The same answer for "does not exist" and "not yours to see". */
export function notFound(): never {
  throw new BillingFailure(
    "NOT_FOUND",
    "No submission with this id is available to you.",
  );
}

export function toResult<T>(
  run: () => Promise<T>,
  onUnexpected?: (error: unknown) => void,
): Promise<BillingResult<T>> {
  return run().then(
    (data): BillingResult<T> => ({ ok: true, data }),
    (error: unknown): BillingResult<T> => {
      if (error instanceof BillingFailure) {
        return { ok: false, error: error.toError() };
      }
      onUnexpected?.(error);
      return {
        ok: false,
        error: {
          code: "UNAVAILABLE",
          message: "The billing service could not complete the request.",
        },
      };
    },
  );
}
