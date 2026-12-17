#!/usr/bin/env node
// Billing e2e (ticket 08): drive Connect in a real browser as each test identity.
//
// Connect keeps a Renown session in the browser: the client key pair (JWK) in
// IndexedDB `renownKeyDB` / `keyPairs` / "keyPair", and the signed-in user in
// localStorage `<namespace>:renown:user`. A user marked `local: true` is not
// revalidated against Renown. This script writes exactly that, for one
// identity per fresh browser context, from the identities in .e2e/ (the
// administrator: the CLI identity in .ph/). No Renown redirect, no renown.id.
//
// The browser contexts are in memory only (nothing is written to a profile
// folder). Screenshots go to --shots.
//
//   node scripts/e2e/browser.mjs --connect http://localhost:6392 \
//     --state .e2e/runs/<run>/state.json --shots <dir> [--playwright <path>]
//
// Requires a running e2e host (`node scripts/e2e/run.mjs --serve`) and Connect
// (`ph run connect --port 6392`).

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { adminIdentity, GENERATED_ADMIN, ROOT } from "./identities.mjs";

const { values: opts } = parseArgs({
  options: {
    connect: { type: "string", default: "http://localhost:6392" },
    state: { type: "string" },
    shots: { type: "string" },
    playwright: {
      type: "string",
      default: process.env.PLAYWRIGHT_PATH ?? "playwright",
    },
    headed: { type: "boolean", default: false },
    "chromium-path": {
      type: "string",
      default: process.env.PLAYWRIGHT_CHROMIUM_PATH,
    },
    // Hosts the browser may reach besides localhost, e.g. registry.vetra.io (public package code).
    "allow-host": { type: "string", multiple: true },
  },
});
if (!opts.state || !opts.shots) {
  console.error(
    "usage: browser.mjs --state <state.json> --shots <dir> [--connect <url>] [--playwright <path>]",
  );
  process.exit(2);
}
const S = JSON.parse(readFileSync(opts.state, "utf8"));
mkdirSync(opts.shots, { recursive: true });

const pwPath = existsSync(opts.playwright)
  ? pathToFileURL(path.join(opts.playwright, "index.mjs")).href
  : opts.playwright;
const { chromium } = await import(pwPath);

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

/** The session Connect would hold after signing this identity in. */
function sessionOf(name) {
  if (name === "admin" && !GENERATED_ADMIN) {
    const user = readJson(path.join(ROOT, ".ph", ".renown.json")).user;
    const keyPair = readJson(path.join(ROOT, ".ph", ".keypair.json")).keyPair;
    return {
      user: { ...user, local: true },
      keyPair,
      did: adminIdentity().did,
    };
  }
  const dir = path.join(ROOT, ".e2e", "identities", name);
  const credential = readJson(path.join(dir, "credential.json"));
  const keyPair = readJson(path.join(dir, "client-keypair.json"));
  const address = credential.issuer.ethereumAddress;
  return {
    user: {
      address,
      chainId: 1,
      networkId: "eip155",
      did: credential.issuer.id,
      credential,
      local: true,
    },
    keyPair,
    did: credential.credentialSubject.id,
  };
}

/** Write the session into the page's origin, then reload so Connect boots with it. */
async function signIn(page, name) {
  const { user, keyPair } = sessionOf(name);
  await page.goto(opts.connect, { waitUntil: "domcontentloaded" });
  await page.evaluate(
    async ({ user, keyPair }) => {
      await new Promise((resolve, reject) => {
        const req = indexedDB.open("renownKeyDB");
        req.onupgradeneeded = () => {
          if (!req.result.objectStoreNames.contains("keyPairs"))
            req.result.createObjectStore("keyPairs");
        };
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains("keyPairs")) {
            reject(new Error("renownKeyDB has no keyPairs store"));
            return;
          }
          const tx = db.transaction("keyPairs", "readwrite");
          tx.objectStore("keyPairs").put(keyPair, "keyPair");
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      });
      // Every namespace Connect may use: the router basename ("/" by default)
      // and any key it already wrote.
      const keys = new Set([
        "/:renown:user",
        "undefined:renown:user",
        ":renown:user",
      ]);
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.endsWith(":renown:user")) keys.add(k);
      }
      for (const k of keys) localStorage.setItem(k, JSON.stringify(user));
    },
    { user, keyPair },
  );
  await page.reload({ waitUntil: "domcontentloaded" });
}

async function shot(page, label) {
  const file = path.join(opts.shots, `${label}.png`);
  await page.screenshot({ path: file, fullPage: true });
  console.log(`[browser] ${label}: ${file}`);
}

async function settle(page, ms = 4000) {
  await page
    .waitForLoadState("networkidle", { timeout: 20_000 })
    .catch(() => {});
  await page.waitForTimeout(ms);
}

/** Add the organization drive by URL through Connect's Add drive dialog. */
async function addDrive(page) {
  const opened = async () => {
    await page.goto(
      `${opts.connect}/?driveUrl=${encodeURIComponent(S.driveUrl)}`,
      { waitUntil: "domcontentloaded" },
    );
    await settle(page);
  };
  await opened();
  // Connect's add-remote-drive modal: a URL field and an Add button.
  const add = page.getByRole("button", { name: /add drive|add/i }).first();
  const url = page.getByPlaceholder(/url|https?:/i).first();
  if (await url.isVisible().catch(() => false)) {
    await url.fill(S.driveUrl);
    await add.click().catch(() => {});
    await settle(page);
  }
}

// ---------------------------------------------------------------------------
// The API, for the state changes between screens (same contract as the UI).
// ---------------------------------------------------------------------------

const API = `${S.origin}/graphql/billing-api`;
const { billingCommandRequest, billingWorkspaceRequest, readBillingResponse } =
  await import(pathToFileURL(path.join(ROOT, "billing/protocol.ts")).href);
async function api(who, command) {
  let body;
  let field = "billingWorkspace";
  if (command) {
    ({ field, ...body } = billingCommandRequest(S.driveId, command));
  } else {
    body = billingWorkspaceRequest(S.driveId);
  }
  const res = await fetch(API, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${S.tokens[who]}`,
    },
    body: JSON.stringify(body),
  });
  return readBillingResponse(await res.json(), field);
}
const log = (msg) => console.log(`[browser] ${msg}`);

const ALLOWED_HOSTS = new Set([
  "localhost",
  "127.0.0.1",
  ...(opts["allow-host"] ?? []),
]);

const browser = await chromium.launch({
  headless: !opts.headed,
  ...(opts["chromium-path"] ? { executablePath: opts["chromium-path"] } : {}),
});
const report = [];

/** One fresh in-memory browser context signed in as `name`, with Billing open on the organization drive. */
async function openAs(name, label) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const page = await context.newPage();
  const consoleErrors = [];
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(m.text().slice(0, 240));
  });
  // Nothing leaves this machine but the allowed hosts: the rest is refused and listed.
  const blocked = new Set();
  await context.route("**/*", (route) => {
    const u = new URL(route.request().url());
    if (
      ALLOWED_HOSTS.has(u.hostname) ||
      u.protocol === "data:" ||
      u.protocol === "blob:"
    )
      return route.continue();
    blocked.add(u.hostname);
    return route.abort("blockedbyclient");
  });
  await signIn(page, name);
  await settle(page, 5000);
  await addDrive(page);
  await page
    .getByText(/Billing e2e organi/)
    .first()
    .click();
  await settle(page, 6000);
  await shot(page, `${label}-${name}-billing`);
  const entry = {
    name,
    label,
    blockedOutbound: blocked,
    consoleErrors,
    screens: [],
  };
  report.push(entry);
  return { context, page, entry };
}

async function visible(page, locator) {
  return locator
    .first()
    .isVisible()
    .catch(() => false);
}

async function bodyText(page) {
  return (await page.locator("body").innerText()).replace(/\s+/g, " ");
}

async function step(entry, page, label, fn) {
  try {
    await fn();
    await settle(page, 2500);
    await shot(page, label);
    entry.screens.push({
      label,
      ok: true,
      text: (await bodyText(page)).slice(0, 400),
    });
  } catch (error) {
    await shot(page, `${label}-failed`).catch(() => {});
    entry.screens.push({
      label,
      ok: false,
      error: String(error).slice(0, 300),
    });
  }
}

const team = () => [
  { address: S.addresses.admin, name: "Operator Admin", roles: ["admin"] },
  { address: S.addresses.alice, name: "Alice", roles: ["contributor"] },
  { address: S.addresses.bob, name: "Bob", roles: ["contributor"] },
  {
    address: S.addresses.fiona,
    name: "Fiona",
    roles: ["contributor", "reviewer", "payments"],
  },
  { address: S.addresses.rex, name: "Rex", roles: ["reviewer", "payments"] },
];

try {
  // 1. Administrator: setup screens, bootstrap through the UI.
  {
    const { context, page, entry } = await openAs("admin", "01");
    // A drive without an organization opens on the setup flow; with one, the
    // "Set up" page is in the navigation. There is no "Organization" tab.
    await step(entry, page, "01-admin-setup-page", async () => {
      const setUp = page.getByRole("button", { name: /^Set up/ }).first();
      if (await visible(page, setUp)) await setUp.click();
    });
    if (await visible(page, page.getByText("Choose an administrator"))) {
      await step(entry, page, "01-admin-bootstrap", async () => {
        await page.getByPlaceholder("e.g. Powerhouse").fill("E2E Organization");
        await page.getByPlaceholder("Full name").fill("Operator Admin");
        await page.getByPlaceholder("0x…").fill(S.addresses.admin);
        await page
          .getByRole("button", { name: /Assign administrator/ })
          .click();
      });
    } else {
      entry.screens.push({
        label: "01-admin-bootstrap",
        ok: false,
        error: "Bootstrap view not shown; bootstrapping through the API",
      });
      await api("admin", {
        type: "bootstrap",
        name: "E2E Organization",
        admin: { name: "Operator Admin", address: S.addresses.admin },
      });
    }
    // Team and activation through the API (B1 may misreport; re-read after each).
    let ws = (await api("admin")).data;
    log(`after bootstrap: phase ${ws?.phase}`);
    await api("admin", {
      type: "saveDirectory",
      directory: { ...ws.directory, members: team(), active: false },
    });
    ws = (await api("admin")).data;
    await api("admin", {
      type: "saveDirectory",
      directory: { ...ws.directory, active: true },
    });
    ws = (await api("admin")).data;
    log(
      `after directory: phase ${ws.phase}, ${ws.directory.members.length} members`,
    );
    await step(entry, page, "01-admin-access-after-activation", async () => {
      await page.reload({ waitUntil: "domcontentloaded" });
      await settle(page, 6000);
    });
    await context.close();
  }

  // 2. Alice submits (API), then sees her register and the draft editor.
  const submitted = await api("alice", {
    type: "submit",
    submissionKey: "browser-draft:1",
    evidence: [],
    invoice: {
      invoiceNo: "E2E-UI-001",
      currency: "USD",
      issuer: { name: "Alice Consulting", country: "PT" },
      payer: { name: "Acme", country: "US" },
      lineItems: [
        {
          id: "l1",
          description: "Design work",
          quantity: 8,
          currency: "USD",
          taxPercent: 0,
          unitPriceTaxExcl: 500,
          unitPriceTaxIncl: 500,
          totalPriceTaxExcl: 4000,
          totalPriceTaxIncl: 4000,
          lineItemTag: [],
          receipts: [],
        },
      ],
    },
  });
  log(`alice submit via API: ${submitted.ok ? "ok" : submitted.error.code}`);
  {
    const { context, page, entry } = await openAs("alice", "02");
    await step(entry, page, "02-alice-agent", async () => {
      await page.getByLabel("Ask the agent").click();
      const setup = page.getByRole("button", { name: "Open set-up" });
      if (await setup.isVisible()) await setup.click();
      await page.getByLabel("OpenRouter API key").waitFor();
      await page.getByLabel("Close agent").click();
    });
    await step(entry, page, "02-alice-new-invoice", async () => {
      await page.getByRole("button", { name: "New invoice" }).first().click();
    });
    await context.close();
  }

  // 3. Bob: must not see Alice's invoice.
  {
    const { context, page, entry } = await openAs("bob", "03");
    entry.seesAliceInvoice = (await bodyText(page)).includes("E2E-UI-001");
    await context.close();
  }

  // 4. Finance: review queue, detail, accept.
  {
    const { context, page, entry } = await openAs("fiona", "04");
    entry.seesAliceInvoice = (await bodyText(page)).includes("E2E-UI-001");
    await step(entry, page, "04-fiona-review-queue", async () => {
      await page
        .getByRole("link", { name: /^Review/ })
        .or(page.getByText("Review", { exact: true }))
        .first()
        .click();
    });
    entry.reviewShowsAliceInvoice = (await bodyText(page)).includes(
      "E2E-UI-001",
    );
    await step(entry, page, "04-fiona-detail", async () => {
      await page.getByText("E2E-UI-001").first().click();
    });
    await step(entry, page, "04-fiona-accept", async () => {
      await page
        .getByRole("button", { name: /Accept invoice|Accept/ })
        .first()
        .click();
      const confirm = page.getByRole("button", { name: /^Accept/ });
      if ((await confirm.count()) > 1) await confirm.last().click();
    });
    await context.close();
  }
} finally {
  await browser.close();
}
for (const r of report) r.blockedOutbound = [...r.blockedOutbound];
console.log(JSON.stringify(report, null, 2));
