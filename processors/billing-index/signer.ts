/**
 * The billing signing key K (design 07 A12): a Renown did:key keypair that
 * only billing-api signs with, separate from the Switchboard host key.
 * billing-api signs BOOTSTRAP, RETIRE_WORKSPACE and REANCHOR_WORKSPACE with
 * it; BillingIndex trusts only operations signed by it, and by earlier keys
 * up to their cutoff (ADR 0019).
 *
 * Server only. Never import this file from Connect, editors or a browser
 * bundle: it reads the key from the environment or the file system.
 *
 * The key is never created here. Without one, billing-api answers
 * UNAVAILABLE and the index indexes nothing. Create it with
 * `node scripts/billing-signer-key.mjs`. Errors never carry the key or the
 * parser's message (which can echo the key).
 */
import { verifyActionSignature } from "@powerhousedao/reactor";
import {
  NodeKeyStorage,
  RenownCryptoBuilder,
  RenownCryptoSigner,
} from "@renown/sdk/node";
import {
  actionSignerIdentity,
  actionSigningTarget,
  type Action,
} from "document-model";
import { existsSync, statSync } from "node:fs";
import path from "node:path";

/** JSON key pair; it wins over the key file. */
export const BILLING_SIGNER_ENV = "BILLING_SIGNER_PRIVATE_KEY";
/** Key file path, relative to the working directory. */
export const BILLING_SIGNER_PATH_ENV = "BILLING_SIGNER_KEYPAIR";
/**
 * Comma-separated dids of earlier billing keys. The index trusts them only
 * for what they anchored before they stopped being current (ADR 0019).
 */
export const BILLING_SIGNER_PREVIOUS_ENV = "BILLING_SIGNER_PREVIOUS_DIDS";
export const DEFAULT_BILLING_SIGNER_PATH = ".billing/signer-keypair.json";
const HOST_KEY_ENV = "PH_RENOWN_PRIVATE_KEY";
const APP_NAME = "billing-api";

export type BillingSignerErrorCode =
  | "SIGNER_MISSING"
  | "SIGNER_INVALID"
  | "SIGNER_IS_HOST_KEY"
  | "SIGNER_PATH_UNSAFE"
  | "SIGNER_FILE_MODE";

/** Why K is unavailable. The message never contains key material. */
export class BillingSignerError extends Error {
  readonly code: BillingSignerErrorCode;
  constructor(code: BillingSignerErrorCode, message: string) {
    super(message);
    this.name = "BillingSignerError";
    this.code = code;
  }
}

export type BillingSigner = {
  readonly signer: RenownCryptoSigner;
  readonly did: string;
};

export type LoadOptions = {
  /** The Switchboard host key's did; K must differ from it. */
  hostDid?: string | null;
};

export type BillingSignerLoader = {
  load(options?: LoadOptions): Promise<BillingSigner>;
  /** K's did followed by BILLING_SIGNER_PREVIOUS_DIDS, without the host did. */
  trustedDids(options?: LoadOptions): Promise<string[]>;
};

/**
 * A loader over `process.env` and a working directory; memoizes K once
 * loaded. (NodeKeyStorage reads `process.env` itself.)
 */
export function createBillingSignerLoader(
  cwd: string = process.cwd(),
): BillingSignerLoader {
  const env = process.env;
  let loaded: Promise<BillingSigner> | undefined;

  async function read(): Promise<BillingSigner> {
    const fromEnv = env[BILLING_SIGNER_ENV];
    if (fromEnv && fromEnv === env[HOST_KEY_ENV]) {
      throw new BillingSignerError(
        "SIGNER_IS_HOST_KEY",
        `${BILLING_SIGNER_ENV} must not be the Switchboard key.`,
      );
    }
    const file = path.resolve(
      cwd,
      env[BILLING_SIGNER_PATH_ENV] || DEFAULT_BILLING_SIGNER_PATH,
    );
    if (file.split(path.sep).includes(".ph")) {
      throw new BillingSignerError(
        "SIGNER_PATH_UNSAFE",
        `${BILLING_SIGNER_PATH_ENV} must not point into .ph/.`,
      );
    }
    if (!fromEnv) {
      // Checked before NodeKeyStorage, which creates the folder (07c SL4).
      if (!existsSync(file)) return missing();
      assertPrivateFile(file);
    }
    // The envKeyName override is required: without it PH_RENOWN_PRIVATE_KEY,
    // the host key, takes precedence (@renown/sdk NodeKeyStorage).
    const storage = new NodeKeyStorage(file, {
      envKeyName: BILLING_SIGNER_ENV,
    });
    let keyPair: unknown;
    try {
      keyPair = await storage.loadKeyPair();
    } catch {
      throw new BillingSignerError(
        "SIGNER_INVALID",
        `${BILLING_SIGNER_ENV} or the billing key file is not a key pair.`,
      );
    }
    if (!keyPair) return missing();
    let signer: RenownCryptoSigner;
    try {
      const crypto = await new RenownCryptoBuilder()
        .withKeyPairStorage(storage)
        .build();
      signer = new RenownCryptoSigner(crypto, APP_NAME);
    } catch {
      throw new BillingSignerError(
        "SIGNER_INVALID",
        `${BILLING_SIGNER_ENV} or the billing key file is not a P-256 key pair.`,
      );
    }
    // A pair whose halves don't match still loads; admission would then
    // refuse every BOOTSTRAP (07c SL3).
    if (!(await signsAndVerifies(signer))) {
      throw new BillingSignerError(
        "SIGNER_INVALID",
        `${BILLING_SIGNER_ENV} or the billing key file does not verify: its public and private keys differ.`,
      );
    }
    return { signer, did: signer.app.key };
  }

  async function load(options: LoadOptions = {}): Promise<BillingSigner> {
    loaded ??= read().catch((error: unknown) => {
      loaded = undefined;
      throw error;
    });
    const signer = await loaded;
    if (options.hostDid && options.hostDid === signer.did) {
      throw new BillingSignerError(
        "SIGNER_IS_HOST_KEY",
        "The billing signing key must differ from the Switchboard key.",
      );
    }
    return signer;
  }

  async function trustedDids(options: LoadOptions = {}): Promise<string[]> {
    const { did } = await load(options);
    const previous = (env[BILLING_SIGNER_PREVIOUS_ENV] ?? "")
      .split(",")
      .map((entry) => entry.trim())
      .filter(
        (entry) =>
          entry.startsWith("did:key:") &&
          entry !== did &&
          entry !== options.hostDid,
      );
    return [did, ...new Set(previous)];
  }

  return { load, trustedDids };
}

function missing(): never {
  throw new BillingSignerError(
    "SIGNER_MISSING",
    `No billing signing key: set ${BILLING_SIGNER_ENV} (scripts/billing-signer-key.mjs).`,
  );
}

/** Refuses a key file that its group or others can read or write (07c SL4). */
function assertPrivateFile(file: string): void {
  if (process.platform === "win32") return;
  if ((statSync(file).mode & 0o077) !== 0) {
    throw new BillingSignerError(
      "SIGNER_FILE_MODE",
      `The billing key file must be readable by its owner only: chmod 600 it.`,
    );
  }
}

/** Signs a probe action and verifies it, as admission would. */
async function signsAndVerifies(signer: RenownCryptoSigner): Promise<boolean> {
  const probe: Action = {
    id: "billing-signer-probe",
    type: "BILLING_SIGNER_PROBE",
    scope: "global",
    timestampUtcMs: new Date(0).toISOString(),
    input: {},
  };
  const target = actionSigningTarget(probe, "billing-signer-probe", "main");
  try {
    const signature = await signer.signAction(probe, target);
    const signed: Action = {
      ...probe,
      context: {
        signer: { ...actionSignerIdentity(signer), signatures: [signature] },
      },
    };
    const verdict = await verifyActionSignature(signed, target, "mutation");
    return verdict.ok;
  } catch {
    return false;
  }
}

let processLoader: BillingSignerLoader | undefined;
const defaultLoader = () => (processLoader ??= createBillingSignerLoader());

/** K for this process, loaded once. Throws BillingSignerError without K. */
export function loadBillingSigner(
  options?: LoadOptions,
): Promise<BillingSigner> {
  return defaultLoader().load(options);
}

/** The dids BillingIndex trusts: K, then BILLING_SIGNER_PREVIOUS_DIDS. */
export function trustedBillingDids(options?: LoadOptions): Promise<string[]> {
  return defaultLoader().trustedDids(options);
}
