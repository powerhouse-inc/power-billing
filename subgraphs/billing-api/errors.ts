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
