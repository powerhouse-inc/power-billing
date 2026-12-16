// @ts-check
// Static projection of powerhouse.config.json — only that import is allowed;
// runtime behavior lives in the runner module named below.
import config from "../../powerhouse.config.json" with { type: "json" };

// Billing: the default drive's icon, the same data URI as
// hosts/switchboard/host.js. Inlined because a host file may import only
// powerhouse.config.json and other host files; it is
// hosts/connect/branding/billing-icon.svg, base64 encoded, and
// editors/billing/lib/billing-icon.test.ts keeps the three equal.
const BILLING_DRIVE_ICON =
  "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI1MTIiIGhlaWdodD0iNTEyIiB2aWV3Qm94PSIwIDAgNTEyIDUxMiIgaWQ9ImJpbGxpbmctYXBwLWljb24iPgogPHRpdGxlPkJpbGxpbmc8L3RpdGxlPgogPGRlZnM+PGxpbmVhckdyYWRpZW50IGlkPSJiaWxsaW5nLXRpbGUiIHgxPSIwIiB5MT0iMCIgeDI9IjEiIHkyPSIxIj4KIDxzdG9wIHN0b3AtY29sb3I9IiM1Y2I0ZmYiLz48c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiMxZjZmZTUiLz4KIDwvbGluZWFyR3JhZGllbnQ+PC9kZWZzPgogPHJlY3Qgd2lkdGg9IjUxMiIgaGVpZ2h0PSI1MTIiIHJ4PSI2OCIgZmlsbD0idXJsKCNiaWxsaW5nLXRpbGUpIi8+CiA8ZyBmaWxsPSJub25lIiBzdHJva2UtbGluZWNhcD0icm91bmQiIHN0cm9rZS1saW5lam9pbj0icm91bmQiIHN0cm9rZS13aWR0aD0iMjIiPgogPHBhdGggc3Ryb2tlPSIjZmZmZmZmIiBkPSJNMzM4IDIyM1YxMDdIMTI2VjM4OUwxNjMgMzU5IDE5OSAzODkgMjM0IDM1OU0xODMgMTcwSDI3OE0xODMgMjI5SDI0MCIvPgogPHBhdGggc3Ryb2tlPSIjZmZkMjVjIiBkPSJNMjc0IDM3NyAzODkgMjYyTTMwNyAyNjJIMzg5VjM0NCIvPgogPC9nPgo8L3N2Zz4K";

/** @satisfies {PHHost} */
export default {
  name: "billing-connect",

  // `ph run connect` (sugar: `ph connect` once hosts are active) imports
  // and calls this module. Options here are consumed by the runner and never
  // emitted into the runtime config.
  runner: {
    module: "@powerhousedao/ph-cli/runners/connect",
    port: config.studio?.port ?? 3000, // referenced — the value stays in powerhouse.config.json

    // THE COMPOSITION — presence is activation (no feature flags behind
    // these lines). The generic shell is Connect's chrome: sidebar, home,
    // /d/ URLs, drive management. It OWNS the drive-chrome toggles — passed in
    // its `config` here. Removing the entry turns those toggles OFF (live
    // today — no add-drive affordance). NOTE: it does not yet unmount the
    // chrome UI itself; gating the shell on this plugin ("go headless / swap
    // your own shell") is on the roadmap. The explorer's icons (drive
    // fallbacks, folder, document, per-type documents) and the home screen's
    // background (its layers, from connect.home) are this plugin's too.
    // Branding is NOT a plugin: it is the core connect.branding block (appName,
    // icon, loader; null = default), handed to the runtime whole in
    // `config`.
    plugins: [
      {
        module: "@powerhousedao/connect/plugins/generic",
        // A key only for what powerhouse.config.json sets (a host value is
        // never undefined); the plugin has a default for the rest.
        config: {
          ...(config.connect?.drives?.allowAddDrive !== undefined
            ? { allowAddDrive: config.connect?.drives?.allowAddDrive }
            : {}),
          ...(config.connect?.drives?.sections !== undefined
            ? { sections: config.connect?.drives?.sections }
            : {}),
          ...(config.connect?.drives?.icons !== undefined
            ? { icons: config.connect?.drives?.icons }
            : {}),
          ...(config.connect?.home?.background !== undefined
            ? { homeBackground: config.connect?.home?.background }
            : {}),
        },
      },
    ],
  },

  // handed to the runtime whole: the connect.* block, projected unchanged
  config: config.connect ?? {},

  profile: {
    appId: "inc.powerhouse.connect.billing",
    name: "billing",
  },

  // Standalone Connect runs its OWN reactor (reactorClient derived from the
  // backends below — a lone `worker` backend → the worker reactor, PGlite in
  // a SharedWorker). The default drive lives in the tab's reactor. The
  // cli/desktop compounds re-point this same drive at the switchboard instead
  // — see those hosts. `protocol` is single-sourced from the connect.reactor
  // block both this host and the switchboard read, so they cannot diverge.
  reactor: {
    protocol: config.connect?.reactor ?? {},
    backends: {
      main: { kind: "worker" },
    },
    drives: [
      {
        slug: "powerhouse",
        name: "Billing",
        preferredEditor: "billing",
        icon: BILLING_DRIVE_ICON,
      },
    ],
  },
};
