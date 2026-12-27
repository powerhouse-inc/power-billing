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
import { BillingWorkspace } from "../../document-models/billing-workspace/index.js";
import { Invoice } from "../../document-models/invoice/index.js";
import { BillingIndex } from "../../processors/billing-index/index.js";
import {
  repairDispatch,
  type RepairDispatch,
} from "../../processors/billing-index/dispatch.js";
import {
  loadBillingSigner,
  trustedBillingDids,
} from "../../processors/billing-index/signer.js";
import type {
  BillingChangeEvent,
  CommandOutput,
  Workspace,
} from "../../billing/protocol.js";
import { createBillingApi, type BillingHost } from "./api.js";
import { offerAssistant } from "./assistant.js";
import {
  createSwitchboardDocuments,
  type BillingRequest,
  type SwitchboardDocumentsDeps,
} from "./documents.js";
import { createRepairWriter } from "./repair-writer.js";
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
  #reactorUnsubscribes: (() => void)[] = [];
  readonly #invoiceLedgerCache = new Map<string, string>();
  /**
   * The background repair's requests (ADR 0018): host reads, as the sweep
   * reads, and writes through the processor's dispatch. Only `#runSweep`
   * makes one; no caller's request can reach this map.
   */
  readonly #repairClients = new WeakMap<
    BillingRequest,
    ReturnType<SwitchboardDocumentsDeps["clientsOf"]>
  >();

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
        clientsOf: (request) =>
          this.#repairClients.get(request) ??
          this.clientsOf(this.#contexts.get(request)),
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
        canReadDrive: async (appDriveId, addresses) => {
          const canonical = await createCanonicalDocumentIdResolver(
            this.readClient,
          )(appDriveId);
          return Promise.all(
            addresses.map((address) =>
              this.authorizationService.canRead(canonical, address),
            ),
          );
        },
      });
      this.#api = createBillingApi(documents, {
        allowOpenPolicy,
        // Test harness only (BILLING-OPERATOR.md): a shorter age for a step
        // to count as stale. Unset keeps the 10 minute default.
        ...(Number(process.env.BILLING_REPAIR_STALE_MS) > 0
          ? { staleAfterMs: Number(process.env.BILLING_REPAIR_STALE_MS) }
          : {}),
        // The billing signing key K (design 07 A12), loaded once per process.
        loadSigner: () => loadBillingSigner(),
        // The host key's did as BillingIndex recorded it: K must differ (07c
        // SL2). An index without tables is not ready, not a missing K (C12).
        hostKey: () => BillingIndex.hostKey(this.relationalDb),
        // READ rows an earlier billing key granted stay billing-api's (07e).
        // Reuse the host did already read by `hostKey()` when supplied.
        managedGranters: async (hostDid) =>
          (
            await trustedBillingDids({
              hostDid:
                hostDid === undefined
                  ? await BillingIndex.hostKeyDid(this.relationalDb)
                  : (hostDid ?? undefined),
            })
          ).slice(1),
        onUnexpected: (error) => console.error("[billing-api]", error),
      });
    }
    return this.#api;
  }

  /**
   * The reader sweep (design 07 D4, D7; 07e): once at setup, then on a timer.
   * It grants and revokes READ as the host. Once the billing index processor
   * has handed over its dispatch, it also repairs interrupted steps of idle
   * organizations through it (ADR 0018); before that it only reports them.
   */
  override async onSetup(): Promise<void> {
    await super.onSetup();
    offerAssistant((driveId, readers) =>
      this.billing().shared(driveId, readers),
    );
    this.#subscribeReactorChanges();
    this.#runSweep();
    const every =
      Number(process.env.BILLING_READER_SWEEP_MS) || DEFAULT_SWEEP_MS;
    this.#sweepTimer = setInterval(() => this.#runSweep(), every);
    this.#sweepTimer.unref();
  }

  override async onDisconnect(): Promise<void> {
    clearInterval(this.#sweepTimer);
    this.#sweepTimer = undefined;
    for (const unsubscribe of this.#reactorUnsubscribes) {
      unsubscribe();
    }
    this.#reactorUnsubscribes = [];
    this.#invoiceLedgerCache.clear();
    this.#api?.dispose();
    await this.#sweeping;
    await super.onDisconnect();
  }

  /**
   * Watches reactor document events for verified `billing/workspace` and
   * `powerhouse/invoice` changes so sweep repairs, late invoice jobs, and
   * other in-process writes also wake `billingChanged` subscribers (ADR 0023).
   */
  #subscribeReactorChanges(): void {
    const read = this.readClient;
    if (typeof read.subscribe !== "function") return;
    const unsubWorkspace = read.subscribe(
      { type: BillingWorkspace.documentModel.global.id },
      (event) => {
        const api = this.#api;
        if (!api) return;
        for (const doc of event.documents) {
          api.notifyWorkspaceDocument(doc.header.id);
        }
        if (event.context?.childId) {
          api.notifyWorkspaceDocument(event.context.childId);
        }
      },
    );
    const unsubInvoice = read.subscribe(
      { type: Invoice.documentModel.global.id },
      (event) => {
        const api = this.#api;
        if (!api || !api.hasTrackedLedgers()) return;
        const ids = new Set<string>();
        for (const doc of event.documents) ids.add(doc.header.id);
        if (event.context?.childId) ids.add(event.context.childId);
        for (const invoiceId of ids) {
          void this.#notifyInvoiceLedger(invoiceId);
        }
      },
    );
    this.#reactorUnsubscribes.push(unsubWorkspace, unsubInvoice);
  }

  async #notifyInvoiceLedger(invoiceId: string): Promise<void> {
    const api = this.#api;
    if (!api || !api.hasTrackedLedgers()) return;
    const cached = this.#invoiceLedgerCache.get(invoiceId);
    if (cached) {
      api.notifyLedgerDocument(cached);
      return;
    }
    try {
      const page =
        await this.readClient.getIncomingRelationshipEdges(invoiceId);
      const ledgerId = page.results.find(
        (edge) => edge.relationshipType === "child",
      )?.sourceId;
      if (!ledgerId) return;
      if (this.#invoiceLedgerCache.size >= 500) {
        this.#invoiceLedgerCache.clear();
      }
      this.#invoiceLedgerCache.set(invoiceId, ledgerId);
      api.notifyLedgerDocument(ledgerId);
    } catch {
      // Best-effort secondary notification source; never throw into event loop.
    }
  }

  /** One sweep at a time; never throws (setup must not fail on it). */
  #runSweep(): void {
    if (this.#sweeping) return;
    // Inside the chain, so a synchronous throw is caught too (07e review L6).
    this.#sweeping = Promise.resolve()
      .then(() => {
        const dispatch = repairDispatch();
        return this.billing().sweep(
          dispatch ? { repair: this.#repairRequest(dispatch) } : {},
        );
      })
      .then((report) => {
        // Foreign rows, rows under an earlier key and deferred checks are
        // operator health too, every sweep they persist (07e review L3, L4).
        const { repairs, ...totals } = report;
        const { workspaces: _w, documents: _d, ...counts } = totals;
        if (Object.values(counts).some((count) => count > 0)) {
          console.info("[billing-api] reader sweep", totals);
        }
        // What was due and what was repaired, per workspace (ADR 0018).
        for (const workspace of repairs) {
          console.info("[billing-api] repair", workspace);
        }
      })
      .catch((error: unknown) => console.error("[billing-api]", error))
      .finally(() => {
        this.#sweeping = undefined;
      });
  }

  /** A request for one sweep's repair writes, through `dispatch` (ADR 0018). */
  #repairRequest(dispatch: RepairDispatch): BillingRequest {
    const request: BillingRequest = {};
    this.#repairClients.set(request, {
      read: this.clientsOf(undefined).read,
      write: createRepairWriter({
        dispatch,
        jobStatus: (jobId) => this.readClient.getJobStatus(jobId),
      }),
    });
    return request;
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
        const document = await this.clientsOf(request).read.get(canonicalId, {
          scopes: ["document"],
        });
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

  /** `billingChanged`: data-free live change stream for members and former members. */
  subscribeChanged(
    driveId: string,
    request: Context,
  ): Promise<AsyncIterable<BillingChangeEvent>> {
    this.#contexts.set(request, request);
    return this.billing().subscribe({ driveId }, request, this.host(request));
  }

  static override getSchema(
    schema: SchemaBuilder<BillingApiSubgraph>,
  ): readonly SubgraphSchemaEntry<BillingApiSubgraph>[] {
    return billingSchemaEntries(schema);
  }
}
