/**
 * 07i review L7: the directory history's operation read against a real
 * in-process reactor (its operation store, gate, filter and cursor), not a
 * fake `getOperations`. No host, no `.ph/`.
 */
import { ReactorBuilder, ReactorClientBuilder } from "@powerhousedao/reactor";
import type { ReactorClientModule } from "@powerhousedao/reactor";
import { driveDocumentModelModule } from "@powerhousedao/shared/document-drive";
import { beforeAll, describe, expect, it } from "vitest";
import { BillingWorkspace } from "../../../document-models/billing-workspace/index.js";
import { documentModels } from "../../../document-models/document-models.js";
import { directoryHistory } from "../directory-history.js";
import {
  createSwitchboardDocuments,
  type BillingDocuments,
  type SwitchboardDocumentsDeps,
} from "../documents.js";

const ADMIN = "0x00000000000000000000000000000000000000a1";
const ALICE = "0x00000000000000000000000000000000000000a2";
const BOB = "0x00000000000000000000000000000000000000a3";
const OPERATOR = "0x00000000000000000000000000000000000000aa";
const at = (minute: number) =>
  `2026-12-16T10:${String(minute).padStart(2, "0")}:00.000Z`;

let module: ReactorClientModule;
let documents: BillingDocuments;
let workspaceId: string;
const pages: unknown[] = [];

beforeAll(async () => {
  module = await new ReactorClientBuilder()
    .withCreateSignaturePolicy("legacy")
    .withReactorBuilder(
      new ReactorBuilder().withDocumentModelSources([
        driveDocumentModelModule,
        ...documentModels,
      ] as never),
    )
    .buildModule();
  const read = {
    get: module.read.get.bind(module.read),
    newDocument: module.read.newDocument.bind(module.read),
    getOperations: (...args: Parameters<typeof module.read.getOperations>) => {
      pages.push(args[3]);
      return module.read.getOperations(...args);
    },
  };
  // Only the reads and writes this test uses; the rest is never called.
  documents = createSwitchboardDocuments({
    clientsOf: () => ({ read, write: module.write }),
  } as unknown as SwitchboardDocumentsDeps);

  const created = await module.write.createEmpty(
    BillingWorkspace.documentModel.global.id,
  );
  await created.readable;
  workspaceId = created.documentId;
  const outcomes = await documents.dispatchWorkspace(
    workspaceId,
    [
      BillingWorkspace.actions.bootstrap({
        appDriveId: "app-1",
        ledgerDriveId: "ledger-1",
        name: "Acme",
        admin: { address: ADMIN, name: "Ada" },
        actor: OPERATOR,
        at: at(0),
      }),
      BillingWorkspace.actions.saveDirectory({
        expectedRevision: 1,
        name: "Acme",
        members: [
          { address: ADMIN, name: "Ada", roles: ["admin"] },
          { address: ALICE, name: "Alice", roles: ["contributor"] },
          { address: BOB, name: "Bob", roles: ["reviewer", "payments"] },
        ],
        active: true,
        actor: ADMIN,
        at: at(1),
      }),
      // Stale: refused by the reducer, stored with its error.
      BillingWorkspace.actions.saveDirectory({
        expectedRevision: 1,
        name: "Stale",
        members: [{ address: ADMIN, name: "Ada", roles: ["admin"] }],
        active: true,
        actor: ADMIN,
        at: at(2),
      }),
      BillingWorkspace.actions.setPolicies({
        expectedRevision: 2,
        separateApproverAndPayer: true,
        adminRoleChangesNeedAnotherAdmin: false,
        actor: ADMIN,
        at: at(3),
      }),
    ],
    {},
  );
  expect(
    outcomes.map((o) => (o.kind === "reducer-error" ? o.message : o.kind)),
  ).toEqual([
    "applied",
    "applied",
    "STALE_REVISION: Access changed since you loaded it. Reload and try again.",
    "applied",
  ]);
}, 60_000);

describe("directory operations from a real reactor (07i L7)", () => {
  it("reads every directory operation in one page, refused ones marked, and replays them to the stored state", async () => {
    pages.length = 0;
    const read = await documents.readDirectoryOperations(workspaceId, {}, 50);
    expect(pages).toEqual([{ cursor: "0", limit: 51 }]);
    expect(read.complete).toBe(true);
    expect(read.operations.map((o) => [o.action.type, o.failed])).toEqual([
      ["BOOTSTRAP", false],
      ["SAVE_DIRECTORY", false],
      ["SAVE_DIRECTORY", true],
      ["SET_POLICIES", false],
    ]);
    // Real operation ids: the entry ids a reshuffle keeps (L4).
    expect(new Set(read.operations.map((o) => o.id)).size).toBe(4);
    expect(read.operations.every((o) => o.id.length > 0)).toBe(true);

    const state = await documents.readWorkspace(workspaceId, {});
    const entries = directoryHistory(read.operations, state);
    expect(
      entries?.map((e) => [e.actor, e.actorName, e.changes.map((c) => c.kind)]),
    ).toEqual([
      [null, "Host operator", ["organizationCreated", "memberAdded"]],
      [ADMIN, "Ada", ["activated", "memberAdded", "memberAdded"]],
      [ADMIN, "Ada", ["policyChanged"]],
    ]);
    expect(entries?.map((e) => e.id)).toEqual(
      read.operations.filter((o) => !o.failed).map((o) => o.id),
    );
  });

  it("stops at the cap on the store's own cursor", async () => {
    pages.length = 0;
    const read = await documents.readDirectoryOperations(workspaceId, {}, 2);
    expect(read.complete).toBe(false);
    expect(read.operations.map((o) => o.action.type)).toEqual([
      "BOOTSTRAP",
      "SAVE_DIRECTORY",
    ]);
    expect(pages).toEqual([{ cursor: "0", limit: 3 }]);
  });
});
