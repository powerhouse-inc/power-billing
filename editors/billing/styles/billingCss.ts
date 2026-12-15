/**
 * Scoped Billing design system stylesheet.
 * Ported from the approved Billing design system (tokens, components, shell,
 * access, and responsive register layouts) and scoped strictly under `.billing`
 * so it inherits Connect's light/dark theme and never leaks into Connect chrome
 * or embedded Invoice editors (`.bl-invoice-embed`).
 */
export const BILLING_CSS = `
/* ==========================================================================
   Tokens
   ========================================================================== */
.billing {
  --bl-font: "Inter Variable", Inter, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  --bl-mono: ui-monospace, "SFMono-Regular", Consolas, monospace;
  --bl-caption: 0.75rem;
  --bl-small: 0.8125rem;
  --bl-body: 0.875rem;
  --bl-lead: 1rem;
  --bl-title: 1.25rem;
  --bl-heading: 1.75rem;
  --bl-display: 2rem;
  --bl-1: 4px;
  --bl-2: 8px;
  --bl-3: 12px;
  --bl-4: 16px;
  --bl-5: 20px;
  --bl-6: 24px;
  --bl-8: 32px;
  --bl-10: 40px;
  --bl-12: 48px;
  --bl-control: 40px;
  --bl-radius-sm: 6px;
  --bl-radius: 10px;
  --bl-radius-lg: 16px;
  --bl-fast: 140ms;
  --bl-enter: 200ms;
  --bl-ease: cubic-bezier(0.2, 0.7, 0.2, 1);
  --bl-progress: #329dff;
  --bl-success: #4fc86f;
  --bl-warning: #ffa132;
  --bl-destructive: #ea4335;
  --bl-purple: #8e55ea;
  --bl-cyan: #00d4ff;
  --bl-violet: #7a3aff;
}

.billing,
.billing [data-theme="light"],
.billing[data-theme="light"] {
  color-scheme: light;
  --bl-canvas: #f5f6f8;
  --bl-surface: #ffffff;
  --bl-rail: #fafbfc;
  --bl-soft: #f1f3f6;
  --bl-text: #1c2128;
  --bl-muted: #5c6573;
  --bl-line: #e3e7ed;
  --bl-field: #828b98;
  --bl-primary: #32373b;
  --bl-on-primary: #ffffff;
  --bl-hover: #181d23;
  --bl-link: #135eb8;
  --bl-selected: #e8f1ff;
  --bl-ring: #126acf;
  --bl-slate: #505b6a;
  --bl-slate-bg: #eef1f5;
  --bl-blue: #175bb5;
  --bl-blue-bg: #e8f2ff;
  --bl-amber: #8d5004;
  --bl-amber-bg: #fff2dc;
  --bl-green: #12683f;
  --bl-green-bg: #dff7e9;
  --bl-red: #ac302c;
  --bl-red-bg: #ffebe9;
  --bl-purple-ink: #643caf;
  --bl-purple-bg: #f0eaff;
  --bl-tint: #edf5ff;
  --bl-tint-end: #eaeaff;
  --bl-wave: #6b83ff;
  --bl-shadow: 0 2px 4px #18264a06, 0 12px 32px #18264a06;
  --bl-overlay: #0e172c60;
}

.dark .billing,
.billing.dark,
.billing [data-theme="dark"],
.billing[data-theme="dark"] {
  color-scheme: dark;
  --bl-canvas: #101214;
  --bl-surface: #1a1d22;
  --bl-rail: #16191e;
  --bl-soft: #272d35;
  --bl-text: #f3f5f7;
  --bl-muted: #bac4d2;
  --bl-line: #343b46;
  --bl-field: #8795a7;
  --bl-primary: #f3f5f7;
  --bl-on-primary: #101214;
  --bl-hover: #dbe4f3;
  --bl-link: #92c8ff;
  --bl-selected: #203957;
  --bl-ring: #72bbff;
  --bl-slate: #d0d8e3;
  --bl-slate-bg: #2e353f;
  --bl-blue: #9acaff;
  --bl-blue-bg: #193858;
  --bl-amber: #ffcc81;
  --bl-amber-bg: #422f1b;
  --bl-green: #8ee4b6;
  --bl-green-bg: #173c31;
  --bl-red: #ffa9a3;
  --bl-red-bg: #4a262b;
  --bl-purple-ink: #d1b4ff;
  --bl-purple-bg: #382955;
  --bl-tint: #1b2c41;
  --bl-tint-end: #2e2b51;
  --bl-wave: #a195ff;
  --bl-shadow: 0 8px 26px #0002;
  --bl-overlay: #05070ad0;
}

.billing:not([data-theme]) {
  --bl-surface: var(--card, light-dark(#fff, #1a1d22));
  --bl-text: var(--foreground, light-dark(#1c2128, #f3f5f7));
  --bl-primary: var(--primary, light-dark(#32373b, #f3f5f7));
  --bl-on-primary: var(--primary-foreground, light-dark(#fff, #101214));
  --bl-line: var(--border, light-dark(#e3e7ed, #343b46));
  --bl-rail: var(--background, light-dark(#fafbfc, #16191e));
}

@media (prefers-reduced-motion: reduce) {
  .billing {
    --bl-fast: 0ms;
    --bl-enter: 0ms;
  }
  .billing .bl-spin {
    animation: none;
  }
}

@media (pointer: coarse) {
  .billing {
    --bl-control: 44px;
  }
}

/* ==========================================================================
   Base & Primitives
   ========================================================================== */
.billing,
.billing * {
  box-sizing: border-box;
}

.billing {
  font: 400 var(--bl-body)/1.5 var(--bl-font);
  color: var(--bl-text);
  background: var(--bl-surface);
  -webkit-font-smoothing: antialiased;
  overflow-wrap: anywhere;
  height: 100%;
  min-height: 100%;
  width: 100%;
  display: flex;
  flex-direction: column;
}

.billing :where(h1, h2, h3, p, dl, dd):not(.bl-invoice-embed *) {
  margin: 0;
}

.billing :where(h1, h2, h3):not(.bl-invoice-embed *) {
  font-weight: 640;
  letter-spacing: -0.035em;
  line-height: 1.24;
  text-wrap: balance;
}

.billing h1:not(.bl-invoice-embed *) {
  font-size: var(--bl-heading);
}

.billing h2:not(.bl-invoice-embed *) {
  font-size: var(--bl-title);
}

.billing h3:not(.bl-invoice-embed *) {
  font-size: var(--bl-lead);
}

.billing :where(input, button, select, textarea):not(.bl-invoice-embed *) {
  font: inherit;
  color: inherit;
  min-width: 0;
}

.billing button:not(.bl-invoice-embed *) {
  border: 0;
  background: none;
  cursor: pointer;
  touch-action: manipulation;
  transition:
    background-color var(--bl-fast),
    color var(--bl-fast);
}

.billing button:not(.bl-invoice-embed *):disabled {
  opacity: 0.52;
  cursor: not-allowed;
}

.billing a:not(.bl-invoice-embed *) {
  color: var(--bl-link);
  text-underline-offset: 3px;
}

.billing svg.lucide:not(.bl-invoice-embed *) {
  width: var(--bl-icon, 18px);
  height: var(--bl-icon, 18px);
  flex: none;
  stroke-width: 1.8;
}

.billing :focus-visible {
  outline: 3px solid var(--bl-ring);
  outline-offset: 2px;
}

.billing .bl-muted,
.billing .bl-note {
  color: var(--bl-muted);
  font-size: var(--bl-small);
}

.billing .bl-mono {
  font-family: var(--bl-mono);
  font-size: var(--bl-caption);
}

.billing .bl-row,
.billing .bl-between,
.billing .bl-stack,
.billing .bl-actions {
  display: flex;
  align-items: center;
  gap: var(--bl-2);
  min-width: 0;
}

.billing .bl-stack {
  flex-direction: column;
  align-items: stretch;
  gap: var(--bl-4);
}

.billing .bl-between,
.billing .bl-actions {
  flex-wrap: wrap;
  justify-content: space-between;
}

.billing .bl-actions {
  justify-content: flex-end;
  margin-top: var(--bl-2);
}

.billing .bl-money {
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.025em;
  font-weight: 600;
  white-space: nowrap;
}

.billing .bl-btn,
.billing .bl-segment button,
.billing .bl-nav {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--bl-2);
  min-height: var(--bl-control);
  padding: 0 var(--bl-4);
  font-weight: 550;
  letter-spacing: -0.01em;
  border-radius: var(--bl-radius);
  line-height: 1.3;
}

.billing .bl-btn {
  border: 1px solid var(--bl-line);
  background: var(--bl-surface);
  box-shadow: 0 1px 2px #12182208;
}

.billing .bl-btn[data-kind="quiet"] {
  background: transparent;
  border-color: transparent;
  box-shadow: none;
  padding-inline: var(--bl-2);
  color: var(--bl-muted);
}

.billing .bl-btn[aria-label]:has(svg:only-child) {
  min-width: var(--bl-control);
  padding: 0;
}

.billing .bl-btn:not(:disabled):hover {
  background: var(--bl-soft);
  color: var(--bl-text);
}

.billing .bl-btn[data-kind="primary"] {
  background: var(--bl-primary);
  border-color: transparent;
  color: var(--bl-on-primary);
}

.billing .bl-btn[data-kind="primary"]:hover:not(:disabled) {
  background: var(--bl-hover);
  color: var(--bl-on-primary);
}

.billing .bl-btn[data-kind="danger"] {
  background: var(--bl-red-bg);
  color: var(--bl-red);
  border-color: transparent;
}

.billing .bl-btn[data-kind="danger"]:hover:not(:disabled) {
  filter: brightness(0.96);
}

.billing .bl-segment {
  display: flex;
  align-items: center;
  background: var(--bl-soft);
  border-radius: var(--bl-radius);
  padding: 3px;
  width: fit-content;
  max-width: 100%;
  flex-wrap: wrap;
}

.billing .bl-segment button {
  border-radius: calc(var(--bl-radius) - 3px);
  min-height: calc(var(--bl-control) - 6px);
  color: var(--bl-muted);
  font-size: var(--bl-small);
  padding: 0 var(--bl-3);
}

.billing .bl-segment button:hover {
  color: var(--bl-text);
}

.billing .bl-segment button[aria-pressed="true"] {
  background: var(--bl-surface);
  color: var(--bl-text);
  box-shadow: 0 1px 4px #17243822;
}

.billing label:not(.bl-invoice-embed *) {
  display: grid;
  gap: 6px;
  min-width: 0;
  font-size: var(--bl-small);
  font-weight: 550;
}

.billing :where(input:not([type="checkbox"], [type="radio"]), select, textarea):not(.bl-invoice-embed *) {
  background: var(--bl-surface);
  color: var(--bl-text);
  font-size: var(--bl-body);
  font-weight: 400;
  border-radius: var(--bl-radius);
  border: 1px solid var(--bl-field);
  min-height: var(--bl-control);
  width: 100%;
  padding: var(--bl-2) var(--bl-3);
}

.billing input:not(.bl-invoice-embed *)::placeholder,
.billing textarea:not(.bl-invoice-embed *)::placeholder {
  color: var(--bl-muted);
}

.billing .bl-check {
  display: flex;
  align-items: center;
  gap: var(--bl-2);
  min-height: var(--bl-control);
  cursor: pointer;
}

.billing .bl-check input {
  width: 18px;
  height: 18px;
  accent-color: var(--bl-link);
  margin: 0;
}

.billing .bl-badge,
.billing .bl-callout {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--ink);
  background: var(--fill);
  font-size: var(--bl-caption);
  font-weight: 550;
  border-radius: 99px;
  padding: 4px 10px;
  white-space: nowrap;
  --bl-icon: 14px;
  line-height: 1.4;
}

.billing .bl-callout {
  display: flex;
  align-items: flex-start;
  gap: var(--bl-2);
  white-space: normal;
  padding: var(--bl-3) var(--bl-4);
  border-radius: var(--bl-radius);
  line-height: 1.55;
  font-size: var(--bl-small);
  font-weight: 450;
  --bl-icon: 17px;
}

.billing .bl-callout svg {
  margin-top: 2px;
}

.billing [data-tone="slate"] {
  --ink: var(--bl-slate);
  --fill: var(--bl-slate-bg);
}

.billing [data-tone="green"] {
  --ink: var(--bl-green);
  --fill: var(--bl-green-bg);
}

.billing [data-tone="amber"] {
  --ink: var(--bl-amber);
  --fill: var(--bl-amber-bg);
}

.billing [data-tone="purple"] {
  --ink: var(--bl-purple-ink);
  --fill: var(--bl-purple-bg);
}

.billing [data-tone="red"] {
  --ink: var(--bl-red);
  --fill: var(--bl-red-bg);
}

.billing [data-tone="blue"] {
  --ink: var(--bl-blue);
  --fill: var(--bl-blue-bg);
}

.billing .bl-panel,
.billing .bl-dialog {
  background: var(--bl-surface);
  color: var(--bl-text);
  border: 1px solid var(--bl-line);
  border-radius: var(--bl-radius-lg);
  padding: var(--bl-6);
  min-width: 0;
}

.billing .bl-dialog {
  width: min(520px, calc(100% - 24px));
  max-width: none;
  max-height: 92dvh;
  margin: auto;
  box-shadow: var(--bl-shadow);
  animation: bl-open var(--bl-enter) var(--bl-ease);
}

.billing .bl-dialog-wide {
  width: min(640px, calc(100% - 24px));
}

.billing .bl-dialog::backdrop {
  background: var(--bl-overlay);
}

.billing .bl-dialog > .bl-between {
  margin-bottom: var(--bl-4);
}

.billing .bl-dialog .bl-between h2 {
  flex: 1;
}

.billing .bl-dialog dt,
.billing .bl-properties dt {
  color: var(--bl-muted);
  font-size: var(--bl-small);
}

.billing .bl-dialog dd,
.billing .bl-properties dd {
  font-weight: 550;
  text-align: right;
}

.billing .bl-properties > div {
  display: grid;
  grid-template-columns: 1fr 1.5fr;
  gap: var(--bl-3);
  border-bottom: 1px solid var(--bl-line);
  padding: var(--bl-3) 0;
}

@keyframes bl-open {
  from {
    transform: translateY(8px);
    opacity: 0;
  }
}

/* ==========================================================================
   Shell (Billing sidebar + top bar + main pane + docked/full Agent)
   ========================================================================== */
.billing .bl-shell {
  display: flex;
  flex: 1;
  min-height: 0;
  height: 100%;
  isolation: isolate;
  overflow: hidden;
  background: var(--bl-surface);
  --bl-icon: 17px;
}

.billing .ba-side,
.billing .ba-body,
.billing .ba-agent {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.billing .ba-brand button,
.billing .ba-bar button,
.billing .ba-chathead button,
.billing .ba-composer button {
  display: inline-flex;
  justify-content: center;
  align-items: center;
  gap: 6px;
  min-width: 32px;
  min-height: 32px;
  border-radius: 6px;
  color: var(--bl-muted);
  padding: 4px;
}

.billing .ba-brand button:hover,
.billing .ba-bar button:hover,
.billing .ba-chathead button:hover,
.billing .ba-side .bl-nav:hover,
.billing .ba-link:hover,
.billing .ba-prompts button:hover {
  background: var(--bl-soft);
  color: var(--bl-text);
}

.billing .ba-side {
  background: color-mix(in srgb, var(--bl-soft) 80%, var(--bl-surface));
  width: 220px;
  padding: 0 8px 8px;
  border-right: 1px solid var(--bl-line);
  flex-shrink: 0;
  overflow-y: auto;
}

.billing .ba-brand {
  display: flex;
  gap: 9px;
  align-items: center;
  padding: 0 6px;
  min-height: 56px;
  margin-bottom: 4px;
}

.billing .ba-brand strong {
  letter-spacing: -0.02em;
  font-weight: 650;
  font-size: var(--bl-lead);
}

.billing .ba-brand button {
  margin-left: auto;
}

.billing .ba-side nav,
.billing .ba-foot {
  display: grid;
  gap: 2px;
  grid-template-columns: minmax(0, 1fr);
}

.billing .ba-nav-section {
  font-size: var(--bl-caption);
  font-weight: 550;
  color: var(--bl-muted);
  padding: 12px 10px 4px;
}

.billing .ba-foot {
  margin-top: auto;
  padding-top: 8px;
  border-top: 1px solid var(--bl-line);
}

.billing .ba-side nav {
  margin-bottom: 12px;
}

.billing .ba-side .bl-nav {
  --bl-icon: 16px;
  justify-content: flex-start;
  gap: 10px;
  padding: 0 10px;
  color: var(--bl-muted);
  min-height: 35px;
  font-weight: 490;
  border-radius: 6px;
  white-space: nowrap;
}

.billing .ba-side .bl-nav[aria-current],
.billing .ba-side .bl-nav:hover {
  background: color-mix(in srgb, var(--bl-text) 8%, transparent);
  color: var(--bl-text);
}

.billing .ba-side small {
  margin-left: auto;
  font-size: var(--bl-caption);
  font-weight: 430;
  color: var(--bl-muted);
}

.billing .ba-collapsed .ba-side {
  width: 58px;
}

.billing .ba-collapsed .ba-side :is(strong, .ba-brand-icon, small, span, .ba-nav-section) {
  display: none;
}

.billing .ba-collapsed .ba-brand,
.billing .ba-collapsed .bl-nav {
  justify-content: center;
  padding: 0;
}

.billing .ba-collapsed .ba-brand button {
  margin: 0;
}

.billing .ba-collapsed .ba-side:has(button:focus-visible) .bl-nav:focus-visible {
  outline-offset: 0;
}

.billing .ba-body {
  flex: 1;
  container: body / inline-size;
  min-height: 0;
}

.billing .ba-bar {
  display: grid;
  grid-template-columns: 1fr minmax(250px, 36%) 1fr;
  gap: 12px;
  min-height: 56px;
  align-items: center;
  padding: 0 14px 0 20px;
  border-bottom: 1px solid var(--bl-line);
  --bl-icon: 16px;
  font-size: var(--bl-small);
  color: var(--bl-text);
}

.billing .ba-crumb {
  font-size: var(--bl-body);
  font-weight: 490;
}

.billing .ba-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  white-space: nowrap;
}

.billing .ba-bar .ba-search {
  background: var(--bl-rail);
  padding: 4px 7px 4px 10px;
  border: 1px solid var(--bl-line);
  min-height: 32px;
  gap: 5px;
  max-width: 460px;
  width: 100%;
  justify-self: center;
}

.billing .ba-search span {
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  margin-right: auto;
}

.billing .ba-search kbd {
  font: 500 11px var(--bl-font);
  padding: 2px 4px;
  line-height: 1.1;
  border-radius: 4px;
  border: 1px solid var(--bl-line);
  background: var(--bl-surface);
}

.billing .ba-sync {
  font-size: var(--bl-caption);
  display: flex;
  align-items: center;
  gap: 5px;
  color: var(--bl-muted);
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.billing .ba-star {
  display: inline-grid;
  place-items: center;
  background: linear-gradient(135deg, #0babe9, #445cff 60%, var(--bl-violet));
  color: white;
  width: 21px;
  height: 21px;
  border-radius: 6px;
  --bl-icon: 14px;
}

.billing .ba-actions .ba-ask {
  background: var(--bl-surface);
  color: var(--bl-text);
  padding: 4px 9px 4px 5px;
  font-weight: 550;
  border: 1px solid var(--bl-line);
  box-shadow: 0 1px 2px #12182209;
}

.billing .ba-bar .ba-ask[aria-expanded="true"] {
  background: var(--bl-selected);
  border-color: var(--bl-link);
}

.billing .ba-create {
  font-weight: 520;
  color: var(--bl-text);
}

.billing .ba-panes {
  display: flex;
  min-height: 0;
  flex: 1;
}

.billing .ba-scroll {
  flex: 1;
  min-width: 0;
  overflow: auto;
  container: work / inline-size;
  overscroll-behavior: contain;
}

.billing .ba-scroll .bl-content {
  padding: 22px clamp(20px, 5cqw, 76px) 44px;
  max-width: 1360px;
  margin: auto;
  min-width: 0;
}

.billing .bl-content .bl-title h1,
.billing .bl-settings h1 {
  font-size: var(--bl-display);
  letter-spacing: -0.045em;
}

.billing .bl-title {
  min-height: 40px;
  margin-bottom: 20px;
}

/* ==========================================================================
   Summary, Toolbar, Register Table & Empty States
   ========================================================================== */
.billing .bl-summary {
  position: relative;
  isolation: isolate;
  overflow: hidden;
  display: grid;
  grid-template-columns: 1fr 1fr 1fr;
  border-radius: 14px;
  background: linear-gradient(112deg, var(--bl-tint) 25%, var(--bl-tint-end));
  padding: 24px 0;
}

.billing .bl-lines {
  position: absolute;
  z-index: -1;
  bottom: -2%;
  right: 0;
  width: 54%;
  height: 90%;
  stroke: var(--bl-wave);
  stroke-width: 1;
  opacity: 0.38;
  fill: none;
  mask-image: linear-gradient(100deg, transparent 12%, #0002 50%, #000 92%);
}

.billing .bl-summary > div {
  padding: 0 2.4cqw;
  min-width: 0;
}

.billing .bl-summary > div + div {
  border-left: 1px solid color-mix(in srgb, var(--bl-muted) 18%, transparent);
}

.billing .bl-summary .bl-row {
  font-weight: 520;
  letter-spacing: -0.016em;
}

.billing .bl-summary [data-tone] {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border-radius: 50%;
  background: var(--bl-surface);
  color: var(--ink);
  --bl-icon: 16px;
}

.billing .bl-summary .bl-money {
  margin: 8px 0 2px;
  line-height: 1.28;
  letter-spacing: -0.045em;
  font-size: clamp(1.25rem, 2.2cqw, 1.9rem);
  font-weight: 630;
  white-space: normal;
}

.billing .bl-summary-multi {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 8px 0 2px;
}

.billing .bl-summary-multi .bl-money {
  margin: 0;
  font-size: clamp(1.05rem, 1.8cqw, 1.45rem);
}

.billing .bl-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin: 28px 0 16px;
  flex-wrap: wrap;
}

.billing .bl-toolbar h3 span {
  margin-left: 6px;
  font-weight: 470;
}

.billing .bl-toolbar .ba-status,
.billing .bl-toolbar .bl-sort select {
  width: auto;
  min-height: 34px;
  font-size: var(--bl-small);
  padding-block: 5px;
  border-radius: 7px;
  border-color: var(--bl-line);
  field-sizing: content;
}

.billing .bl-toolbar > .bl-row {
  flex-wrap: wrap;
}

.billing .bl-sort {
  position: relative;
  display: flex;
  align-items: center;
  color: var(--bl-muted);
  --bl-icon: 16px;
}

.billing .bl-sort svg {
  position: absolute;
  left: 12px;
  pointer-events: none;
}

.billing .bl-sort select {
  padding-left: 36px;
  appearance: none;
  cursor: pointer;
  font-weight: 540;
  color: var(--bl-text);
  min-width: 110px;
}

.billing .bl-table {
  width: 100%;
  border-collapse: collapse;
  text-align: left;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.01em;
}

.billing .bl-table th {
  background: var(--bl-rail);
  color: var(--bl-muted);
  font-weight: 500;
  font-size: var(--bl-caption);
  padding: 12px 8px;
  white-space: nowrap;
}

.billing .bl-table th:first-child {
  border-radius: 8px 0 0 8px;
}

.billing .bl-table th:last-child {
  border-radius: 0 8px 8px 0;
}

.billing .bl-table :is(td, th):first-child {
  padding-left: 16px;
}

.billing .bl-table :is(td, th):nth-child(5) {
  text-align: right;
}

.billing .bl-table tr {
  position: relative;
}

.billing .bl-table td {
  padding: 6px 8px;
  border-bottom: 1px solid var(--bl-line);
  height: 54px;
}

.billing .bl-table td:nth-child(3),
.billing .bl-table td:last-child {
  color: var(--bl-muted);
  font-size: var(--bl-small);
}

.billing .bl-table td:last-child {
  text-align: right;
  width: 5%;
  padding-right: 12px;
  --bl-icon: 16px;
}

.billing .bl-table td:first-child svg,
.billing .bl-table td:last-child svg {
  vertical-align: middle;
  color: var(--bl-muted);
}

.billing .bl-table td:first-child svg + svg {
  --bl-icon: 13px;
}

.billing .bl-table td:first-child button {
  white-space: nowrap;
  font-weight: 580;
  padding: 0;
  min-height: 38px;
  letter-spacing: -0.01em;
}

.billing .bl-table button:after {
  content: "";
  position: absolute;
  inset: 0;
  cursor: pointer;
}

.billing .bl-table tr:last-child td {
  border-bottom: 0;
}

.billing .bl-table tbody tr:is(:hover, :focus-within) {
  background: var(--bl-rail);
}

.billing .bl-table tbody tr:hover button {
  color: var(--bl-link);
}

.billing .bl-cell-sub {
  display: block;
  font-size: var(--bl-caption);
  color: var(--bl-muted);
  font-weight: 400;
}

.billing .bl-content [role="status"]:not(:empty) {
  margin-bottom: 16px;
}

.billing .bl-empty {
  display: grid;
  justify-items: center;
  gap: 14px;
  padding: 56px 10px;
  --bl-icon: 32px;
  text-align: center;
}

.billing .bl-settings {
  max-width: 980px;
  margin: auto;
}

.billing .bl-settings-narrow {
  max-width: 680px;
}

/* ==========================================================================
   Invoice Page Shell (DraftEditor & PublishedInvoice wrapper)
   ========================================================================== */
.billing .bl-doc-shell {
  display: flex;
  flex-direction: column;
  gap: var(--bl-4);
  max-width: 1120px;
  margin: auto;
}

.billing .bl-doc-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--bl-3);
  padding-bottom: var(--bl-3);
  border-bottom: 1px solid var(--bl-line);
}

.billing .bl-doc-actions-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--bl-3);
  padding: var(--bl-4);
  background: var(--bl-rail);
  border: 1px solid var(--bl-line);
  border-radius: var(--bl-radius-lg);
}

.billing .bl-field-error {
  color: var(--bl-red);
  font-size: var(--bl-caption);
  font-weight: 500;
}

.billing [aria-invalid="true"]:not(.bl-invoice-embed *) {
  border-color: var(--bl-red);
}

.billing .bl-invoice-embed {
  background: var(--bl-surface);
  border: 1px solid var(--bl-line);
  border-radius: var(--bl-radius-lg);
  overflow: clip;
  min-height: 360px;
}

/* ==========================================================================
   Search Palette & Local Read-Only Agent
   ========================================================================== */
.billing .ba-find {
  position: relative;
  display: flex;
  align-items: center;
  margin-bottom: 10px;
}

.billing .ba-find svg {
  position: absolute;
  left: 12px;
  color: var(--bl-muted);
}

.billing .ba-find input {
  padding-left: 40px;
}

.billing .ba-results {
  overflow: auto;
  max-height: min(46dvh, 410px);
  margin-bottom: 12px;
  overscroll-behavior: contain;
}

.billing .ba-results button,
.billing .ba-prompts button,
.billing .ba-link {
  padding: 10px;
  display: flex;
  align-items: center;
  width: 100%;
  text-align: left;
  gap: 10px;
  min-height: 44px;
  border-radius: 8px;
}

.billing .ba-results button[aria-selected="true"] {
  background: var(--bl-selected);
  color: var(--bl-link);
}

.billing .ba-results button:hover {
  box-shadow: inset 0 0 0 1px var(--bl-ring);
}

.billing .ba-results button > :nth-child(2),
.billing .ba-link > span {
  flex: 1;
  font-weight: 550;
}

.billing .ba-results small,
.billing .ba-link small {
  display: block;
  color: var(--bl-muted);
  font-weight: 400;
  font-size: var(--bl-caption);
}

.billing .ba-agent {
  width: clamp(314px, 30cqw, 400px);
  background: var(--bl-surface);
  border-left: 1px solid var(--bl-line);
  font-size: var(--bl-body);
}

.billing .ba-agent.ba-full {
  width: 100%;
  border: 0;
}

.billing .ba-chathead {
  display: flex;
  align-items: center;
  padding: 10px 12px 10px 18px;
  font-weight: 610;
  border-bottom: 1px solid var(--bl-line);
  gap: 3px;
}

.billing .ba-chathead > span {
  margin-right: auto;
}

.billing .ba-inner {
  width: min(100%, 740px);
  margin-inline: auto;
  padding: 20px;
}

.billing .ba-chat-body {
  overflow-y: auto;
  flex: 1;
  overscroll-behavior: contain;
}

.billing .ba-chat-body h2 {
  margin: 24px 0 8px;
}

.billing .ba-prompts {
  display: grid;
  gap: 8px;
  margin-top: 24px;
}

.billing .ba-prompts button,
.billing .ba-link {
  justify-content: space-between;
  font-size: var(--bl-small);
  border: 1px solid var(--bl-line);
}

.billing .ba-turn {
  display: grid;
  gap: 12px;
  margin: 18px 0;
}

.billing .ba-turn > p:first-child {
  background: var(--bl-soft);
  width: fit-content;
  justify-self: end;
  padding: 10px 14px;
  border-radius: 14px 14px 2px 14px;
  max-width: 95%;
  white-space: pre-wrap;
}

.billing .ba-turn > .bl-row {
  font-weight: 600;
  font-size: var(--bl-small);
}

.billing .ba-composer {
  padding: 12px 16px 16px;
}

.billing .ba-composer form {
  border: 1px solid var(--bl-field);
  border-radius: 14px;
  padding: 10px;
}

.billing .ba-composer form:focus-within {
  border-color: var(--bl-ring);
  box-shadow: 0 0 0 2px var(--bl-selected);
}

.billing .ba-composer form textarea {
  resize: none;
  border: 0;
  outline: none;
  padding: 4px;
  font-size: var(--bl-body);
}

.billing .ba-composer form textarea:focus-visible {
  outline: none;
}

.billing .ba-composer button {
  background: var(--bl-primary);
  color: var(--bl-on-primary);
  border-radius: 50%;
}

.billing .ba-composer .bl-note {
  font-size: var(--bl-caption);
}

.billing .ba-drawer {
  display: flex;
  height: min(68dvh, 640px);
}

.billing .ba-drawer .ba-side {
  flex: 1;
  width: 100%;
  padding-top: 8px;
  border: 0;
  background: transparent;
}

/* ==========================================================================
   Access & Bootstrap (matching docs/design-system/access.css)
   ========================================================================== */
.billing .bm-access,
.billing .bm-start {
  max-width: 980px;
  margin: auto;
  gap: 22px;
}

.billing .bm-start {
  max-width: 540px;
  padding-block: 28px;
}

.billing .bm-access h1 {
  margin-top: 5px;
}

.billing .bm-search {
  position: relative;
  display: flex;
  align-items: center;
  width: min(100%, 264px);
}

.billing .bm-search svg {
  position: absolute;
  left: 12px;
  color: var(--bl-muted);
}

.billing .bm-search input {
  padding-left: 38px;
  border-color: var(--bl-line);
}

.billing .bm-list {
  border: 1px solid var(--bl-line);
  border-radius: 14px;
  overflow: hidden;
}

.billing .bm-list > div:first-child,
.billing .bm-list > p {
  padding: 14px 20px;
  background: var(--bl-rail);
  color: var(--bl-muted);
  font-size: var(--bl-small);
}

.billing .bm-member,
.billing .bm-permission {
  display: flex;
  width: 100%;
  text-align: left;
  align-items: center;
  gap: 12px;
  padding: 16px 20px;
  border-top: 1px solid var(--bl-line);
  font-weight: 400;
}

.billing .bm-member > b,
.billing .bm-member b,
.billing .bm-permission b {
  font-weight: 600;
}

.billing .bm-member > .bl-row {
  gap: 12px;
}

.billing .bm-member:disabled {
  opacity: 1;
  cursor: default;
}

.billing .bm-member:focus-visible {
  outline-offset: -3px;
}

.billing .bm-member:hover:enabled {
  background: var(--bl-rail);
}

.billing .bm-member svg {
  color: var(--bl-muted);
}

.billing .bm-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-left: auto;
  justify-content: end;
}

.billing .bm-avatar {
  display: grid;
  place-items: center;
  flex: none;
  width: 36px;
  height: 36px;
  border-radius: 50%;
  background: var(--bl-blue-bg);
  color: var(--bl-blue);
  font-weight: 600;
  font-size: var(--bl-small);
}

.billing .bm-member:nth-child(odd) .bm-avatar {
  background: var(--bl-purple-bg);
  color: var(--bl-purple-ink);
}

.billing .bm-member small,
.billing .bm-option small,
.billing .bm-avatar + div small {
  display: block;
  color: var(--bl-muted);
  font-weight: 400;
  font-size: var(--bl-caption);
}

.billing .bm-option {
  padding: 8px 0;
  gap: 12px;
  border-top: 1px solid var(--bl-line);
}

.billing .bm-option input {
  flex-shrink: 0;
}

.billing .bm-steps {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 160px), 1fr));
  gap: 10px;
}

.billing .bm-steps .bl-panel {
  padding: 14px;
  font-size: var(--bl-small);
}

.billing .bm-steps b {
  display: block;
  margin-top: 8px;
  font-size: var(--bl-title);
}

.billing .bm-permission b {
  min-width: 170px;
}

/* ==========================================================================
   Auth Gate & Status States
   ========================================================================== */
.billing .bl-gate {
  flex: 1;
  display: grid;
  place-items: center;
  padding: var(--bl-6);
  background: var(--bl-canvas);
}

.billing .bl-gate-card {
  width: min(460px, 100%);
  background: var(--bl-surface);
  border: 1px solid var(--bl-line);
  border-radius: var(--bl-radius-lg);
  padding: var(--bl-8);
  box-shadow: var(--bl-shadow);
}

.billing .bl-spin {
  animation: bl-spin 1s linear infinite;
}

@keyframes bl-spin {
  to {
    transform: rotate(360deg);
  }
}

/* ==========================================================================
   Container & Responsive Queries
   ========================================================================== */
@container body (max-width: 1120px) {
  .billing .ba-sync {
    display: none;
  }
  .billing .ba-bar {
    grid-template-columns: minmax(122px, 1fr) minmax(180px, 1.8fr) minmax(280px, 1fr);
  }
}

@container body (min-width: 1030px) and (max-width: 1120px) {
  .billing .ba-sync {
    display: inline-flex;
  }
  .billing .ba-bar {
    grid-template-columns: 1fr minmax(270px, 32%) 1fr;
  }
}

@container body (max-width: 820px) {
  .billing .ba-actions .ba-create span,
  .billing .ba-search kbd {
    display: none;
  }
  .billing .ba-bar {
    grid-template-columns: 130px 1fr auto;
    padding-inline: 12px;
    gap: 8px;
  }
  .billing .ba-actions {
    gap: 4px;
  }
}

@container body (max-width: 640px) {
  .billing .ba-bar {
    display: flex;
    gap: 3px;
    padding: 0 5px;
  }
  .billing .ba-bar .ba-search {
    width: 36px;
    border: 0;
    background: transparent;
  }
  .billing .ba-actions .ba-ask {
    padding: 3px;
    border: 0;
  }
  .billing .ba-crumb {
    margin-right: auto;
    gap: 4px;
    font-size: var(--bl-small);
  }
  .billing .ba-actions .ba-ask span,
  .billing .ba-search span {
    display: none;
  }
  .billing .ba-bar button {
    min-width: 36px;
    min-height: 40px;
  }
}

@container work (max-width: 740px) {
  .billing .ba-scroll .bl-content {
    padding: 16px;
  }
  .billing .bl-content .bl-title h1,
  .billing .bl-settings h1 {
    font-size: var(--bl-heading);
  }
  .billing .bl-summary .bl-money {
    font-size: 1.15rem;
  }
}

@container work (max-width: 665px) {
  .billing .bl-table,
  .billing .bl-table tbody {
    display: block;
  }
  .billing .bl-table thead {
    position: absolute;
    clip-path: inset(50%);
    width: 1px;
    height: 1px;
    overflow: hidden;
    white-space: nowrap;
  }
  .billing .bl-table tr {
    display: grid;
    grid-template-columns: 1fr auto;
    align-items: center;
    gap: 5px 8px;
    border-bottom: 1px solid var(--bl-line);
    padding: 16px 0;
  }
  .billing .bl-table tr td,
  .billing .bl-table tr td:first-child {
    border: 0;
    padding: 0;
    height: auto;
  }
  .billing .bl-table td:first-child button {
    min-height: 24px;
  }
  .billing .bl-table td:nth-child(3),
  .billing .bl-table td:last-child {
    display: none;
  }
  .billing .bl-table td:nth-child(5) {
    grid-area: 1 / 2;
  }
  .billing .bl-table td:nth-child(2) {
    font-size: var(--bl-small);
    color: var(--bl-muted);
  }
  .billing .bl-table td:nth-child(4) {
    text-align: right;
  }
  .billing .bl-summary .bl-money {
    font-size: 1.1rem;
  }
}

@container work (max-width: 640px) {
  .billing .bm-member,
  .billing .bm-permission {
    flex-wrap: wrap;
    padding: 14px;
  }
  .billing .bm-tags {
    width: 100%;
    order: 3;
    justify-content: start;
    margin: 0;
  }
  .billing .bm-member > svg {
    margin-left: auto;
  }
  .billing .bm-search {
    width: 100%;
  }
  .billing .bm-steps {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@container work (max-width: 520px) {
  .billing .bl-content .bl-title h1,
  .billing .bl-settings h1 {
    font-size: 1.4rem;
  }
  .billing .bl-toolbar h3 {
    display: none;
  }
  .billing .bl-toolbar > .bl-row {
    justify-content: space-between;
  }
  .billing .bl-title .bl-note {
    font-size: var(--bl-caption);
  }
  .billing .bl-summary .bl-money {
    font-size: 1rem;
  }
  .billing .bl-title {
    gap: 4px;
  }
}

@media (max-width: 1100px) {
  .billing .ba-side {
    width: 174px;
  }
  .billing .ba-chathead button[aria-label="Dock agent"] {
    display: none;
  }
}

@media (max-width: 790px) {
  .billing .bl-summary > div {
    padding: 0 12px;
  }
}

@media (max-width: 760px) {
  .billing .ba-drawer .ba-side .bl-nav {
    min-height: 44px;
  }
  .billing .ba-agent .ba-chathead button {
    min-width: 40px;
    min-height: 44px;
  }
  .billing .ba-composer form textarea {
    font-size: 1rem;
  }
  .billing .ba-bar button {
    min-height: 44px;
    min-width: 44px;
  }
  .billing .ba-bar .ba-search {
    min-width: 44px;
  }
}

@media (max-width: 600px) {
  .billing {
    --bl-control: 44px;
  }
  .billing input:not([type="checkbox"], .bl-invoice-embed *),
  .billing select:not(.bl-invoice-embed *),
  .billing textarea:not(.bl-invoice-embed *) {
    font-size: 1rem;
  }
  .billing .bl-actions > .bl-btn {
    flex: 1 1 auto;
  }
  .billing .bl-panel,
  .billing .bl-dialog {
    padding: var(--bl-4);
  }
  .billing .bm-member .bl-row {
    flex: 1;
  }
}

@media (max-width: 580px) {
  .billing .bl-summary {
    grid-template-columns: 1fr 1fr;
    padding: 16px 0;
    gap: 14px 0;
  }
  .billing .bl-summary > div:first-of-type {
    grid-column: 1 / -1;
  }
  .billing .bl-summary > div:nth-of-type(2) {
    border: none;
  }
  .billing .bl-summary [data-tone] {
    width: 20px;
    height: 20px;
    --bl-icon: 14px;
  }
  .billing .bl-summary .bl-row {
    font-size: var(--bl-caption);
    gap: 4px;
  }
  .billing .bl-summary .bl-money {
    font-size: 1rem;
    margin-top: 4px;
  }
  .billing .bl-summary > div:first-of-type .bl-money {
    font-size: 1.45rem;
  }
  .billing .bl-summary .bl-note {
    display: none;
  }
  .billing .bl-lines {
    width: 72%;
    height: 60%;
    top: 0;
    transform: scaleY(-1);
  }
  .billing .bl-toolbar {
    gap: 10px;
  }
  .billing .bl-toolbar > .bl-row {
    flex-basis: 100%;
  }
}

@media (max-width: 385px) {
  .billing .bl-title {
    gap: 12px;
  }
  .billing .bl-summary > div {
    padding: 0 8px;
  }
  .billing .bl-summary .bl-money {
    font-size: 0.875rem;
  }
}

@media (max-width: 370px) {
  .billing .ba-actions {
    gap: 0;
  }
  .billing .ba-crumb span {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .billing .ba-bar {
    gap: 0;
  }
  .billing .ba-actions button,
  .billing .ba-bar .ba-search {
    min-width: 38px;
  }
}

@media (max-height: 600px) {
  .billing .ba-agent .ba-chathead {
    padding-block: 4px;
  }
  .billing .ba-composer {
    padding: 6px;
  }
}

@media (pointer: coarse), (max-width: 600px) {
  .billing .bl-segment button {
    min-height: 44px;
    min-width: 44px;
  }
}

@media (forced-colors: active) {
  .billing button[aria-pressed="true"],
  .billing [aria-current] {
    outline: 2px solid Highlight;
  }
}
`;
