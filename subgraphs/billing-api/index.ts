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
import { BillingIndex } from "../../processors/billing-index/index.js";
import { loadBillingSigner } from "../../processors/billing-index/signer.js";
import { createBillingApi, type BillingHost } from "./api.js";
import {
  createSwitchboardDocuments,
  type BillingRequest,
} from "./documents.js";

type BillingApi = ReturnType<typeof createBillingApi>;

export class BillingApiSubgraph extends Subgraph {
  static override readonly subgraphName = "billing-api";

  #api: BillingApi | undefined;
  readonly #contexts = new WeakMap<BillingRequest, Context>();

  /** The service, opened on first use (relationalDb is assigned by the host). */
  billing(): BillingApi {
    if (!this.#api) {
      // Development only: accept a Switchboard running the OPEN policy.
      const allowOpenPolicy =
        process.env.BILLING_API_ALLOW_OPEN_POLICY === "true";
      const documents = createSwitchboardDocuments({
        relationalDb: this.relationalDb,
        getPermissionService: () => this.documentPermissionService,
        // The host's own reads: workspace lookups run outside any caller's view.
        hostRead: () => this.readClient,
        clientsOf: (request) => this.clientsOf(this.#contexts.get(request)),
        requireProtection: !allowOpenPolicy,
      });
      this.#api = createBillingApi(documents, this.relationalDb, {
        allowOpenPolicy,
        // The billing signing key K (design 07 A12), loaded once per process.
        loadSigner: () => loadBillingSigner(),
        // The host key's did as BillingIndex recorded it: K must differ (07c SL2).
        hostKeyDid: () => BillingIndex.hostKeyDid(this.relationalDb),
        onUnexpected: (error) => console.error("[billing-api]", error),
      });
    }
    return this.#api;
  }

  /** Switchboard's permission checks, as the service's host seam. */
  host(request: Context): BillingHost {
    return {
      policy: String(this.authorizationService.config.policy),
      hasPermissionService: this.documentPermissionService !== undefined,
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
        resolve: ({ args, request, subgraph }) => {
          subgraph.#contexts.set(request, request);
          return subgraph
            .billing()
            .workspace(args, request, subgraph.host(request));
        },
      }),
      schema.mutation("billingCommand", {
        description:
          "Runs a JSON-encoded billing Command for a drive; returns a JSON BillingResult<CommandOutput> (billing/protocol.ts).",
        args: {
          driveId: ph.String({ required: true }),
          command: ph.String({ required: true }),
        },
        type: ph.String({ required: true }),
        resolve: ({ args, request, subgraph }) => {
          subgraph.#contexts.set(request, request);
          return subgraph
            .billing()
            .command(args, request, subgraph.host(request));
        },
      }),
    ];
  }
}
