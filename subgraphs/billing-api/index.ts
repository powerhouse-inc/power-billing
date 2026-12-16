/**
 * The billing-api subgraph: typed `billingWorkspace` and one mutation per
 * command (./resolvers.ts, ./schema.ts; contract in billing/protocol.ts).
 * Authorization, lifecycle and storage live in ./api.ts; this class only
 * adapts Switchboard's request context and permission checks to it.
 */
import {
  createCanonicalDocumentIdResolver,
  Subgraph,
  type Context,
  type SchemaBuilder,
  type SubgraphArgs,
  type SubgraphSchemaEntry,
} from "@powerhousedao/reactor-api";
import { BillingIndex } from "../../processors/billing-index/index.js";
import {
  loadBillingSigner,
  trustedBillingDids,
} from "../../processors/billing-index/signer.js";
import type { CommandOutput, Workspace } from "../../billing/protocol.js";
import { createBillingApi, type BillingHost } from "./api.js";
import {
  createSwitchboardDocuments,
  type BillingRequest,
} from "./documents.js";
import {
  billingSchemaEntries,
  type BillingResolverTarget,
} from "./resolvers.js";

type BillingApi = ReturnType<typeof createBillingApi>;

/** How often the reader sweep runs after setup (07e); BILLING_READER_SWEEP_MS overrides. */
const DEFAULT_SWEEP_MS = 5 * 60_000;

export class BillingApiSubgraph
  extends Subgraph
  implements BillingResolverTarget<Context>
{
  static override readonly subgraphName = "billing-api";

  #api: BillingApi | undefined;
  readonly #contexts = new WeakMap<BillingRequest, Context>();
  /**
   * The host's attachment clients by subject (reactor-api index.d.mts:1157,
   * :1580; AttachmentClientProvider.forSubject index.mjs:11253-11255). Only
   * the evidence check of repair uses it, with a `memberSubject` (07f M2).
   */
  readonly #attachmentProvider: SubgraphArgs["attachments"];

  constructor(args: SubgraphArgs) {
    super(args);
    this.#attachmentProvider = args.attachments;
  }
  #sweepTimer: ReturnType<typeof setInterval> | undefined;
  #sweeping: Promise<void> | undefined;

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
        // As the request's caller. A request no resolver registered fails
        // loudly rather than read as whatever it carries (07f review M2).
        attachmentsFor: (request) => {
          const context = this.#contexts.get(request);
          if (!context) {
            throw new Error("billing-api: attachments for an unknown request");
          }
          return this.attachmentsFor(context);
        },
        // Repair, as a stale claim's contributor: the subject is built only
        // by memberSubject (documents.ts), an address with no app key.
        attachmentsForSubject: (subject) => {
          if (!this.#attachmentProvider) {
            throw new Error(
              "This host provides no attachment client to subgraphs",
            );
          }
          return this.#attachmentProvider.forSubject({
            address: subject.address,
          });
        },
        // The host key and K, by did and by K's Renown address. Without K
        // loaded the check fails closed. The host's own Renown address is
        // not exposed to subgraphs (only to processors, reactor-api
        // index.mjs:12749-12757); members are wallet addresses, never dids.
        refusedSubjects: async () => {
          const billing = await loadBillingSigner();
          return [
            await BillingIndex.hostKeyDid(this.relationalDb),
            billing.did,
            billing.signer.user?.address,
          ];
        },
        requireProtection: !allowOpenPolicy,
        // Host READ on invoices follows the app drive's READ (14 L6): the
        // host's own decision, with the id resolved the sanctioned way.
        canReadDrive: async (appDriveId, address) =>
          this.authorizationService.canRead(
            await createCanonicalDocumentIdResolver(this.readClient)(
              appDriveId,
            ),
            address,
          ),
      });
      this.#api = createBillingApi(documents, {
        allowOpenPolicy,
        // The billing signing key K (design 07 A12), loaded once per process.
        loadSigner: () => loadBillingSigner(),
        // The host key's did as BillingIndex recorded it: K must differ (07c
        // SL2). An index without tables is not ready, not a missing K (C12).
        hostKey: () => BillingIndex.hostKey(this.relationalDb),
        // READ rows an earlier billing key granted stay billing-api's (07e).
        managedGranters: async () =>
          (
            await trustedBillingDids({
              hostDid: await BillingIndex.hostKeyDid(this.relationalDb),
            })
          ).slice(1),
        onUnexpected: (error) => console.error("[billing-api]", error),
      });
    }
    return this.#api;
  }

  /**
   * The reader sweep (design 07 D4, D7; 07e): once at setup, then on a timer.
   * Setup may write host permission rows but no documents, so the sweep only
   * grants and revokes READ and flags records for the next command to repair.
   */
  override async onSetup(): Promise<void> {
    await super.onSetup();
    this.#runSweep();
    const every =
      Number(process.env.BILLING_READER_SWEEP_MS) || DEFAULT_SWEEP_MS;
    this.#sweepTimer = setInterval(() => this.#runSweep(), every);
    this.#sweepTimer.unref();
  }

  override async onDisconnect(): Promise<void> {
    clearInterval(this.#sweepTimer);
    this.#sweepTimer = undefined;
    await this.#sweeping;
    await super.onDisconnect();
  }

  /** One sweep at a time; never throws (setup must not fail on it). */
  #runSweep(): void {
    if (this.#sweeping) return;
    // Inside the chain, so a synchronous throw is caught too (07e review L6).
    this.#sweeping = Promise.resolve()
      .then(() => this.billing().sweep())
      .then((report) => {
        // Foreign rows, rows under an earlier key and deferred checks are
        // operator health too, every sweep they persist (07e review L3, L4).
        const { workspaces: _w, documents: _d, ...counts } = report;
        if (Object.values(counts).some((count) => count > 0)) {
          console.info("[billing-api] reader sweep", report);
        }
      })
      .catch((error: unknown) => console.error("[billing-api]", error))
      .finally(() => {
        this.#sweeping = undefined;
      });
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

  /** `billingWorkspace`: throws a GraphQLError on failure (./errors.ts). */
  resolveWorkspace(driveId: string, request: Context): Promise<Workspace> {
    this.#contexts.set(request, request);
    return this.billing().workspace({ driveId }, request, this.host(request));
  }

  /** A `billing<Command>` mutation, as `{ type, ...input }`. */
  resolveCommand(
    driveId: string,
    command: unknown,
    request: Context,
  ): Promise<CommandOutput> {
    this.#contexts.set(request, request);
    return this.billing().command(
      { driveId, command },
      request,
      this.host(request),
    );
  }

  static override getSchema(
    schema: SchemaBuilder<BillingApiSubgraph>,
  ): readonly SubgraphSchemaEntry<BillingApiSubgraph>[] {
    return billingSchemaEntries(schema);
  }
}
