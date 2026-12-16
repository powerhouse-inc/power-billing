/**
 * Ticket 13: failures are thrown GraphQL errors with `extensions.code`
 * (06-subgraphs/02-define-the-schema.md, "Report errors"), read here off the
 * wire body exactly as a client receives it.
 */
import {
  AuthenticationRequiredError,
  ForbiddenError,
} from "@powerhousedao/reactor-api";
import { GraphQLError, graphql } from "graphql";
import { describe, expect, it, vi } from "vitest";
import {
  billingCommandRequest,
  billingWorkspaceRequest,
  readBillingResponse,
  type Command,
} from "../../../billing/protocol.js";
import {
  asGraphQL,
  assertActionsApplied,
  BillingFailure,
  parseWorkspaceReducerError,
} from "../errors.js";
import { execute } from "./graphql.js";
import {
  ADMIN,
  ALICE,
  as,
  activeTeam,
  BOB,
  DRIVE,
  ok,
  OPERATOR,
  REVIEWER,
  setup,
  STRANGER,
  submitCommand,
  TEAM,
} from "./harness.js";

type Team = Awaited<ReturnType<typeof activeTeam>>;

const team = () => TEAM.map((m) => ({ ...m, roles: [...m.roles] }));
type Body = {
  data: Record<string, unknown> | null;
  errors?: { message: string; extensions?: Record<string, unknown> }[];
};

const workspaceBody = async (t: Team, who?: string, driveId = DRIVE) => {
  const { query, variables } = billingWorkspaceRequest(driveId);
  return (await execute(t.schema, query, variables, as(who))) as Body;
};

const commandBody = async (
  t: Team,
  who: string | undefined,
  command: Command,
  driveId = DRIVE,
) => {
  const { query, variables } = billingCommandRequest(driveId, command);
  return (await execute(t.schema, query, variables, as(who))) as Body;
};

/** The error without `locations` and `path`, which name the query, not the cause. */
const errorOf = (body: Body) => {
  expect(body.data).toBeNull();
  expect(body.errors).toHaveLength(1);
  const { message, extensions } = body.errors![0];
  return { message, extensions };
};

describe("BillingFailure as a GraphQL error", () => {
  it("FORBIDDEN is Switchboard's ForbiddenError, UNAUTHENTICATED its AuthenticationRequiredError", () => {
    const forbidden = new BillingFailure("FORBIDDEN", "No.").toGraphQLError();
    expect(forbidden).toBeInstanceOf(ForbiddenError);
    expect(forbidden.extensions).toEqual({ code: "FORBIDDEN" });
    expect(forbidden.message).toBe("Forbidden: insufficient permissions No.");
    const anonymous = new BillingFailure(
      "UNAUTHENTICATED",
      "Sign in.",
    ).toGraphQLError();
    expect(anonymous).toBeInstanceOf(AuthenticationRequiredError);
    expect(anonymous.extensions).toEqual({ code: "UNAUTHENTICATED" });
  });

  it("every other code is a GraphQLError with the code, and the field when there is one", () => {
    const stale = new BillingFailure("STALE_REVISION", "Reload.");
    expect(stale.toGraphQLError()).toBeInstanceOf(GraphQLError);
    expect(stale.toGraphQLError().extensions).toEqual({
      code: "STALE_REVISION",
    });
    expect(
      new BillingFailure(
        "INVALID_INPUT",
        "Too long.",
        "reason",
      ).toGraphQLError().extensions,
    ).toEqual({ code: "INVALID_INPUT", field: "reason" });
  });
});

describe("asGraphQL", () => {
  it("masks an unexpected error as UNAVAILABLE and reports it", async () => {
    const onUnexpected = vi.fn();
    const internal = new Error("db password hunter2");
    const thrown = await asGraphQL(
      () => Promise.reject(internal),
      onUnexpected,
    ).catch((error: unknown) => error);
    expect(thrown).toBeInstanceOf(GraphQLError);
    expect(thrown).toMatchObject({
      message: "The billing service could not complete the request.",
      extensions: { code: "UNAVAILABLE" },
    });
    expect(onUnexpected).toHaveBeenCalledWith(internal);
  });
});

describe("errors on the wire", () => {
  it("an anonymous caller gets UNAUTHENTICATED, and the client reads the billing message", async () => {
    const t = await activeTeam();
    const body = await workspaceBody(t);
    expect(errorOf(body)).toEqual({
      message:
        "Forbidden: authentication required Sign in with Renown to use Billing.",
      extensions: { code: "UNAUTHENTICATED" },
    });
    expect(readBillingResponse(body, "billingWorkspace")).toEqual({
      ok: false,
      error: {
        code: "UNAUTHENTICATED",
        message: "Sign in with Renown to use Billing.",
      },
    });
  });

  it("a drive the caller cannot read and a drive that does not exist give the same FORBIDDEN", async () => {
    const t = await activeTeam();
    const noAccess = errorOf(await workspaceBody(t, STRANGER));
    const missing = errorOf(await workspaceBody(t, ALICE, "no-such-drive"));
    expect(noAccess).toEqual(missing);
    expect(noAccess.extensions).toEqual({ code: "FORBIDDEN" });
    // The same through a mutation.
    const command: Command = { type: "getSubmission", submissionId: "x" };
    expect(errorOf(await commandBody(t, STRANGER, command))).toEqual(
      errorOf(await commandBody(t, ALICE, command, "no-such-drive")),
    );
  });

  it("a submission that does not exist and one the caller may not open give the same NOT_FOUND", async () => {
    const t = await activeTeam();
    const id = ok(await t.command(ALICE, submitCommand("draft-a:1")))
      .submission!.id;
    const hidden = errorOf(
      await commandBody(t, BOB, { type: "getSubmission", submissionId: id }),
    );
    const missing = errorOf(
      await commandBody(t, BOB, {
        type: "getSubmission",
        submissionId: "sub_00000000000000000000000000000000",
      }),
    );
    expect(hidden).toEqual(missing);
    expect(hidden.extensions).toEqual({ code: "NOT_FOUND" });
    // Nor through a decision.
    expect(
      errorOf(
        await commandBody(t, BOB, { type: "payAgain", submissionId: id }),
      ),
    ).toEqual(missing);
  });

  it("INVALID_INPUT keeps the field path", async () => {
    const t = await activeTeam();
    const id = ok(await t.command(ALICE, submitCommand("draft-a:1")))
      .submission!.id;
    const body = await commandBody(t, REVIEWER, {
      type: "reject",
      submissionId: id,
      reason: "   ",
      final: false,
    });
    expect(errorOf(body).extensions).toEqual({
      code: "INVALID_INPUT",
      field: "reason",
    });
    const read = readBillingResponse(body, "billingReject");
    expect(read.ok ? null : read.error.field).toBe("reason");
  });

  it("a domain refusal keeps its code and message", async () => {
    const t = await activeTeam();
    const revision = ok(await t.workspace(ADMIN)).directory!.revision;
    const body = await commandBody(t, ADMIN, {
      type: "saveDirectory",
      directory: {
        name: "Acme",
        members: team(),
        active: true,
        revision: revision - 1,
      },
    });
    expect(errorOf(body).extensions).toEqual({ code: "STALE_REVISION" });
    const role = errorOf(
      await commandBody(t, ALICE, {
        type: "saveDirectory",
        directory: { name: "Acme", members: team(), active: true, revision },
      }),
    );
    expect(role).toEqual({
      message:
        "Forbidden: insufficient permissions Only an administrator can change access.",
      extensions: { code: "FORBIDDEN" },
    });
  });

  it("a permission-service outage is UNAVAILABLE without its message", async () => {
    const t = setup();
    ok(
      await t.command(OPERATOR, {
        type: "bootstrap",
        name: "Acme",
        admin: { name: "Ada Admin", address: ADMIN },
      }),
    );
    t.host.outage = new Error("db password hunter2");
    const body = await workspaceBody(t, ADMIN);
    expect(JSON.stringify(body)).not.toContain("hunter2");
    expect(errorOf(body).extensions).toEqual({ code: "UNAVAILABLE" });
  });

  it("GraphQL refuses a wallet rpc URL in submit: the input type has no such field (14 M3)", async () => {
    const t = await activeTeam();
    const { query, variables } = billingCommandRequest(
      DRIVE,
      submitCommand("k:rpc") as Command,
    );
    const input = structuredClone(variables.input) as {
      invoice: { issuer: { paymentRouting: unknown } };
    };
    input.invoice.issuer.paymentRouting = {
      wallet: { rpc: "https://rpc.example/v2/SECRET", chainName: "Base" },
    };
    const body = (await execute(
      t.schema,
      query,
      { ...variables, input },
      as(ALICE),
    )) as Body;
    expect(body.errors?.[0].message).toContain('"rpc" is not defined');
    expect(readBillingResponse(body, "billingSubmit")).toMatchObject({
      ok: false,
      error: { code: "INVALID_INPUT" },
    });
    expect(ok(await t.workspace(ALICE)).mine).toEqual([]);
  });

  it("GraphQL refuses an input its type does not declare, before the service runs", async () => {
    const t = await activeTeam();
    const body = (await execute(
      t.schema,
      billingCommandRequest(DRIVE, { type: "payAgain", submissionId: "x" })
        .query,
      { driveId: DRIVE, input: { submissionId: "x", extra: 1 } },
      as(ALICE),
    )) as Body;
    expect(body.errors?.[0].message).toContain('"extra" is not defined');
    expect(readBillingResponse(body, "billingPayAgain")).toMatchObject({
      ok: false,
      error: {
        code: "INVALID_INPUT",
        message: "This value is not valid.",
        field: "extra",
      },
    });
  });

  it("a value GraphQL refuses is INVALID_INPUT with the field's path, never the value", async () => {
    const t = await activeTeam();
    const refused = async (
      input: Record<string, unknown>,
      type: Command["type"],
    ) => {
      const { query, field } = billingCommandRequest(DRIVE, {
        type,
      } as Command);
      const body = await execute(
        t.schema,
        query,
        { driveId: DRIVE, input },
        as(ADMIN),
      );
      return readBillingResponse(body, field);
    };
    // A non-integer revision, an unknown enum value, a missing required field.
    expect(
      await refused(
        {
          revision: 1.5,
          policies: {
            separateApproverAndPayer: true,
            adminRoleChangesNeedAnotherAdmin: true,
          },
        },
        "setPolicies",
      ),
    ).toEqual({
      ok: false,
      error: {
        code: "INVALID_INPUT",
        message: "This value is not valid.",
        field: "revision",
      },
    });
    expect(
      await refused(
        { submissionId: "s", reason: "SECRET-VALUE" },
        "closePayment",
      ),
    ).toEqual({
      ok: false,
      error: {
        code: "INVALID_INPUT",
        message: "This value is not valid.",
        field: "reason",
      },
    });
    const missing = await refused(
      { revision: 1, policies: { separateApproverAndPayer: true } },
      "setPolicies",
    );
    expect(missing).toMatchObject({
      ok: false,
      error: {
        code: "INVALID_INPUT",
        field: "policies.adminRoleChangesNeedAnotherAdmin",
      },
    });
    expect(JSON.stringify(missing)).not.toContain("SECRET-VALUE");
  });

  it("an error leaves with no stack beyond its name and message, whatever NODE_ENV is", async () => {
    const t = await activeTeam();
    const { query, variables } = billingCommandRequest(DRIVE, {
      type: "getSubmission",
      submissionId: "x",
    });
    t.host.outage = new Error("db password hunter2");
    for (const who of [undefined, STRANGER, ADMIN]) {
      const result = await graphql({
        schema: t.schema,
        source: query,
        variableValues: variables,
        contextValue: as(who),
      });
      for (const error of result.errors ?? []) {
        expect(error.stack ?? "").not.toMatch(/\n\s+at /);
        expect(error.stack ?? "").not.toContain("hunter2");
      }
      expect(result.errors).toHaveLength(1);
    }
  });
});

// Ticket 23, audit row C16 (07c L3): reducer text reaches a caller only when
// it is one of the model's own errors, parsed by the model's own parser.
describe("23: reducer errors (C16)", () => {
  it("reads the model's `CODE [field]: text` with its field", () => {
    expect(
      parseWorkspaceReducerError("INVALID_INPUT [members.0.name]: Too long."),
    ).toEqual({
      code: "INVALID_INPUT",
      message: "Too long.",
      field: "members.0.name",
    });
    expect(parseWorkspaceReducerError("LAST_ADMIN: Keep one.")).toEqual({
      code: "LAST_ADMIN",
      message: "Keep one.",
    });
  });

  it("never echoes text it cannot parse, even with a declared code", () => {
    const raw = "Invalid input: expected string at members.0.secret=0xabc";
    const parsed = parseWorkspaceReducerError(raw, "INVALID_INPUT");
    expect(parsed?.code).toBe("INVALID_INPUT");
    expect(parsed?.message).not.toContain("0xabc");
    expect(parsed?.message).not.toContain("Invalid input");
    expect(parseWorkspaceReducerError(raw)).toBeNull();
  });

  it("a code the workspace model does not declare is not a workspace error", () => {
    expect(parseWorkspaceReducerError("UNAUTHENTICATED: who?")).toBeNull();
  });

  it("assertActionsApplied fails with the safe message, not the reducer's", () => {
    const raw = "Zod: input.members[0].address=0xdeadbeef is not a wallet";
    let thrown: unknown;
    try {
      assertActionsApplied(
        [{ kind: "reducer-error", message: raw, code: "INVALID_INPUT" }],
        1,
      );
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(BillingFailure);
    expect((thrown as BillingFailure).code).toBe("INVALID_INPUT");
    expect((thrown as BillingFailure).message).not.toContain("0xdeadbeef");
  });
});
