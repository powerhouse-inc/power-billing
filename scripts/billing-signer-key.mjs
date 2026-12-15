#!/usr/bin/env node
// Billing signing key K (design 07 A12): creates it in the project's `.env`.
//
// K is a Renown did:key keypair that only billing-api signs with. It signs
// each organization's BOOTSTRAP, and the BillingIndex processor trusts
// nothing else, so it must differ from the Switchboard key and stay secret.
//
//   node scripts/billing-signer-key.mjs
//
// Writes `BILLING_SIGNER_PRIVATE_KEY=...` to `.env` (gitignored, mode 600)
// only when the variable is absent or empty there. Prints K's did, never the
// key. Back the key up: losing it blocks new bootstraps, and existing
// workspaces stay indexed only while their did is trusted (put the old did
// in BILLING_SIGNER_PREVIOUS_DIDS after a rotation).

import {
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MemoryKeyStorage, RenownCryptoBuilder } from "@renown/sdk/node";

export const BILLING_SIGNER_ENV = "BILLING_SIGNER_PRIVATE_KEY";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** A new P-256 key pair and its did:key. */
export async function generateBillingSignerKey() {
  const storage = new MemoryKeyStorage();
  const crypto = await new RenownCryptoBuilder()
    .withKeyPairStorage(storage)
    .build();
  const keyPair = await storage.loadKeyPair();
  return { keyPair, did: crypto.did };
}

/** The did:key of a stored key pair (`{ keyPair }` or the pair itself). */
export async function didOfKeyPair(json) {
  const parsed = typeof json === "string" ? JSON.parse(json) : json;
  const keyPair = parsed.keyPair ?? parsed;
  const crypto = await new RenownCryptoBuilder()
    .withKeyPairStorage(new MemoryKeyStorage(keyPair))
    .build();
  return crypto.did;
}

const LINE = new RegExp(
  `^\\s*(?:export\\s+)?${BILLING_SIGNER_ENV}\\s*=(.*)$`,
  "m",
);

function unquote(value) {
  const trimmed = value.trim();
  const quote = trimmed[0];
  if ((quote === "'" || quote === '"') && trimmed.endsWith(quote)) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

async function main() {
  const envFile = path.join(ROOT, ".env");
  const text = existsSync(envFile) ? readFileSync(envFile, "utf8") : "";
  const match = LINE.exec(text);
  const current = match ? unquote(match[1]) : "";

  if (current) {
    try {
      const did = await didOfKeyPair(current);
      console.log(`${BILLING_SIGNER_ENV} is already set in .env. did: ${did}`);
    } catch {
      console.error(
        `${BILLING_SIGNER_ENV} is set in .env but is not a key pair. Fix or empty it, then rerun.`,
      );
      process.exitCode = 1;
    }
    return;
  }

  const { keyPair, did } = await generateBillingSignerKey();
  // Single-quoted: dotenv keeps the JSON as is.
  const line = `${BILLING_SIGNER_ENV}='${JSON.stringify(keyPair)}'`;
  const next = match
    ? text.replace(LINE, () => line)
    : `${text}${text === "" || text.endsWith("\n") ? "" : "\n"}` +
      `# Billing signing key K (scripts/billing-signer-key.mjs). Secret: back it up, never commit it.\n` +
      `${line}\n`;
  // A new mode-600 file renamed over `.env`: the key is never written into
  // a file that others can read, whatever mode the old `.env` had (07c SL4).
  const temporary = `${envFile}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, next, { mode: 0o600, flag: "wx" });
    renameSync(temporary, envFile);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
  console.log(`Wrote ${BILLING_SIGNER_ENV} to .env (mode 600). did: ${did}`);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  await main();
}
