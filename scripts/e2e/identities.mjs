#!/usr/bin/env node
// Billing e2e (ticket 08): test identities.
//
// Creates, once, a set of throwaway Ethereum wallets, each with its own
// did:key client key (P-256, like Connect's and `ph`'s) and a Renown delegation
// credential that the wallet signs for that client key (EIP-712, the same
// proof renown.id issues). Nothing is sent anywhere: the local Switchboard
// keeps these credentials (`auth.offlineCredentials`, `RENOWN_SOURCE=kept`) and
// checks their proofs offline.
//
// With BILLING_E2E_ADMIN=generated the administrator is instead a generated
// "admin" persona in .e2e/ (the user's .ph/ is then never read, and no ph-cli
// command is run). Default: the administrator is the user's own CLI identity (`.ph/.keypair.json` and the
// credential `ph login` stored in `.ph/.renown.json`); its bearer comes from
// `ph access-token`. Its wallet key is never available here, so it is not
// generated.
//
// Private material lives only under `.e2e/` (gitignored), files mode 600. The
// script never prints a key or a token.
//
//   node scripts/e2e/identities.mjs          # create missing identities, print addresses
//
// Programmatic use: `ensureIdentities()`, `bearerFor(name)`, `keptCredentials()`.

import { execFile } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { buildAndSignCredential, RenownCryptoBuilder } from "@renown/sdk/node";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

export const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
export const E2E_DIR = path.join(ROOT, ".e2e");
const IDS_DIR = path.join(E2E_DIR, "identities");
const CHAIN_ID = 1;
const APP = "billing-e2e";

/** Generated personas. Roles are assigned by the test, not here. */
export const PERSONAS = {
  alice: "Alice (contributor)",
  bob: "Bob (contributor)",
  claire:
    "Claire (Billing administrator without finance roles; not an operator)",
  rosa: "Rosa (reviewer only)",
  pat: "Pat (payer: payments role only)",
  fiona: "Fiona (finance: reviewer, payments; also contributor)",
  rex: "Rex (finance: reviewer, payments)",
  olga: "Olga (drive READ grant, not a Billing member)",
  nina: "Nina (signed in, no drive grant)",
};

function writePrivate(file, value) {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(value, null, 2), { mode: 0o600 });
  chmodSync(file, 0o600);
}

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

/** A key-pair storage for RenownCryptoBuilder: one JWK file, mode 600. */
function fileKeyStorage(file) {
  return {
    loadKeyPair: async () => (existsSync(file) ? readJson(file) : undefined),
    saveKeyPair: async (keyPair) => writePrivate(file, keyPair),
    removeKeyPair: async () => {},
  };
}

async function clientCrypto(file) {
  return new RenownCryptoBuilder()
    .withKeyPairStorage(fileKeyStorage(file))
    .withChainId(CHAIN_ID)
    .build();
}

/** Create one persona if missing. Idempotent: an existing wallet and key are kept. */
async function ensurePersona(name) {
  const dir = path.join(IDS_DIR, name);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const walletFile = path.join(dir, "wallet.json");
  if (!existsSync(walletFile))
    writePrivate(walletFile, { privateKey: generatePrivateKey() });
  const account = privateKeyToAccount(readJson(walletFile).privateKey);
  const crypto = await clientCrypto(path.join(dir, "client-keypair.json"));

  const credentialFile = path.join(dir, "credential.json");
  let credential = existsSync(credentialFile)
    ? readJson(credentialFile)
    : undefined;
  const stale =
    !credential ||
    credential.credentialSubject?.id !== crypto.did ||
    credential.issuer?.ethereumAddress?.toLowerCase() !==
      account.address.toLowerCase() ||
    Date.parse(credential.expirationDate) < Date.now() + 24 * 3600 * 1000;
  if (stale) {
    credential = await buildAndSignCredential({
      signTypedData: (args) => account.signTypedData(args),
      address: account.address,
      chainId: CHAIN_ID,
      app: APP,
      appId: crypto.did,
      expiresInDays: 30,
    });
    writePrivate(credentialFile, credential);
  }
  return {
    name,
    address: account.address.toLowerCase(),
    did: crypto.did,
    credential,
  };
}

/** True when the administrator is a generated persona (opt-in, BILLING_E2E_ADMIN=generated). */
export const GENERATED_ADMIN = process.env.BILLING_E2E_ADMIN === "generated";

/** The administrator's address, client did and credential: the generated persona or the user's CLI identity. */
export function adminIdentity() {
  if (GENERATED_ADMIN) {
    const dir = path.join(IDS_DIR, "admin");
    const credential = readJson(path.join(dir, "credential.json"));
    return {
      name: "admin",
      address: credential.issuer.ethereumAddress.toLowerCase(),
      did: credential.credentialSubject.id,
      credential,
    };
  }
  const file = path.join(ROOT, ".ph", ".renown.json");
  if (!existsSync(file))
    throw new Error("No .ph/.renown.json: run `ph login` in the repo first.");
  const { user } = readJson(file);
  if (!user?.credential)
    throw new Error(".ph/.renown.json holds no credential: run `ph login`.");
  return {
    name: "admin",
    address: user.address.toLowerCase(),
    did: user.credential.credentialSubject.id,
    credential: user.credential,
  };
}

export async function ensureIdentities() {
  if (GENERATED_ADMIN) await ensurePersona("admin");
  const out = {};
  for (const name of Object.keys(PERSONAS))
    out[name] = await ensurePersona(name);
  writePrivate(
    path.join(E2E_DIR, "addresses.json"),
    Object.fromEntries(
      Object.entries(out).map(([k, v]) => [
        k,
        { address: v.address, did: v.did },
      ]),
    ),
  );
  return out;
}

/**
 * The kept-credential file Switchboard reads (`<stateDir>/.credentials.json`,
 * key `address|chainId|clientDid`). Holds public proofs only.
 */
export async function keptCredentials() {
  const all = [adminIdentity(), ...Object.values(await ensureIdentities())];
  return Object.fromEntries(
    all.map((id) => [`${id.address}|${CHAIN_ID}|${id.did}`, id.credential]),
  );
}

/** A fresh bearer for a generated persona (same JWT shape as `ph access-token`; no `aud`). */
export async function bearerFor(name, expiresIn = 2 * 3600) {
  if (name === "admin" && !GENERATED_ADMIN) return adminBearer();
  const persona = await ensurePersona(name);
  const crypto = await clientCrypto(
    path.join(IDS_DIR, name, "client-keypair.json"),
  );
  return crypto.getBearerToken(persona.address, { expiresIn });
}

/** The administrator's bearer, from `ph access-token` in the repo root. Never printed. */
export async function adminBearer() {
  const { stdout } = await promisify(execFile)(
    path.join(ROOT, "node_modules", ".bin", "ph-cli"),
    ["access-token", "--expiry", "1d"],
    { cwd: ROOT, env: { ...process.env, NO_COLOR: "1" }, maxBuffer: 1 << 20 },
  ).catch(async () =>
    // Older CLIs take no --expiry.
    promisify(execFile)(
      path.join(ROOT, "node_modules", ".bin", "ph-cli"),
      ["access-token"],
      {
        cwd: ROOT,
        env: { ...process.env, NO_COLOR: "1" },
        maxBuffer: 1 << 20,
      },
    ),
  );
  const token = stdout
    .split(/\s+/)
    .find((w) => /^eyJ[\w-]+\.[\w-]+\.[\w-]+$/.test(w));
  if (!token)
    throw new Error(
      "`ph access-token` printed no token (is the CLI identity logged in?)",
    );
  return token;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const ids = await ensureIdentities();
  const admin = adminIdentity();
  console.log(
    `admin  ${admin.address}  (${GENERATED_ADMIN ? "generated administrator" : "your CLI identity"})`,
  );
  for (const [name, id] of Object.entries(ids))
    console.log(`${name.padEnd(6)} ${id.address}  ${PERSONAS[name]}`);
  console.log(
    `Private material: ${path.relative(ROOT, IDS_DIR)}/ (gitignored, mode 600)`,
  );
}
