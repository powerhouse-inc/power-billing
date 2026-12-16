#!/usr/bin/env node
// Billing e2e (ticket 08): run the real-identity end-to-end tests.
//
//   node scripts/e2e/run.mjs            # build if stale, boot, set up, test, stop
//   node scripts/e2e/run.mjs --serve    # boot and set up, then keep the host up for a
//                                       # browser or manual pass (Ctrl-C stops it)
//   BILLING_E2E_ADMIN=generated node scripts/e2e/run.mjs
//                                       # opt-in: use a generated administrator persona
//                                       # (.e2e/identities/admin) instead of your own `ph`
//                                       # identity. For live runs while your `ph login` is
//                                       # unavailable. .ph/ is never read or written and no
//                                       # ph-cli command runs in this mode; its address goes in
//                                       # ADMINS only for the Switchboard this script starts.
//                                       # The default run with your own login stays the
//                                       # acceptance run.
//   options: --port <n>  --keep (keep the data dir)  --build (force a build)
//
// What it does:
//   1. `bun run build` when dist/ is missing or older than the sources (production
//      Switchboard loads this package from dist/).
//   2. Creates the test identities (scripts/e2e/identities.mjs) and writes the
//      credentials the host keeps into a fresh data dir under .e2e/runs/.
//   3. Starts the project's Switchboard host with the protected `.env` on a free
//      port (scripts/e2e/switchboard.mjs). No renown.id, no SKIP_CREDENTIAL_VERIFICATION.
//      That script provides the billing signing key K from `.e2e/` (never printed).
//   4. As the administrator (your `ph access-token` identity): creates the
//      organization drive, opens it in Billing, and grants READ on it to the
//      members (BILLING-OPERATOR.md "Host permissions"). Nina gets no grant.
//   5. Runs tests/e2e with BILLING_E2E=1 and the run state file.
//   6. Stops the host it started and removes the data dir (unless --keep).
//
// Bearer tokens are written only to the run state file in the data dir
// (mode 600, gitignored), never printed.

import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import path from "node:path";
import { parseArgs } from "node:util";
import {
  adminIdentity,
  bearerFor,
  E2E_DIR,
  ensureIdentities,
  GENERATED_ADMIN,
  keptCredentials,
  ROOT,
} from "./identities.mjs";

const { values: opts } = parseArgs({
  options: {
    serve: { type: "boolean", default: false },
    keep: { type: "boolean", default: false },
    build: { type: "boolean", default: false },
    port: { type: "string" },
  },
});

const log = (msg) => console.log(`[e2e] ${msg}`);

// ---------------------------------------------------------------------------
// 1. Build if needed
// ---------------------------------------------------------------------------

function newestMtime(entry) {
  const full = path.join(ROOT, entry);
  if (!existsSync(full)) return 0;
  const st = statSync(full);
  if (!st.isDirectory()) return st.mtimeMs;
  let max = 0;
  for (const name of readdirSync(full)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    max = Math.max(max, newestMtime(path.join(entry, name)));
  }
  return max;
}

function ensureBuild() {
  const built = path.join(ROOT, "dist", "node", "index.mjs");
  const sources = [
    "billing",
    "document-models",
    "editors",
    "subgraphs",
    "processors",
    "index.ts",
    "powerhouse.manifest.json",
    "package.json",
  ];
  const stale =
    !existsSync(built) ||
    sources.some((s) => newestMtime(s) > statSync(built).mtimeMs);
  if (!opts.build && !stale) {
    log("dist/ is up to date");
    return;
  }
  log(opts.build ? "building (forced)" : "dist/ is stale: building");
  const res = spawnSync("bun", ["run", "build"], {
    cwd: ROOT,
    stdio: ["ignore", "inherit", "inherit"],
  });
  if (res.status !== 0)
    throw new Error(`bun run build failed (exit ${res.status})`);
}

// ---------------------------------------------------------------------------
// 3. Switchboard
// ---------------------------------------------------------------------------

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function startSwitchboard(port, dataDir) {
  const logFile = path.join(dataDir, "switchboard.log");
  const child = spawn(
    process.execPath,
    [
      path.join(ROOT, "scripts/e2e/switchboard.mjs"),
      "--port",
      String(port),
      "--data-dir",
      dataDir,
    ],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        // A short sweep and staleness so tests can watch the background
        // repair (ticket 30b). Only this test Switchboard gets them.
        BILLING_READER_SWEEP_MS: process.env.BILLING_READER_SWEEP_MS ?? "12000",
        BILLING_REPAIR_STALE_MS: process.env.BILLING_REPAIR_STALE_MS ?? "12000",
        // Generated administrator: a host operator of this temporary Switchboard only.
        ...(GENERATED_ADMIN ? { ADMINS: adminIdentity().address } : {}),
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const chunks = [];
  const append = (b) => {
    chunks.push(b);
    writeFileSync(logFile, Buffer.concat(chunks));
  };
  child.stderr.on("data", append);
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(
      () =>
        reject(new Error(`Switchboard not ready in 240 s; log: ${logFile}`)),
      240_000,
    );
    let buf = "";
    child.stdout.on("data", (b) => {
      append(b);
      buf += b.toString();
      const m = /E2E_SWITCHBOARD_READY (.*)\n/.exec(buf);
      if (m) {
        clearTimeout(timer);
        resolve(JSON.parse(m[1]));
      }
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(
        new Error(
          `Switchboard exited (code ${code}) before ready; log: ${logFile}`,
        ),
      );
    });
  });
  const stop = () =>
    new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      const kill = setTimeout(() => child.kill("SIGKILL"), 20_000);
      child.once("exit", () => {
        clearTimeout(kill);
        resolve();
      });
      child.kill("SIGTERM");
    });
  return { child, ready, stop, logFile };
}

// ---------------------------------------------------------------------------
// 4. Organization drive
// ---------------------------------------------------------------------------

async function gql(origin, endpoint, token, query, variables) {
  const res = await fetch(`${origin}${endpoint}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ query, variables }),
  });
  const body = await res.json().catch(() => ({}));
  if (res.status !== 200 || body.errors) {
    throw new Error(
      `${endpoint} HTTP ${res.status}: ${JSON.stringify(body.errors ?? body).slice(0, 400)}`,
    );
  }
  return body.data;
}

async function setUpOrganizationDrive(origin, adminToken, members) {
  const created = await gql(
    origin,
    "/graphql/r",
    adminToken,
    `mutation { createEmptyDocument(documentType: "powerhouse/document-drive") { id } }`,
  );
  const driveId = created.createEmptyDocument.id;
  await gql(
    origin,
    "/graphql/r",
    adminToken,
    `mutation($id: String!) { setPreferredEditor(documentIdOrSlug: $id, preferredEditor: "billing") { id } }`,
    { id: driveId },
  );
  await gql(
    origin,
    "/graphql/r",
    adminToken,
    `mutation($id: String!, $name: String!) { renameDocument(documentIdOrSlug: $id, name: $name) { id } }`,
    { id: driveId, name: "Billing e2e organization" },
  ).catch((e) => log(`rename skipped: ${e.message}`));
  for (const address of members) {
    await gql(
      origin,
      "/graphql",
      adminToken,
      `mutation($d: String!, $u: String!) { grantDocumentPermission(documentIdOrSlug: $d, userAddress: $u, permission: READ) { documentId userAddress permission } }`,
      { d: driveId, u: address },
    );
  }
  return driveId;
}

/** Bearers for an unknown wallet, and for a client key the claimed wallet never delegated to. */
async function strangerTokens(claimedAddress) {
  const { RenownCryptoBuilder } = await import("@renown/sdk/node");
  const { generatePrivateKey, privateKeyToAccount } =
    await import("viem/accounts");
  let kp;
  const crypto = await new RenownCryptoBuilder()
    .withKeyPairStorage({
      loadKeyPair: async () => kp,
      saveKeyPair: async (k) => void (kp = k),
      removeKeyPair: async () => {},
    })
    .withChainId(1)
    .build();
  const stranger = privateKeyToAccount(generatePrivateKey()).address;
  return {
    stranger: await crypto.getBearerToken(stranger, { expiresIn: 7200 }),
    forged: await crypto.getBearerToken(claimedAddress, { expiresIn: 7200 }),
  };
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

ensureBuild();
const ids = await ensureIdentities();
const admin = adminIdentity();

mkdirSync(path.join(E2E_DIR, "runs"), { recursive: true, mode: 0o700 });
const dataDir = mkdtempSync(path.join(E2E_DIR, "runs", "run-"));
mkdirSync(path.join(dataDir, ".ph"), { recursive: true, mode: 0o700 });
const kept = path.join(dataDir, ".ph", ".credentials.json");
writeFileSync(kept, JSON.stringify(await keptCredentials(), null, 2), {
  mode: 0o600,
});

const port = Number(opts.port ?? (await freePort()));
log(`data dir ${path.relative(ROOT, dataDir)}, port ${port}`);
const sb = startSwitchboard(port, dataDir);

let exitCode = 1;
const cleanup = async () => {
  await sb.stop();
  log("Switchboard stopped");
  if (!opts.keep && !opts.serve)
    rmSync(dataDir, { recursive: true, force: true });
  else log(`kept ${path.relative(ROOT, dataDir)}`);
};
process.on("SIGINT", async () => {
  await cleanup();
  process.exit(130);
});

try {
  const outputs = await sb.ready;
  const origin = outputs.origin;
  log(`Switchboard ready at ${origin}`);

  const tokens = { admin: await bearerFor("admin") };
  for (const name of Object.keys(ids)) tokens[name] = await bearerFor(name);
  Object.assign(tokens, await strangerTokens(ids.alice.address));

  const granted = [
    "alice",
    "bob",
    "claire",
    "rosa",
    "pat",
    "fiona",
    "rex",
    "olga",
  ];
  const driveId = await setUpOrganizationDrive(
    origin,
    tokens.admin,
    granted.map((n) => ids[n].address),
  );
  log(
    `organization drive ${driveId} created by the administrator; READ granted to ${granted.join(", ")}`,
  );

  const state = {
    origin,
    driveId,
    driveUrl: `${origin}/d/${driveId}`,
    switchboardLog: sb.logFile,
    sweepMs: Number(process.env.BILLING_READER_SWEEP_MS ?? 12000),
    staleMs: Number(process.env.BILLING_REPAIR_STALE_MS ?? 12000),
    addresses: {
      admin: admin.address,
      ...Object.fromEntries(
        Object.entries(ids).map(([k, v]) => [k, v.address]),
      ),
    },
    tokens,
  };
  const stateFile = path.join(dataDir, "state.json");
  writeFileSync(stateFile, JSON.stringify(state, null, 2), { mode: 0o600 });
  chmodSync(stateFile, 0o600);

  if (opts.serve) {
    log(`serving. Drive URL: ${state.driveUrl}`);
    log(`run state (tokens, mode 600): ${path.relative(ROOT, stateFile)}`);
    log("Ctrl-C to stop.");
    await new Promise(() => {});
  }

  // Async, not spawnSync: the parent must keep copying the Switchboard's output
  // into its log file while the tests run, because the idle-repair test reads
  // that log (ticket 30b).
  const status = await new Promise((resolve) => {
    const tests = spawn("bunx", ["vitest", "run", "tests/e2e"], {
      cwd: ROOT,
      stdio: "inherit",
      env: { ...process.env, BILLING_E2E: "1", BILLING_E2E_STATE: stateFile },
    });
    tests.on("exit", (code) => resolve(code));
    tests.on("error", () => resolve(1));
  });
  exitCode = status ?? 1;
  log(`tests exited ${exitCode}`);
} catch (error) {
  console.error(`[e2e] ${error instanceof Error ? error.message : error}`);
  console.error(`[e2e] Switchboard log: ${sb.logFile}`);
  opts.keep = true;
} finally {
  await cleanup();
}
process.exit(exitCode);
