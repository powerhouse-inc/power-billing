/**
 * Domain failures of the billing API. A resolver throws them to the client
 * as GraphQL errors whose `extensions.code` is the protocol's
 * `BillingErrorCode` (06-subgraphs/02-define-the-schema.md, "Report
 * errors"): FORBIDDEN and UNAUTHENTICATED as Switchboard's `ForbiddenError`
 * and `AuthenticationRequiredError`, INVALID_INPUT with `extensions.field`.
 * Anything else that throws is reported as `UNAVAILABLE` without its
 * message, so internals never leak.
 */
import {
  AuthenticationRequiredError,
  ForbiddenError,
} from "@powerhousedao/reactor-api";
import { GraphQLError } from "graphql";
import {
  isBillingErrorCode,
  type BillingError,
  type BillingErrorCode,
} from "../../billing/protocol.js";
import { parseWorkspaceError } from "../../document-models/billing-workspace/v1/errors.js";
import type { ActionOutcome } from "./documents.js";

/** What a caller reads when the reducer's own text is not one of its errors. */
export const WORKSPACE_REFUSED =
  "This change is not possible right now. Reload and try again.";

/**
 * Parses a Billing Workspace reducer error message with the model's own
 * parser (`CODE: text` or `CODE [field]: text`, 07c L3) into a protocol
 * `BillingError`. A message the model did not format (for example an input
 * that failed validation) is never passed on: with a declared
 * `fallbackCode` it answers that code with a fixed message, otherwise null.
 */
export function parseWorkspaceReducerError(
  error: string,
  fallbackCode?: string,
): BillingError | null {
  const parsed = parseWorkspaceError(error);
  if (parsed) return parsed;
  if (fallbackCode && isBillingErrorCode(fallbackCode)) {
    return { code: fallbackCode, message: WORKSPACE_REFUSED };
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
        "We couldn't complete your request. Please try again.",
      );
    }
    fail("UNAVAILABLE", "We couldn't complete your request. Please try again.");
  }
  if (outcomes.length !== expectedCount) {
    fail("UNAVAILABLE", "We couldn't complete your request. Please try again.");
  }
}

/**
 * Apollo adds `extensions.stacktrace` (absolute server paths) to every error
 * unless NODE_ENV is production or test, and the subgraph cannot set its
 * `formatError`. graphql-js copies a thrown error's `stack` onto the error it
 * reports, so a stack that is only the name and message leaves nothing to show.
 */
function withoutStack<E extends Error>(error: E): E {
  Object.defineProperty(error, "stack", {
    value: `${error.name}: ${error.message}`,
    configurable: true,
    writable: true,
  });
  return error;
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

  /** The error a resolver throws. */
  toGraphQLError(): GraphQLError {
    if (this.code === "FORBIDDEN") {
      return withoutStack(new ForbiddenError(this.message));
    }
    if (this.code === "UNAUTHENTICATED") {
      return withoutStack(new AuthenticationRequiredError(this.message));
    }
    return withoutStack(
      new GraphQLError(this.message, {
        extensions:
          this.field === undefined
            ? { code: this.code }
            : { code: this.code, field: this.field },
      }),
    );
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
    "This invoice is not available to you.",
  );
}

/**
 * Runs a resolver's work; a `BillingFailure` becomes its GraphQL error, and
 * anything else `UNAVAILABLE` after `onUnexpected` sees it.
 */
export async function asGraphQL<T>(
  run: () => Promise<T>,
  onUnexpected?: (error: unknown) => void,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof BillingFailure) throw error.toGraphQLError();
    onUnexpected?.(error);
    throw withoutStack(
      new GraphQLError("We couldn't complete your request. Please try again.", {
        extensions: { code: "UNAVAILABLE" satisfies BillingErrorCode },
      }),
    );
  }
}
