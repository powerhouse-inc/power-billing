/**
 * The billing-api schema as Switchboard serves it, for tests: the entries of
 * ../resolvers.ts compiled with document-model's `compileSubgraph` and
 * printed with `projectSubgraphGraphQL` (as reactor-api's
 * compileSubgraphClass does, subgraph-extraction-*.mjs:1703-1748), with each
 * binding attached to a target as its `bindResolvers` does (index.mjs:9395).
 */
import {
  compileSubgraph,
  createSubgraphEntryBuilders,
  projectSubgraphGraphQL,
} from "document-model";
import {
  buildSchema,
  graphql,
  isObjectType,
  isUnionType,
  print,
  type DocumentNode,
  type GraphQLSchema,
} from "graphql";
import {
  billingSchemaEntries,
  type BillingResolverTarget,
} from "../resolvers.js";

export function compileBillingSchema<TRequest>(
  target?: BillingResolverTarget<TRequest>,
): GraphQLSchema {
  const { definition, bindings, diagnostics } = compileSubgraph({
    name: "billing-api",
    entries: billingSchemaEntries(
      createSubgraphEntryBuilders<
        BillingResolverTarget<TRequest>,
        TRequest,
        unknown
      >(),
    ),
  });
  if (!definition) {
    throw new Error(
      diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"),
    );
  }
  // document-model's own AST type, with string kinds: the same nodes.
  const document = projectSubgraphGraphQL(
    definition,
  ) as unknown as DocumentNode;
  const schema = buildSchema(print(document));
  if (!target) return schema;
  for (const binding of bindings.values()) {
    const type = schema.getType(binding.typeName);
    if (binding.kind === "query" || binding.kind === "mutation") {
      if (!isObjectType(type)) throw new Error(binding.typeName);
      type.getFields()[binding.fieldName].resolve = (
        _parent,
        args,
        request: TRequest,
        info,
      ) =>
        binding.resolve({
          parent: undefined,
          args,
          request,
          info,
          subgraph: target,
        });
    } else if (binding.kind === "subscription") {
      if (!isObjectType(type)) throw new Error(binding.typeName);
      const field = type.getFields()[binding.fieldName];
      field.subscribe = (_parent, args, request: TRequest, info) =>
        binding.subscribe({
          parent: undefined,
          args,
          request,
          info,
          subgraph: target,
        });
      if (binding.resolve) {
        const resolve = binding.resolve;
        field.resolve = (event, args, request: TRequest, info) =>
          resolve({
            parent: event,
            args,
            request,
            info,
            subgraph: target,
          });
      }
    } else if (binding.kind === "resolve-type") {
      if (!isUnionType(type)) throw new Error(binding.typeName);
      type.resolveType = (value, request: TRequest, info) =>
        binding.resolveType({ value, request, info, subgraph: target }) as
          | string
          | undefined;
    }
  }
  return schema;
}

/** Runs a document and returns the response body as it crosses the wire. */
export async function execute(
  schema: GraphQLSchema,
  source: string,
  variables: Record<string, unknown>,
  request: unknown,
): Promise<unknown> {
  const result = await graphql({
    schema,
    source,
    variableValues: variables,
    contextValue: request,
  });
  return JSON.parse(JSON.stringify(result)) as unknown;
}
