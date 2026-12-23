// @ts-check
// Billing keeps the imported @powerhousedao/invoice package for its document
// model (powerhouse/invoice v1 + v2, with the upgrade) and its editor, but it
// must NOT serve that package's stock `invoice-addon` subgraph. That subgraph
// exposes three mutations that don't check the invoice or Billing's roles:
//
//   Invoice_uploadInvoicePdfChunk         PDF chunks -> external AI extraction
//   Invoice_createRequestFinancePayment   Request Finance (provider API key)
//   Invoice_processGnosisPayment          Safe proposal (signer private key)
//
// Switchboard registers the subgraphs of every package in
// powerhouse.config.json `packages`, with no per-package opt-out. This plugin
// closes that path:
//
//   1. at onSubgraphsRegistering (after the initial package load, before the
//      router is first published) it unregisters every subgraph of the denied
//      packages, including their HTTP routes;
//   2. it filters denied packages and denied subgraph names out of every
//      later package (re)load, such as a config-file change or a runtime
//      install;
//   3. it then checks that no denied subgraph is still registered and fails
//      the start when one is (fail closed), and also fails when the Switchboard
//      internals it relies on are missing.
//
// Billing's own payment and submission commands live in the guarded
// `billing-api` subgraph. The hook runs wherever this host file runs: `ph run
// switchboard`, `ph vetra`, and the cli and desktop compounds. The Docker image
// and the classic `ph switchboard` command do not read host files, so they do
// not get this guard. See BILLING-OPERATOR.md.

/** Packages none of whose subgraphs Billing serves. */
export const DEFAULT_DENIED_PACKAGES = Object.freeze([
  "@powerhousedao/invoice",
]);
/** Subgraph names Billing never serves, from any package. */
export const DEFAULT_DENIED_SUBGRAPHS = Object.freeze(["invoice-addon"]);

const WRAPPED = Symbol.for("billing.denyPackageSubgraphs.wrapped");

/**
 * The part of reactor-api's GraphQLManager this plugin uses.
 * @typedef {object} GraphqlManagerLike
 * @property {(packaged: Map<string, unknown[]>, ...rest: unknown[]) => Promise<unknown>} applyPackageSubgraphs
 * @property {(packageName: string) => Promise<unknown>} unregisterPackage
 * @property {(name: string) => unknown} getSubgraphByName
 * @property {Map<unknown, Set<unknown>> | undefined} [packageSubgraphs]
 */

/**
 * The context fields this plugin reads.
 * @typedef {object} DenyContext
 * @property {GraphqlManagerLike} graphqlManager
 * @property {{ info: (message: string, ...args: unknown[]) => void }} [logger]
 */

/**
 * @typedef {object} DenyConfig
 * @property {readonly string[]} [packages] Packages whose subgraphs are denied.
 * @property {readonly string[]} [subgraphs] Subgraph names denied from any package.
 */

/**
 * The subgraph name a subgraph class registers under.
 * @param {unknown} subgraphClass
 * @returns {string | undefined}
 */
function subgraphNameOf(subgraphClass) {
  if (typeof subgraphClass !== "function") return undefined;
  const declared = /** @type {{ subgraphName?: unknown }} */ (subgraphClass)
    .subgraphName;
  return typeof declared === "string" ? declared : undefined;
}

/**
 * A copy of a package -> subgraph classes map without the denied packages and
 * without classes whose subgraph name is denied.
 * @param {unknown} packaged
 * @param {ReadonlySet<string>} deniedPackages
 * @param {ReadonlySet<string>} deniedSubgraphs
 * @returns {Map<string, unknown[]>}
 */
export function withoutDeniedSubgraphs(
  packaged,
  deniedPackages,
  deniedSubgraphs,
) {
  if (!(packaged instanceof Map)) {
    throw new Error(
      "deny-package-subgraphs: package subgraphs arrived in an unknown shape; refusing to register them",
    );
  }
  /** @type {Map<string, unknown[]>} */
  const kept = new Map();
  for (const [packageName, classes] of packaged) {
    if (deniedPackages.has(packageName)) continue;
    const list = Array.isArray(classes) ? classes : [];
    kept.set(
      packageName,
      list.filter((cls) => {
        const name = subgraphNameOf(cls);
        return name === undefined || !deniedSubgraphs.has(name);
      }),
    );
  }
  return kept;
}

/**
 * Remove the denied subgraphs from a running GraphQL manager, keep them out
 * of later reloads, and verify none is left. Throws when one is still served
 * or when the manager lacks a method this relies on.
 * @param {GraphqlManagerLike} graphqlManager
 * @param {DenyConfig} [config]
 * @returns {Promise<{ packages: string[]; subgraphs: string[] }>}
 */
export async function denyPackageSubgraphs(graphqlManager, config = {}) {
  const packages = [...(config.packages ?? DEFAULT_DENIED_PACKAGES)];
  const subgraphs = [...(config.subgraphs ?? DEFAULT_DENIED_SUBGRAPHS)];
  const deniedPackages = new Set(packages);
  const deniedSubgraphs = new Set(subgraphs);

  for (const method of [
    "applyPackageSubgraphs",
    "unregisterPackage",
    "getSubgraphByName",
  ]) {
    if (
      typeof (
        /** @type {Record<string, unknown>} */ (graphqlManager)[method]
      ) !== "function"
    ) {
      throw new Error(
        `deny-package-subgraphs: GraphQL manager has no ${method}(); cannot keep ${subgraphs.join(", ")} unreachable, refusing to start`,
      );
    }
  }

  const manager = /** @type {GraphqlManagerLike & { [WRAPPED]?: boolean }} */ (
    graphqlManager
  );
  if (!manager[WRAPPED]) {
    const apply = manager.applyPackageSubgraphs.bind(manager);
    manager.applyPackageSubgraphs = (packaged, ...rest) =>
      apply(
        withoutDeniedSubgraphs(packaged, deniedPackages, deniedSubgraphs),
        ...rest,
      );
    manager[WRAPPED] = true;
  }

  for (const packageName of packages)
    await manager.unregisterPackage(packageName);

  const leftovers = [
    ...subgraphs.filter((name) => manager.getSubgraphByName(name)),
    ...packages.filter(
      (packageName) =>
        (manager.packageSubgraphs?.get(packageName)?.size ?? 0) > 0,
    ),
  ];
  if (leftovers.length > 0) {
    throw new Error(
      `deny-package-subgraphs: still registered after removal: ${leftovers.join(", ")}; refusing to start`,
    );
  }
  return { packages, subgraphs };
}

/**
 * @param {DenyConfig} [config]
 * @returns {import("@powerhousedao/host-core").HostPlugin<{ onSubgraphsRegistering: (ctx: DenyContext) => Promise<void> }>}
 */
export function createDenyPackageSubgraphsPlugin(config = {}) {
  return {
    name: "billing-deny-package-subgraphs",
    appliesTo: "switchboard",
    hooks: {
      onSubgraphsRegistering: async (ctx) => {
        const denied = await denyPackageSubgraphs(ctx.graphqlManager, config);
        ctx.logger?.info(
          `Billing: not serving subgraphs of ${denied.packages.join(", ")} or named ${denied.subgraphs.join(", ")}`,
        );
      },
    },
  };
}

/** @param {DenyConfig | undefined} config */
export default (config) => createDenyPackageSubgraphsPlugin(config ?? {});
