# Billing design system

[Open the interactive preview](index.html) · [Light](index.html?mode=light) · [Dark](index.html?mode=dark) · [Palette](index.html#foundations) · [Component library](index.html#components) · [Six Minds audit](COGNITIVE-AUDIT.md)

Open `index.html` directly. The showcase includes a local font, icons and fictional invoices. It works offline. Reset restores the sample records. Closing the page clears changes. The switch between Contributor, Finance, Admin and first-run Setup is a preview control.

## Billing inside Connect

[Full workspace in light mode](index.html?view=app&mode=light) · [Full workspace in dark mode](index.html?view=app&mode=dark)

[Administrator access in light mode](index.html?role=admin&view=app&mode=light) · [Administrator access in dark mode](index.html?role=admin&view=app&mode=dark) · [First-run setup in light mode](index.html?role=setup&view=app&mode=light) · [First-run setup in dark mode](index.html?role=setup&view=app&mode=dark)

The **Admin** role manages people, roles and activation on an already-active workspace. The **Setup** role walks first-run activation: name the workspace, assign the administrator, add the team and activate Billing. Until the workspace is activated, the setup operator sees Settings only — no finance navigation, search or invoice data.

The far-left rail belongs to Connect. The sample rail shows Billing alongside other Drive Apps, with Connect home, the Renown profile and global settings at the bottom. The live Drive App should render only the Billing sidebar and workspace inside the existing host. The rail and global controls here simulate Connect. They cannot sign in, create drives or launch other apps.

- **Billing sidebar** groups invoices, drafts, outstanding amounts and receipts for contributors. Finance gets Review and Payments. Agent and Billing Settings stay at the bottom. Collapse the sidebar with its toggle or Ctrl/Cmd + backslash. On phones open the menu.
- **Top bar** shows the current screen, centered search, New invoice for contributors, sync state where space allows, Ask the agent and Full view. Full view hides the design browser controls. Use the same button or Escape to exit.
- **Search** opens with Ctrl/Cmd + K or the search button. Type a name, work description, status, amount or invoice number. Select a result with the arrow keys and Enter. Escape returns to the previous task.
- **Ask the agent** opens a right-hand panel. Choose **Agent** in the sidebar for the same conversation at full width. On smaller screens the conversation uses the entire workspace. Try “How much is outstanding?” or “INV-008”. Open the referenced invoice directly. The demo uses local rules over fictional records and has no model or payment connection.
- **Privacy** keeps the preview’s search results and agent references scoped to the current role and storage connection. Changing either clears the conversation. Real implementations must enforce access on each server query, attachment, context source and agent tool. Any action that changes an invoice or moves funds requires its own authorization.

## Try a complete submission

1. **Contributor** — Alice opens INV-008, a $3,250 draft for Forma Studio. Choose **Review submission** and decide whether to include Timesheet.pdf alongside Invoice.pdf. Select **Submit for payment**.
2. **Finance** — Jeroen sees the published copy under **Review**. Check the recipient, amount and files. Return it with a reason or accept it. Acceptance alone moves no funds.
3. **Payments** — Open the accepted invoice, schedule the payment, then reopen it to simulate a verified transfer.
4. **Contributor** — Open the sent invoice and confirm receipt. Check **Receipts**. The invoice leaves the active finance queue.

Alice works with multiple organizations. Jeroen reviews only Forma Studio. In **Settings**, disconnect the example personal drive. Draft INV-008 disappears while device-only INV-003 stays. Reconnect to restore the synced example. Use Reset before this test if INV-008 is already submitted.

## Screen designs

| Screen            | Light                                | Dark                                | First decision                                 |
| ----------------- | ------------------------------------ | ----------------------------------- | ---------------------------------------------- |
| Billing workspace | [View](designs/workspace-light.png)  | [View](designs/workspace-dark.png)  | Which app and role am I using?                 |
| Search            | [View](designs/search-light.png)     | [View](designs/search-dark.png)     | Which result should I open?                    |
| Docked agent      | [View](designs/chat-light.png)       | [View](designs/chat-dark.png)       | Which invoices make up the answer?             |
| Full agent        | [View](designs/agent-light.png)      | [View](designs/agent-dark.png)      | What should I ask next?                        |
| Mobile menu       | [View](designs/drawer-light.png)     | [View](designs/drawer-dark.png)     | Where are the app and host controls?           |
| My invoices       | [View](designs/invoices-light.png)   | [View](designs/invoices-dark.png)   | What is still outstanding?                     |
| Review submission | [View](designs/submission-light.png) | [View](designs/submission-dark.png) | Which files can finance see?                   |
| Finance review    | [View](designs/finance-light.png)    | [View](designs/finance-dark.png)    | Accept or ask for a correction?                |
| Payments          | [View](designs/payments-light.png)   | [View](designs/payments-dark.png)   | Which approved invoices are ready to schedule? |
| Private storage   | [View](designs/storage-light.png)    | [View](designs/storage-dark.png)    | Where will my next draft live?                 |
| Mobile            | [View](designs/mobile-light.png)     | [View](designs/mobile-dark.png)     | Which invoice needs a closer look?             |

## Theme and palette

The interactive [Foundations](index.html#foundations) view shows both themes side by side. Choose any swatch to copy its hex value. Use the semantic token for the role it plays. The fixed accents come from Powerhouse. Each status has a separate readable ink and a subtle background.

| Use                    | Token             | Light     | Dark      |
| ---------------------- | ----------------- | --------- | --------- |
| Canvas                 | `--bl-canvas`     | `#F5F6F8` | `#101214` |
| Document surface       | `--bl-surface`    | `#FFFFFF` | `#1A1D22` |
| Text                   | `--bl-text`       | `#1C2128` | `#F3F5F7` |
| Secondary text         | `--bl-muted`      | `#5C6573` | `#BAC4D2` |
| Primary action         | `--bl-primary`    | `#32373B` | `#F3F5F7` |
| Selection text         | `--bl-link`       | `#135EB8` | `#92C8FF` |
| Draft and closed       | `--bl-slate`      | `#505B6A` | `#D0D8E3` |
| Review and sent        | `--bl-blue`       | `#175BB5` | `#9ACAFF` |
| Accepted and scheduled | `--bl-purple-ink` | `#643CAF` | `#D1B4FF` |
| Returned               | `--bl-amber`      | `#8D5004` | `#FFCC81` |
| Receipt confirmed      | `--bl-green`      | `#12683F` | `#8EE4B6` |
| Payment issue          | `--bl-red`        | `#AC302C` | `#FFA9A3` |

The [Billing icon](app-icon.svg) uses a white receipt and an amber payment arrow on a bright blue tile, so it stands out from Connect's grey drive icons. It is the same file as `hosts/connect/branding/billing-icon.svg`, which the Billing drives and the app's own `BillingIcon` use; a test keeps the copies identical. Its 512 × 512 canvas has a 68-unit corner radius. Exports are available at [512 px](app-icon.png) and [128 px](app-icon-128.png). Keep the line artwork decorative. Never use its shape to imply a financial trend.

### Layout and interaction

- Use Inter with a system fallback. Amounts use tabular figures and are right-aligned in the register. Use integer cents for the demo. In production respect the currency precision supported by the model.
- Space content on a 4 px grid. Keep the primary action beside the screen title. Reserve 44 px for touch controls. Use the selected navigation state and a labeled icon for every status.
- At 760 px and below, the sidebars open in a drawer. When the register has at most 665 px of space, its rows stack. The invoice detail retains the complete date and organization. At 580 px and below, outstanding income gets the full first row.
- **Outstanding** includes submitted and active payment stages until receipt. Exclude drafts and returned work. **Received** requires confirmation. **Closed** alone says nothing about settlement. Separate currencies before aggregating and compute totals only over authorized data.
- The demo uses a single USD display and a sample calendar. A real queue must distinguish eligible approvals, pending transfers and exceptions. Preserve the invoice number, recipient and selected files through review.
- Use visible keyboard focus and the native dialog. Escape returns to the opener when it remains available. Keep the amount and file disclosure visible before any commitment. Respect reduced motion.

## Files and regeneration

| File                                                                  | Responsibility                                                                                    |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| [tokens.css](tokens.css)                                              | Source for scoped color, typography, spacing, shape, focus and motion                             |
| [tokens.json](tokens.json)                                            | Generated shared defaults and per-theme values. CSS contains the adaptive rules and host aliases. |
| [components.tsx](components.tsx) and [components.css](components.css) | Buttons, segmented filters, dialogs, status chips, fields, panels and feedback                    |
| [vocabulary.ts](vocabulary.ts)                                        | Labels, icons, descriptions and tones for all ten Invoice v2 statuses                             |
| [shell.tsx](shell.tsx) and [shell.css](shell.css)                     | Connect preview rail, Billing navigation, responsive toolbar and workspace                        |
| [assistant.tsx](assistant.tsx)                                        | Keyboard search, docked and full-page chat, local example answers and invoice links               |
| [screens.tsx](screens.tsx)                                            | Fictional contributor and finance workflows, settings, responsive register and invoice details    |
| [showcase.tsx](showcase.tsx) and [showcase.css](showcase.css)         | Design browser, theme controls, layout examples, palette and guidance                             |
| [build.mjs](build.mjs)                                                | Type check, contrast checks, token export and offline browser bundle                              |
| [assets](assets/)                                                     | Local Inter Latin font and Inter, Lucide and React license notices                                |

From the Billing repository with dependencies installed, run the following to rebuild the preview.

```sh
node design-system/build.mjs
```

The script checks 21 foreground and background pairs per theme, checks each theme has the same keys, writes `tokens.json` and bundles `showcase.js` with Bun. Recheck the screen captures after changing the UI. The project build runs separately with `bun run build`. This local folder is ignored by Git and excluded from package declaration emission. Move the reusable components and tokens into tracked source before depending on them in a deployable app.

## Using the system in Connect

1. Keep the Drive App in `editors/`. Follow Billing’s installed Powerhouse guide for the drive editor contract. The drive owns navigation. Render the selected document editor via `children` and use the register when no document is open. Keep the source of each private or shared document explicit.
2. In the packaged app, import the scoped rules from the root `style.css` in the package layer. Use a `.billing` wrapper. With no theme override, it inherits Connect’s `.dark` and resolves common roles from `--card`, `--foreground`, `--primary`, `--primary-foreground`, `--border` and `--background`. The showcase uses `data-theme="light"` and `data-theme="dark"` for isolated comparisons. Preserve the host theme when rendering the Invoice editor and its popovers.
3. Prefer the published Invoice document model and registered editor. Keep Billing’s layouts, storage choices, submission service and finance rules in this repository. Implement a Billing-specific editor surface against the same model if the packaged editor exposes actions unsuitable for a private draft. Review PDF extraction and payment commands before enabling them.
4. Never turn the preview role switch or its filtering into an authorization mechanism. The prototype represents a linked draft and submission as a single visible row. Real publication creates a separate organization document. Verify current membership, ownership, authorized revision and payment eligibility on the server. Keep personal credentials, local history and unselected attachments private. See [the architecture](../docs/contributor-billing-architecture.md) and [authorization guide](../docs/powerhouse-authorization/references/authorization.md#contributor-billing-app).

### Invoice package decision

The [Vetra package](https://registry.vetra.io/@powerhousedao%2finvoice) version `2.0.1` declares the same `6.3.0-dev.24` Powerhouse peers installed in Billing. Its archive registers `powerhouse/invoice`, `powerhouse-invoice-editor` and `invoice-addon`. The `./editors` browser entry exports the registered module, which lazy-loads the shipped editor chunk. Avoid relying on `./editors/invoice-editor`, whose wildcard path resolves to an absent browser file in this archive. Use the registered editor and the public `@powerhousedao/invoice/document-models/invoice` entry for the model. The design prototype has no runtime dependency on Invoice.

Billing pins `@powerhousedao/invoice@2.0.1` in `package.json` and `powerhouse.config.json` with the local provider. `bun.lock` records the Vetra tarball. Use `bun install --frozen-lockfile` for a repeat install. The Connect production build includes the registered editor. A browser smoke test loaded the built module and its editor chunk, and a model test created, edited and serialized a v2 draft.

Before enabling payments, exercise the editor under the selected-document provider in Connect. Test a saved invoice through reopen, dark mode and every restricted action. Verify authorization on the add-on independently of editor controls.

## References

- The Powerhouse brand guide and colors in `design-systems/powerhouse/` informed the neutral action and status accents. The Connect sample in `design-systems/connect/` is a placeholder. The active source for theme behavior is `@powerhousedao/design-system/theme.css` installed with Billing.
- The [Power BD design system](https://github.com/powerhouse-inc/power-bd/tree/93d449477dde182622481089da24606758a03f5b/design-system) informed the offline browser, theme comparisons, scoped tokens and interaction audit.
- The Power BD sidebar, top bar, search palette and chat dock informed the workspace. Its app tile and the workflow and vault tiles from the sibling Knowledge Vault project appear in the preview rail. PH Atelier uses a placeholder.
- The sibling Invoice repository’s `style.css`, `editors/invoice-editor/`, and `document-models/invoice/v2/modules/transitions.ts` informed field behavior, controls and status meaning.
- [Six Minds audit](COGNITIVE-AUDIT.md) records the audience, three design concepts, decisions and proposed usability tasks. UI/UX Pro Max informed the filterable register, responsive detail view and accessibility checks. The React examples derive totals and filters from the current records.
