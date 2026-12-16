/**
 * The `ph` schema (../schema.ts) against the TypeScript contract
 * (billing/protocol.ts), the source of truth.
 *
 * - At compile time (`bun run tsc`): every protocol type equals the GraphQL
 *   type that carries it, field for field (names, nullability, enums), and
 *   every command's input equals the command without `type`.
 * - At run time: the subgraph compiles, serves exactly `billingWorkspace`
 *   and one mutation per command, and the documents in protocol.ts validate
 *   against it and select every field of every type they reach.
 */
import type { InputOf } from "document-model";
import {
  getNamedType,
  graphql,
  isInputObjectType,
  isObjectType,
  isUnionType,
  isScalarType,
  parse,
  TypeInfo,
  validate,
  visit,
  visitWithTypeInfo,
  type GraphQLNamedType,
  type GraphQLType,
  type GraphQLSchema,
} from "graphql";
import { describe, expect, it } from "vitest";
import type { ABSENT_WHEN_NULL } from "../../../billing/protocol.js";
import {
  BILLING_CHANGED_SUBSCRIPTION,
  BILLING_WORKSPACE_QUERY,
  COMMAND_INPUT_SHAPES,
  type BillingChangeEvent,
  type InputShape,
  billingCommandField,
  billingCommandRequest,
  billingCommandInputType,
  billingCommandMutation,
  COMMAND_TYPES,
  type Command,
  type CommandOutput,
  type CommandType,
  type DirectoryHistoryPage,
  type SubmissionDetail,
  type SubmissionSummary,
  type Workspace,
} from "../../../billing/protocol.js";
import type {
  BillingApiChangeEvent,
  BillingApiCommandInputs,
  BillingApiCommandOutput,
  BillingApiDirectoryHistoryPage,
  BillingApiSubmissionDetail,
  BillingApiSubmissionSummary,
  BillingApiWorkspace,
} from "../schema.js";
import { BillingApiDirectoryChangeMembers } from "../schema.js";
import { compileBillingSchema } from "./graphql.js";

// ---------------------------------------------------------------------------
// Compile-time drift check
// ---------------------------------------------------------------------------

/** What a descriptor serves (document-model declares but does not export it). */
type OutputOf<T> = T extends { readonly __types?: { readonly output: infer O } }
  ? O
  : never;

/**
 * One shape for both sides: optional and `undefined` read as `null` (GraphQL
 * has only null), lists lose `readonly`, numbers widen (`protocol: 1` is an
 * Int), and `ph.Unknown` (a changed field's value) reads as the JSON leaf the
 * protocol declares.
 */
type Normalize<T> = unknown extends T
  ? string | number | boolean | null
  : T extends null | undefined
    ? null
    : T extends number
      ? number
      : T extends string | boolean
        ? T
        : T extends readonly (infer E)[]
          ? Normalize<E>[]
          : T extends object
            ? {
                -readonly [K in keyof T]-?:
                  | Normalize<T[K]>
                  | (Pick<T, K> extends Required<Pick<T, K>> ? never : null);
              }
            : T;

type Equal<A, B> =
  (<G>() => G extends A ? 1 : 2) extends <G>() => G extends B ? 1 : 2
    ? true
    : false;
type Mirrors<Protocol, Graph> = Equal<Normalize<Protocol>, Normalize<Graph>>;
type Expect<T extends true> = T;

type CommandInput<T extends CommandType> = Omit<
  Extract<Command, { type: T }>,
  "type"
>;
type InputsMirror = {
  [T in CommandType]: Mirrors<
    CommandInput<T>,
    InputOf<(typeof BillingApiCommandInputs)[T]>
  >;
};

// Each line fails to compile when the two sides differ.
export type SchemaDrift = [
  Expect<Mirrors<Workspace, OutputOf<typeof BillingApiWorkspace>>>,
  Expect<
    Mirrors<SubmissionSummary, OutputOf<typeof BillingApiSubmissionSummary>>
  >,
  Expect<
    Mirrors<SubmissionDetail, OutputOf<typeof BillingApiSubmissionDetail>>
  >,
  Expect<
    Mirrors<
      DirectoryHistoryPage,
      OutputOf<typeof BillingApiDirectoryHistoryPage>
    >
  >,
  Expect<Mirrors<CommandOutput, OutputOf<typeof BillingApiCommandOutput>>>,
  Expect<Mirrors<BillingChangeEvent, OutputOf<typeof BillingApiChangeEvent>>>,
  Expect<Equal<InputsMirror[CommandType], true>>,
  Expect<Equal<keyof typeof BillingApiCommandInputs, CommandType>>,
];

/** Every key, at any depth, that is optional but never null. */
type OptionalNonNullKeys<T> = T extends readonly (infer E)[]
  ? OptionalNonNullKeys<E>
  : T extends object
    ? {
        [K in keyof T]-?:
          | (Pick<T, K> extends Required<Pick<T, K>>
              ? never
              : null extends T[K]
                ? never
                : K)
          | OptionalNonNullKeys<NonNullable<T[K]>>;
      }[keyof T]
    : never;
export type AbsentWhenNullIsComplete = Expect<
  Equal<OptionalNonNullKeys<CommandOutput>, (typeof ABSENT_WHEN_NULL)[number]>
>;

// The check itself must catch a difference.
type Drifted = Omit<Workspace, "serverTime"> & { serverTime?: string };
export type DriftIsCaught = Expect<
  Equal<Mirrors<Drifted, OutputOf<typeof BillingApiWorkspace>>, false>
>;

// ---------------------------------------------------------------------------
// Run-time checks
// ---------------------------------------------------------------------------

/** Every `Type.field` a document selects. */
function selected(schema: GraphQLSchema, source: string): Set<string> {
  const out = new Set<string>();
  const typeInfo = new TypeInfo(schema);
  visit(
    parse(source),
    visitWithTypeInfo(typeInfo, {
      Field(node) {
        const parent = typeInfo.getParentType();
        if (parent) out.add(`${parent.name}.${node.name.value}`);
      },
    }),
  );
  return out;
}

/** Every `Type.field` of the object types reachable from `root`. */
function reachable(root: GraphQLNamedType): Set<string> {
  const out = new Set<string>();
  const seen = new Set<string>();
  const walk = (type: GraphQLNamedType) => {
    if (seen.has(type.name)) return;
    seen.add(type.name);
    if (isUnionType(type)) type.getTypes().forEach(walk);
    if (!isObjectType(type)) return;
    for (const field of Object.values(type.getFields())) {
      out.add(`${type.name}.${field.name}`);
      walk(getNamedType(field.type));
    }
  };
  walk(root);
  return out;
}

const missing = (want: Set<string>, got: Set<string>) =>
  [...want].filter((coordinate) => !got.has(coordinate));

describe("billing-api schema", () => {
  const schema = compileBillingSchema();

  it("serves billingWorkspace and one mutation per command, nothing else", () => {
    expect(Object.keys(schema.getQueryType()!.getFields())).toEqual([
      "billingWorkspace",
    ]);
    const mutations = schema.getMutationType()!.getFields();
    expect(Object.keys(mutations).sort()).toEqual(
      COMMAND_TYPES.map(billingCommandField).sort(),
    );
    for (const type of COMMAND_TYPES) {
      const field = mutations[billingCommandField(type)];
      expect(String(field.type)).toBe("BillingApiCommandOutput!");
      expect(field.args.map((a) => `${a.name}: ${String(a.type)}`)).toEqual([
        "driveId: String!",
        `input: ${billingCommandInputType(type)}!`,
      ]);
    }
    expect(
      String(schema.getQueryType()!.getFields().billingWorkspace.type),
    ).toBe("BillingApiWorkspace!");
    const subscriptions = schema.getSubscriptionType()!.getFields();
    expect(Object.keys(subscriptions)).toEqual(["billingChanged"]);
    expect(String(subscriptions.billingChanged.type)).toBe(
      "BillingApiChangeEvent!",
    );
    expect(
      subscriptions.billingChanged.args.map(
        (a) => `${a.name}: ${String(a.type)}`,
      ),
    ).toEqual(["driveId: String!"]);
  });

  it("names every type BillingApi*, so no other subgraph's type collides", () => {
    const own = Object.keys(schema.getTypeMap()).filter(
      (name) =>
        !name.startsWith("__") &&
        ![
          "Query",
          "Mutation",
          "Subscription",
          "String",
          "Boolean",
          "Int",
          "Float",
          "ID",
        ].includes(name),
    );
    expect(
      own.filter(
        (name) =>
          !name.startsWith("BillingApi") &&
          !["Unknown", "AttachmentRef"].includes(name),
      ),
    ).toEqual([]);
  });

  it("the workspace query validates and selects every field", () => {
    expect(validate(schema, parse(BILLING_WORKSPACE_QUERY))).toEqual([]);
    expect(
      missing(
        reachable(schema.getType("BillingApiWorkspace")!),
        selected(schema, BILLING_WORKSPACE_QUERY),
      ),
    ).toEqual([]);
  });

  it("the billingChanged subscription validates and selects every field", () => {
    expect(validate(schema, parse(BILLING_CHANGED_SUBSCRIPTION))).toEqual([]);
    expect(
      missing(
        reachable(schema.getType("BillingApiChangeEvent")!),
        selected(schema, BILLING_CHANGED_SUBSCRIPTION),
      ),
    ).toEqual([]);
  });

  it.each(COMMAND_TYPES)(
    "the %s mutation validates and selects every field",
    (type) => {
      const source = billingCommandMutation(type);
      expect(validate(schema, parse(source))).toEqual([]);
      expect(
        missing(
          reachable(schema.getType("BillingApiCommandOutput")!),
          selected(schema, source),
        ),
      ).toEqual([]);
    },
  );

  it("each command's input shape is its GraphQL input type, field for field", () => {
    const shapeOf = (type: GraphQLNamedType): InputShape | true => {
      if (!isInputObjectType(type)) return true;
      return Object.fromEntries(
        Object.values(type.getFields()).map((field) => [
          field.name,
          shapeOf(getNamedType(field.type)),
        ]),
      );
    };
    for (const type of COMMAND_TYPES) {
      expect(shapeOf(schema.getType(billingCommandInputType(type))!)).toEqual(
        COMMAND_INPUT_SHAPES[type],
      );
    }
  });

  /** `Type.field` of every field (output or input) whose named type is `scalar`. */
  const fieldsOf = (scalar: string): string[] =>
    Object.values(schema.getTypeMap())
      .filter((type) => isObjectType(type) || isInputObjectType(type))
      .flatMap((type) =>
        (
          Object.values(type.getFields()) as {
            name: string;
            type: GraphQLType;
          }[]
        )
          .filter((field) => getNamedType(field.type).name === scalar)
          .map((field) => `${type.name}.${field.name}`),
      )
      .sort();

  // The compile-time check widens every number to `number`, so this is what
  // tells an Int from a Float: a Float field made Int refuses 1234.56 on the
  // way in and fails the whole response on the way out.
  it("only counts and revisions are Int; every other number is Float", () => {
    expect(fieldsOf("Int")).toEqual(
      [
        "BillingApiChangeEvent.seq",
        "BillingApiDirectory.revision",
        "BillingApiDirectoryHistoryInput.limit",
        "BillingApiDirectoryInput.revision",
        "BillingApiSetBillingDetailsInput.revision",
        "BillingApiSetPoliciesInput.revision",
        "BillingApiSubmissionDetail.round",
        "BillingApiSubmissionSummary.round",
        "BillingApiWorkspace.protocol",
      ].sort(),
    );
  });

  it("the Float fields are the money amounts, quantities and tax rates", () => {
    expect(
      [...new Set(fieldsOf("Float").map((c) => c.split(".")[1]))].sort(),
    ).toEqual(
      [
        "after",
        "amount",
        "before",
        "quantity",
        "taxPercent",
        "total",
        "totalPriceTaxExcl",
        "totalPriceTaxIncl",
        "unitPriceTaxExcl",
        "unitPriceTaxIncl",
      ].sort(),
    );
  });

  it("no scalar other than the ones the protocol uses is declared", () => {
    expect(
      Object.values(schema.getTypeMap())
        .filter((type) => isScalarType(type) && !type.name.startsWith("__"))
        .map((type) => type.name)
        .sort(),
    ).toEqual(
      ["AttachmentRef", "Boolean", "Float", "Int", "String", "Unknown"].sort(),
    );
  });

  it("a fractional amount passes the compiled schema's input", async () => {
    const received: unknown[] = [];
    const typed = compileBillingSchema({
      resolveWorkspace: () => Promise.reject(new Error("unused")),
      resolveCommand: (_drive, command) => {
        received.push(command);
        return Promise.resolve({ duplicate: false } as CommandOutput);
      },
      subscribeChanged: () => Promise.reject(new Error("unused")),
    });
    const { query, variables, field } = billingCommandRequest("drive-1", {
      type: "confirmReceipt",
      submissionId: "s1",
      paymentId: "p1",
      amount: 1234.56,
    });
    const body = (await graphql({
      schema: typed,
      source: query,
      variableValues: variables,
      contextValue: {},
    })) as { errors?: readonly { message: string }[] };
    // The stub's output is not a whole workspace; only the input matters here.
    expect(
      (body.errors ?? []).filter((e) => e.message.startsWith("Variable")),
    ).toEqual([]);
    expect(received).toEqual([
      expect.objectContaining({ type: "confirmReceipt", amount: 1234.56 }),
    ]);
    expect(field).toBe("billingConfirmReceipt");
  });

  it("each directory change kind names one union member", () => {
    const union = schema.getType("BillingApiDirectoryChange");
    expect(isUnionType(union)).toBe(true);
    const members = Object.values(BillingApiDirectoryChangeMembers).map(
      (member) => member.name,
    );
    expect(
      (isUnionType(union) ? union.getTypes() : []).map((t) => t.name).sort(),
    ).toEqual([...members].sort());
  });
});
