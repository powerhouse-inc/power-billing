// @ts-check
import { describe, expect, it } from "vitest";
import pluginFactory, {
  denyPackageSubgraphs,
  withoutDeniedSubgraphs,
} from "./deny-package-subgraphs.js";

class InvoiceAddon {
  static subgraphName = "invoice-addon";
}
class BillingApi {
  static subgraphName = "billing-api";
}
class SomethingElse {
  static subgraphName = "something-else";
}

/**
 * A stand-in for reactor-api's GraphQLManager that keeps the registered
 * subgraphs by package, like the real one.
 * @param {Map<string, unknown[]>} initial
 */
function fakeManager(initial) {
  /** @type {Map<unknown, Set<{ name: string }>>} */
  const packageSubgraphs = new Map();
  /** @type {unknown[][]} */
  const applied = [];
  const manager = {
    packageSubgraphs,
    applied,
    /** @param {Map<string, unknown[]>} packaged */
    async applyPackageSubgraphs(packaged) {
      applied.push([...packaged.keys()]);
      packageSubgraphs.clear();
      for (const [pkg, classes] of packaged) {
        packageSubgraphs.set(
          pkg,
          new Set(
            classes.map((cls) => ({
              name: /** @type {{ subgraphName: string }} */ (cls).subgraphName,
            })),
          ),
        );
      }
    },
    /** @param {string} pkg */
    async unregisterPackage(pkg) {
      packageSubgraphs.delete(pkg);
    },
    /** @param {string} name */
    getSubgraphByName(name) {
      for (const set of packageSubgraphs.values())
        for (const s of set) if (s.name === name) return s;
      return undefined;
    },
  };
  void manager.applyPackageSubgraphs(initial);
  applied.length = 0;
  return manager;
}

describe("deny-package-subgraphs", () => {
  it("removes the stock invoice-addon loaded at boot and keeps billing-api", async () => {
    const manager = fakeManager(
      new Map([
        ["@powerhousedao/invoice", [InvoiceAddon]],
        ["/project", [BillingApi]],
      ]),
    );
    await denyPackageSubgraphs(manager);
    expect(manager.getSubgraphByName("invoice-addon")).toBeUndefined();
    expect(manager.getSubgraphByName("billing-api")).toBeDefined();
  });

  it("keeps the denied package out of a later reload", async () => {
    const manager = fakeManager(new Map([["/project", [BillingApi]]]));
    await denyPackageSubgraphs(manager);
    await manager.applyPackageSubgraphs(
      new Map([
        ["@powerhousedao/invoice", [InvoiceAddon]],
        ["/project", [BillingApi]],
      ]),
    );
    expect(manager.applied).toEqual([["/project"]]);
    expect(manager.getSubgraphByName("invoice-addon")).toBeUndefined();
  });

  it("drops a denied subgraph name shipped by another package", async () => {
    const manager = fakeManager(new Map());
    await denyPackageSubgraphs(manager);
    await manager.applyPackageSubgraphs(
      new Map([["@someone/fork", [InvoiceAddon, SomethingElse]]]),
    );
    expect(manager.getSubgraphByName("invoice-addon")).toBeUndefined();
    expect(manager.getSubgraphByName("something-else")).toBeDefined();
  });

  it("wraps the manager once when it runs twice", async () => {
    const manager = fakeManager(new Map());
    const original = manager.applyPackageSubgraphs;
    await denyPackageSubgraphs(manager);
    const wrapped = manager.applyPackageSubgraphs;
    await denyPackageSubgraphs(manager);
    expect(wrapped).not.toBe(original);
    expect(manager.applyPackageSubgraphs).toBe(wrapped);
  });

  it("fails closed when a denied subgraph survives removal", async () => {
    const manager = fakeManager(new Map([["@someone/fork", [InvoiceAddon]]]));
    await expect(denyPackageSubgraphs(manager)).rejects.toThrow(
      /still registered after removal: invoice-addon/,
    );
  });

  it("fails closed when the manager lacks a method it relies on", async () => {
    const broken = /** @type {any} */ ({
      applyPackageSubgraphs: async () => {},
      getSubgraphByName: () => undefined,
    });
    await expect(denyPackageSubgraphs(broken)).rejects.toThrow(
      /unregisterPackage/,
    );
  });

  it("refuses package subgraphs in an unknown shape", () => {
    expect(() => withoutDeniedSubgraphs({}, new Set(), new Set())).toThrow(
      /unknown shape/,
    );
  });

  it("is a switchboard plugin that runs at onSubgraphsRegistering", async () => {
    const plugin = pluginFactory(undefined);
    expect(plugin.appliesTo).toBe("switchboard");
    const manager = fakeManager(
      new Map([["@powerhousedao/invoice", [InvoiceAddon]]]),
    );
    /** @type {string[]} */
    const logs = [];
    await plugin.hooks?.onSubgraphsRegistering?.({
      graphqlManager: manager,
      logger: { info: (m) => logs.push(m) },
    });
    expect(manager.getSubgraphByName("invoice-addon")).toBeUndefined();
    expect(logs[0]).toMatch(/not serving subgraphs of @powerhousedao\/invoice/);
  });
});
