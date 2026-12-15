#!/usr/bin/env node
// Billing e2e (ticket 08): start the project's Switchboard host for a test run.
//
// The same host `ph run switchboard` starts (hosts/switchboard/host.js, its
// plugins, the protected `.env`), with three test-only differences, all set
// here and nowhere in tracked config:
//   - its data lives in a temporary folder (PH_USER_DATA_DIR = --data-dir);
//   - it listens on --port;
//   - it verifies Renown credentials only against the credentials it keeps
//     (`config.switchboard.auth.offlineCredentials` + RENOWN_SOURCE=kept), read
//     from <data-dir>/.ph/.credentials.json. It never contacts renown.id, and a
//     bearer still has to be signed by the client key the wallet delegated to.
//
// It also gives the host its own billing signing key K (design 07 A12), kept
// in the gitignored `.e2e/billing-signer-keypair.json` (mode 600) and created
// on first use. The variable is set here, so the shell value wins over any
// K in `.env`; the key is never printed.
//
// It does not write the project's `.ph/run/` record, so it never collides
// with a `ph run switchboard` or `ph vetra` already running.
//
//   node scripts/e2e/switchboard.mjs --port 7392 --data-dir /tmp/billing-e2e-xyz
//
// Prints one line `E2E_SWITCHBOARD_READY <json>` once the server answers, and
// shuts down cleanly on SIGINT/SIGTERM.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { generateBillingSignerKey } from "../billing-signer-key.mjs";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

const { values } = parseArgs({
  options: {
    port: { type: "string" },
    "data-dir": { type: "string" },
  },
});
if (!values.port || !values["data-dir"]) {
  console.error("usage: switchboard.mjs --port <n> --data-dir <dir>");
  process.exit(2);
}

process.chdir(ROOT);

// The e2e billing signing key K: its own, never the project's or the host's.
const signerFile = path.join(ROOT, ".e2e", "billing-signer-keypair.json");
if (!existsSync(signerFile)) {
  mkdirSync(path.dirname(signerFile), { recursive: true, mode: 0o700 });
  const { keyPair } = await generateBillingSignerKey();
  writeFileSync(signerFile, JSON.stringify({ keyPair }), { mode: 0o600 });
}
process.env.BILLING_SIGNER_PRIVATE_KEY = readFileSync(signerFile, "utf8");
process.env.BILLING_SIGNER_KEYPAIR = signerFile;
process.env.BILLING_SIGNER_PREVIOUS_DIDS = "";

process.env.PH_USER_DATA_DIR = path.resolve(values["data-dir"]);
process.env.RENOWN_SOURCE = "kept";
for (const unsafe of [
  "SKIP_CREDENTIAL_VERIFICATION",
  "ALLOW_INSECURE_SKIP_CREDENTIAL_VERIFICATION",
  "PH_NO_DOTENV",
]) {
  delete process.env[unsafe];
}

const { loadHost, resolveRunnerModule, validateHost } =
  await import("@powerhousedao/host-core");
const loaded = await loadHost(ROOT, "switchboard");
const declared = {
  ...loaded.host,
  config: {
    ...loaded.host.config,
    switchboard: {
      ...loaded.host.config?.switchboard,
      auth: {
        ...loaded.host.config?.switchboard?.auth,
        offlineCredentials: true,
      },
    },
  },
};
const runner = await resolveRunnerModule(ROOT, declared.runner.module);
const host = validateHost(
  runner,
  declared.runner.module,
  declared,
  loaded.file,
);

const handle = await runner.run(host, {
  projectRoot: ROOT,
  verb: "run",
  env: process.env,
  argv: ["--port", values.port],
});

let stopping = false;
const stop = async () => {
  if (stopping) return;
  stopping = true;
  try {
    await handle.shutdown?.();
  } finally {
    process.exit(0);
  }
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

await handle.ready;
console.log(`E2E_SWITCHBOARD_READY ${JSON.stringify(handle.outputs)}`);
