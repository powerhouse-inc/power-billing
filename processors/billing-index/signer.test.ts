import {
  MemoryKeyStorage,
  RenownCryptoBuilder,
  type JwkKeyPair,
} from "@renown/sdk/node";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  BILLING_SIGNER_ENV,
  BillingSignerError,
  billingKeyRotation,
  createBillingSignerLoader,
  loadBillingSigner,
  trustedBillingDids,
} from "./signer.js";

async function newKey(): Promise<{ keyPair: JwkKeyPair; did: string }> {
  const storage = new MemoryKeyStorage();
  const crypto = await new RenownCryptoBuilder()
    .withKeyPairStorage(storage)
    .build();
  const keyPair = await storage.loadKeyPair();
  if (!keyPair) throw new Error("no key pair generated");
  return { keyPair, did: crypto.did };
}

const VARS = [
  BILLING_SIGNER_ENV,
  "BILLING_SIGNER_KEYPAIR",
  "BILLING_SIGNER_PREVIOUS_DIDS",
  "BILLING_SIGNER_REINSTATE",
  "PH_RENOWN_PRIVATE_KEY",
] as const;
const saved = Object.fromEntries(VARS.map((name) => [name, process.env[name]]));

/** Sets exactly these signer variables for the test; afterEach restores them. */
function useEnv(values: Partial<Record<(typeof VARS)[number], string>>) {
  for (const name of VARS) {
    const value = values[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

afterEach(() => {
  for (const name of VARS) {
    const value = saved[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

const tempDir = () => mkdtempSync(path.join(tmpdir(), "billing-signer-"));

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "OK";
  } catch (error) {
    return error instanceof BillingSignerError ? error.code : "OTHER";
  }
}

describe("billing signer loader", () => {
  it("prefers BILLING_SIGNER_PRIVATE_KEY over the key file", async () => {
    const cwd = tempDir();
    const fileKey = await newKey();
    const envKey = await newKey();
    mkdirSync(path.join(cwd, ".billing"));
    writeFileSync(
      path.join(cwd, ".billing/signer-keypair.json"),
      JSON.stringify({ keyPair: fileKey.keyPair }),
    );
    useEnv({ [BILLING_SIGNER_ENV]: JSON.stringify(envKey.keyPair) });
    const loader = createBillingSignerLoader(cwd);
    const { did, signer } = await loader.load();
    expect(did).toBe(envKey.did);
    expect(signer.app).toEqual({ key: envKey.did, name: "billing-api" });
  });

  it("reads the key file at BILLING_SIGNER_KEYPAIR", async () => {
    const cwd = tempDir();
    const fileKey = await newKey();
    writeFileSync(
      path.join(cwd, "k.json"),
      JSON.stringify({ keyPair: fileKey.keyPair }),
      { mode: 0o600 },
    );
    useEnv({ BILLING_SIGNER_KEYPAIR: "k.json" });
    const loader = createBillingSignerLoader(cwd);
    expect((await loader.load()).did).toBe(fileKey.did);
  });

  it("ignores PH_RENOWN_PRIVATE_KEY, the host key", async () => {
    const cwd = tempDir();
    const hostKey = await newKey();
    useEnv({ PH_RENOWN_PRIVATE_KEY: JSON.stringify(hostKey.keyPair) });
    const loader = createBillingSignerLoader(cwd);
    expect(await codeOf(loader.load())).toBe("SIGNER_MISSING");
  });

  it("never creates a key: without one it fails closed and writes nothing", async () => {
    const cwd = tempDir();
    useEnv({});
    const loader = createBillingSignerLoader(cwd);
    expect(await codeOf(loader.load())).toBe("SIGNER_MISSING");
    expect(await codeOf(loader.trustedDids())).toBe("SIGNER_MISSING");
    expect(existsSync(path.join(cwd, ".billing/signer-keypair.json"))).toBe(
      false,
    );
  });

  it("loads the key once and reuses it", async () => {
    const cwd = tempDir();
    const key = await newKey();
    useEnv({ [BILLING_SIGNER_ENV]: JSON.stringify(key.keyPair) });
    const loader = createBillingSignerLoader(cwd);
    const first = await loader.load();
    process.env[BILLING_SIGNER_ENV] = JSON.stringify((await newKey()).keyPair);
    const second = await loader.load();
    expect(second).toBe(first);
    expect(second.did).toBe(key.did);
  });

  it("refuses a key equal to the host key", async () => {
    const cwd = tempDir();
    const key = await newKey();
    useEnv({ [BILLING_SIGNER_ENV]: JSON.stringify(key.keyPair) });
    const loader = createBillingSignerLoader(cwd);
    expect(await codeOf(loader.load({ hostDid: key.did }))).toBe(
      "SIGNER_IS_HOST_KEY",
    );
    expect(await codeOf(loader.trustedDids({ hostDid: key.did }))).toBe(
      "SIGNER_IS_HOST_KEY",
    );
    // A different host key is fine.
    expect(await codeOf(loader.load({ hostDid: "did:key:zOther" }))).toBe("OK");
  });

  it("refuses the same value as PH_RENOWN_PRIVATE_KEY", async () => {
    const key = JSON.stringify((await newKey()).keyPair);
    useEnv({ [BILLING_SIGNER_ENV]: key, PH_RENOWN_PRIVATE_KEY: key });
    const loader = createBillingSignerLoader(tempDir());
    expect(await codeOf(loader.load())).toBe("SIGNER_IS_HOST_KEY");
  });

  it("refuses a key file under .ph/", async () => {
    useEnv({ BILLING_SIGNER_KEYPAIR: ".ph/.keypair.json" });
    const loader = createBillingSignerLoader(tempDir());
    expect(await codeOf(loader.load())).toBe("SIGNER_PATH_UNSAFE");
  });

  it("reports an unreadable key without echoing it", async () => {
    const secret = '{"privateKey":"TOP-SECRET-VALUE"}';
    useEnv({ [BILLING_SIGNER_ENV]: secret });
    const loader = createBillingSignerLoader(tempDir());
    const error = await loader.load().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BillingSignerError);
    expect((error as BillingSignerError).code).toBe("SIGNER_INVALID");
    expect(String((error as Error).message)).not.toContain("TOP-SECRET");
    expect((error as Error).cause).toBeUndefined();
  });

  it("trusts K plus the previous dids for rotation", async () => {
    const key = await newKey();
    useEnv({
      [BILLING_SIGNER_ENV]: JSON.stringify(key.keyPair),
      BILLING_SIGNER_PREVIOUS_DIDS: ` did:key:zOld1, junk ,did:key:zOld2,,${key.did}, did:key:zHost`,
    });
    const loader = createBillingSignerLoader(tempDir());
    expect(await loader.trustedDids({ hostDid: "did:key:zHost" })).toEqual([
      key.did,
      "did:key:zOld1",
      "did:key:zOld2",
    ]);
  });

  it("reads each previous key's cutoff, and a reinstatement, from the operator's configuration (ADR 0019)", async () => {
    const key = await newKey();
    useEnv({
      [BILLING_SIGNER_ENV]: JSON.stringify(key.keyPair),
      BILLING_SIGNER_PREVIOUS_DIDS: ` did:key:zOld1@120, did:key:zOld2 ,did:key:zOld3@-4,did:key:zOld4@1.5,did:key:zOld1@90,did:key:zOld5@99999999999999999999`,
      BILLING_SIGNER_REINSTATE: " did:key:zBack@900 ",
    });
    const loader = createBillingSignerLoader(tempDir());
    // The dids only, for billing-api's comparison.
    expect(await loader.trustedDids()).toEqual([
      key.did,
      "did:key:zOld1",
      "did:key:zOld2",
      "did:key:zOld3",
      "did:key:zOld4",
      "did:key:zOld5",
    ]);
    // A did listed twice keeps the lower cutoff; a malformed one has none,
    // so that key anchors nothing.
    expect(loader.keyRotation()).toEqual({
      cutoffs: { "did:key:zOld1": 90 },
      reinstate: { did: "did:key:zBack", from: 900 },
    });
    for (const reinstate of ["did:key:zBack", "zBack@3", "did:key:zBack@x"]) {
      process.env.BILLING_SIGNER_REINSTATE = reinstate;
      expect(billingKeyRotation().reinstate).toBeUndefined();
    }
    useEnv({});
    expect(billingKeyRotation()).toEqual({ cutoffs: {} });
  });

  it("refuses a key file its group or others can read (07c SL4)", async () => {
    const cwd = tempDir();
    const file = path.join(cwd, "k.json");
    writeFileSync(file, JSON.stringify({ keyPair: (await newKey()).keyPair }));
    chmodSync(file, 0o640);
    useEnv({ BILLING_SIGNER_KEYPAIR: "k.json" });
    expect(await codeOf(createBillingSignerLoader(cwd).load())).toBe(
      "SIGNER_FILE_MODE",
    );
    chmodSync(file, 0o600);
    expect(await codeOf(createBillingSignerLoader(cwd).load())).toBe("OK");
  });

  it("answers SIGNER_MISSING for a missing key file without creating its folder", async () => {
    const cwd = tempDir();
    useEnv({});
    expect(await codeOf(createBillingSignerLoader(cwd).load())).toBe(
      "SIGNER_MISSING",
    );
    expect(existsSync(path.join(cwd, ".billing"))).toBe(false);
  });

  it("reports SIGNER_INVALID for a key file holding no key pair", async () => {
    const cwd = tempDir();
    writeFileSync(path.join(cwd, "k.json"), "null", { mode: 0o600 });
    useEnv({ BILLING_SIGNER_KEYPAIR: "k.json" });
    expect(await codeOf(createBillingSignerLoader(cwd).load())).toBe(
      "SIGNER_INVALID",
    );
  });

  it("refuses a key pair whose public half doesn't match its private half (07c SL3)", async () => {
    const one = await newKey();
    const two = await newKey();
    useEnv({
      [BILLING_SIGNER_ENV]: JSON.stringify({
        publicKey: one.keyPair.publicKey,
        privateKey: two.keyPair.privateKey,
      }),
    });
    expect(await codeOf(createBillingSignerLoader(tempDir()).load())).toBe(
      "SIGNER_INVALID",
    );
  });

  it("reports a key pair that is not P-256 without echoing it", async () => {
    useEnv({
      [BILLING_SIGNER_ENV]: JSON.stringify({
        publicKey: { kty: "oct", k: "TOP-SECRET" },
        privateKey: { kty: "oct", k: "TOP-SECRET" },
      }),
    });
    const error = await createBillingSignerLoader(tempDir())
      .load()
      .catch((e: unknown) => e);
    expect((error as BillingSignerError).code).toBe("SIGNER_INVALID");
    expect(String((error as Error).message)).not.toContain("TOP-SECRET");
  });

  it("loads the process key once for billing-api and the index", async () => {
    const key = await newKey();
    useEnv({ [BILLING_SIGNER_ENV]: JSON.stringify(key.keyPair) });
    expect((await loadBillingSigner()).did).toBe(key.did);
    expect(await trustedBillingDids({ hostDid: "did:key:zHost" })).toEqual([
      key.did,
    ]);
  });
});
