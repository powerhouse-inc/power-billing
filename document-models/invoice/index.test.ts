import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import * as documentModelsBarrel from "../index.js";
import * as reactorEntry from "../../reactor/index.js";
import { documentModels as rootDocumentModels } from "../document-models.js";
import { upgradeManifests as rootUpgradeManifests } from "../upgrade-manifests.js";
import {
  Invoice,
  InvoiceV1,
  InvoiceV2,
  invoiceUpgradeManifest,
} from "./index.js";

const PROJECT_ROOT = resolve(import.meta.dirname, "../..");

interface DocumentModelLike {
  documentModel: { global: { id: string } };
  version?: number;
}

function isDocumentModelModule(value: unknown): value is DocumentModelLike {
  return (
    typeof value === "object" &&
    value !== null &&
    "reducer" in value &&
    typeof (value as { reducer?: unknown }).reducer === "function" &&
    "documentModel" in value &&
    typeof (value as { documentModel?: { global?: { id?: unknown } } })
      .documentModel?.global?.id === "string"
  );
}

describe("powerhouse/invoice model loading", () => {
  it("exports powerhouse/invoice v1, v2 and the v1->v2 upgrade manifest from Billing's document-models barrel (Switchboard & Connect worker)", () => {
    const values: unknown[] = Object.values(documentModelsBarrel);
    const models = values.filter(isDocumentModelModule);
    const invoiceVersions = models
      .filter((m) => m.documentModel.global.id === "powerhouse/invoice")
      .map((m) => m.version)
      .sort((a, b) => (a ?? 0) - (b ?? 0));

    expect(invoiceVersions).toEqual([1, 2]);
    expect(Invoice).toBe(InvoiceV2);
    expect(InvoiceV1.version).toBe(1);
    expect(InvoiceV2.version).toBe(2);

    const manifest = documentModelsBarrel.upgradeManifests.find(
      (m) => m.documentType === "powerhouse/invoice",
    );
    expect(manifest).toBe(invoiceUpgradeManifest);
    expect(manifest?.supportedVersions).toEqual([1, 2]);

    const doc = Invoice.utils.createDocument();
    expect(doc.header.documentType).toBe("powerhouse/invoice");
    expect(doc.state.global.status).toBe("DRAFT");
  });

  it("exposes powerhouse/invoice v1, v2 and its upgrade manifest through Connect and reactor entries", () => {
    for (const models of [rootDocumentModels, reactorEntry.documentModels]) {
      const versions = models
        .filter((m) => m.documentModel.global.id === "powerhouse/invoice")
        .map((m) => m.version)
        .sort((a, b) => a - b);
      expect(versions).toEqual([1, 2]);
    }
    for (const manifests of [
      rootUpgradeManifests,
      reactorEntry.upgradeManifests,
    ]) {
      expect(
        manifests.find((m) => m.documentType === "powerhouse/invoice")
          ?.supportedVersions,
      ).toEqual([1, 2]);
    }
  });

  it("keeps ticket 04 guarantees: no external invoice package, externalEnabled false, invoice styles wired, and deny plugin registered", () => {
    const config = JSON.parse(
      readFileSync(resolve(PROJECT_ROOT, "powerhouse.config.json"), "utf8"),
    ) as {
      packages?: Array<{ packageName?: string }>;
      connect?: { packages?: { externalEnabled?: boolean } };
    };

    expect(config.packages).toEqual([]);
    expect(config.connect?.packages?.externalEnabled).toBe(false);

    const connectCss = readFileSync(
      resolve(PROJECT_ROOT, "hosts/connect/style.css"),
      "utf8",
    );
    expect(connectCss).toContain('@import "@powerhousedao/invoice/style.css";');

    const switchboardHostSource = readFileSync(
      resolve(PROJECT_ROOT, "hosts/switchboard/host.js"),
      "utf8",
    );
    expect(switchboardHostSource).toContain(
      '"./hosts/switchboard/plugins/deny-package-subgraphs.js"',
    );
  });
});
