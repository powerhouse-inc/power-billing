// @ts-check
import config from "../../powerhouse.config.json" with { type: "json" };

// Billing: the Billing drive's icon, shown on its card on Connect's home page
// and beside it in the sidebar. A data URI, so Connect shows it from any
// origin. Connect keeps its own icon (connect.branding.icon is null).
// Inlined because a host file may import only powerhouse.config.json and
// other host files; it is hosts/connect/branding/billing-icon.svg, base64
// encoded, and editors/billing/lib/billing-icon.test.ts keeps the two equal.
// A drive gets it when the Switchboard creates the drive; an existing drive
// needs SET_DRIVE_ICON (BILLING-OPERATOR.md, "Branding").
const BILLING_DRIVE_ICON =
  "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI1MTIiIGhlaWdodD0iNTEyIiB2aWV3Qm94PSIwIDAgNTEyIDUxMiIgaWQ9ImJpbGxpbmctYXBwLWljb24iPgogPHRpdGxlPkJpbGxpbmc8L3RpdGxlPgogPGRlZnM+PGxpbmVhckdyYWRpZW50IGlkPSJiaWxsaW5nLXRpbGUiIHgxPSIwIiB5MT0iMCIgeDI9IjEiIHkyPSIxIj4KIDxzdG9wIHN0b3AtY29sb3I9IiM1Y2I0ZmYiLz48c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiMxZjZmZTUiLz4KIDwvbGluZWFyR3JhZGllbnQ+PC9kZWZzPgogPHJlY3Qgd2lkdGg9IjUxMiIgaGVpZ2h0PSI1MTIiIHJ4PSI2OCIgZmlsbD0idXJsKCNiaWxsaW5nLXRpbGUpIi8+CiA8ZyBmaWxsPSJub25lIiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIHN0cm9rZS13aWR0aD0iMjIiPgogPHBhdGggc3Ryb2tlPSIjZmZmZmZmIiBkPSJNMzM4IDIyM1YxMDdIMTI2VjM4OUwxNjMgMzU5IDE5OSAzODkgMjM0IDM1OU0xODMgMTcwSDI3OE0xODMgMjI5SDI0MCIvPgogPHBhdGggc3Ryb2tlPSIjZmZkMjVjIiBkPSJNMjc0IDM3NyAzODkgMjYyTTMwNyAyNjJIMzg5VjM0NCIvPgogPC9nPgo8L3N2Zz4K";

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
      // @powerhousedao/invoice package (PDF upload, Request Finance and Safe
      // payment mutations, which don't check the invoice or Billing's roles).
      // Fails the start if it stays registered.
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
        // Its own slug: Connect's local default drive is "powerhouse", and
        // Connect routes /d/<slug> to the first drive with that slug.
        slug: "billing",
        name: "Billing",
        icon: BILLING_DRIVE_ICON,
        preferredEditor: "billing",
      },
    ],
  },
};
