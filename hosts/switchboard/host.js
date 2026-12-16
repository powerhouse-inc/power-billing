// @ts-check
import config from "../../powerhouse.config.json" with { type: "json" };
import { readFileSync } from "node:fs";

// Billing: the Billing drive's icon, shown on its card on Connect's home page
// and beside it in the sidebar. A data URI, so Connect shows it from any
// origin. Connect keeps its own icon (connect.branding.icon is null).
// A drive gets it when the Switchboard creates the drive; an existing drive
// needs SET_DRIVE_ICON (BILLING-OPERATOR.md, "Branding").
const BILLING_DRIVE_ICON = `data:image/svg+xml;base64,${readFileSync(
  new URL("../connect/branding/billing-icon.svg", import.meta.url),
).toString("base64")}`;

/** @satisfies {PHHost} */
export default {
  name: "billing-switchboard",

  runner: {
    module: "@powerhousedao/ph-cli/runners/switchboard",
    port: config.reactor?.port ?? 4001, // referenced — single value store

    // THE COMPOSITION — the switchboard defaults, each line removable (a
    // curated API deletes what it does not serve). Presence is activation.
    plugins: [
      // Billing: no `/mcp` on the organization Switchboard (`run`, `serve`):
      // one more generic write path with the same auth as /graphql/r, as
      // workflows was (ticket 11b, final review 14 L4). Only `dev` keeps it,
      // because `ph vetra` composes these plugins and reactor-mcp needs it.
      { module: "@powerhousedao/switchboard/plugins/mcp", verbs: ["dev"] },
      "@powerhousedao/switchboard/plugins/attachments",
      // Billing: never serve the stock invoice-addon subgraph of the imported
      // @powerhousedao/invoice package (unguarded PDF upload, Request Finance
      // and Safe payment mutations). Fails the start if it stays registered.
      "./hosts/switchboard/plugins/deny-package-subgraphs.js",
    ],
  },

  // `auth` is read from powerhouse.config.json by the server itself.
  // `protocol` is SINGLE-SOURCED: this references the same connect.reactor
  // block of powerhouse.config.json that the connect host receives via its
  // config — one store for the replay/admission consensus, projected here
  // onto the server's REACTOR_* / CREATE_SIGNATURE_POLICY env. A pre-set env
  // var contradicting it fails boot by name.
  reactor: {
    protocol: config.connect?.reactor ?? {},
    // The drive this switchboard serves. The cli/desktop compounds read this
    // list and point Connect at it (as a remote client / remote drive), so
    // the drive is OWNED in exactly one place.
    drives: [
      {
        slug: "powerhouse",
        name: "billing",
        icon: BILLING_DRIVE_ICON,
        preferredEditor: "billing",
      },
    ],
  },
};
