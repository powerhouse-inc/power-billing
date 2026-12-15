/**
 * The billing-api subgraph: two JSON-string root fields over the billing
 * service (see billing/protocol.ts). Authorization, lifecycle and storage
 * live in ./api.ts; this class only adapts Switchboard's request context and
 * permission checks to it.
 */
import {
  Subgraph,
  type Context,
  type SchemaBuilder,
  type SubgraphSchemaEntry,
} from "@powerhousedao/reactor-api";
import { ph } from "document-model";
import { createBillingApi, type BillingHost } from "./api.js";

type BillingApi = ReturnType<typeof createBillingApi>;

export class BillingApiSubgraph extends Subgraph {
  static override readonly subgraphName = "billing-api";

  #api: BillingApi | undefined;

  /** The service, opened on first use (relationalDb is assigned by the host). */
  billing(): BillingApi {
    this.#api ??= createBillingApi(this.relationalDb, {
      // Development only: accept a Switchboard running the OPEN policy.
      allowOpenPolicy: process.env.BILLING_API_ALLOW_OPEN_POLICY === "true",
      onUnexpected: (error) => console.error("[billing-api]", error),
    });
    return this.#api;
  }

  /** Switchboard's permission checks, as the service's host seam. */
  host(request: Context): BillingHost {
    return {
      policy: String(this.authorizationService.config.policy),
      assertCanRead: (identifier) => this.assertCanRead(identifier, request),
      resolveCanonicalDocumentId: (identifier) =>
        this.resolveCanonicalDocumentId(identifier, request),
      isListedAdmin: () => this.isListedAdmin(request),
      documentType: async (canonicalId) => {
        const document = await this.clientsOf(request).read.get(canonicalId);
        return document.header.documentType;
      },
    };
  }

  static override getSchema(
    schema: SchemaBuilder<BillingApiSubgraph>,
  ): readonly SubgraphSchemaEntry<BillingApiSubgraph>[] {
    return [
      schema.query("billingWorkspace", {
        description:
          "The caller's billing workspace for a drive, as a JSON BillingResult<Workspace> (billing/protocol.ts).",
        args: { driveId: ph.String({ required: true }) },
        type: ph.String({ required: true }),
        resolve: ({ args, request, subgraph }) =>
          subgraph.billing().workspace(args, request, subgraph.host(request)),
      }),
      schema.mutation("billingCommand", {
        description:
          "Runs a JSON-encoded billing Command for a drive; returns a JSON BillingResult<CommandOutput> (billing/protocol.ts).",
        args: {
          driveId: ph.String({ required: true }),
          command: ph.String({ required: true }),
        },
        type: ph.String({ required: true }),
        resolve: ({ args, request, subgraph }) =>
          subgraph.billing().command(args, request, subgraph.host(request)),
      }),
    ];
  }
}
