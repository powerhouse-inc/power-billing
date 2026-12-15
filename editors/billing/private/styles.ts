/**
 * Scoped styles for the private workspace: the settings panel (`.bp-private`),
 * the guarded draft editor (`.bp-draft`) and the read-only snapshot
 * (`.bp-snapshot`). Colours, type and radii come from the Billing design
 * tokens (`--bl-*`) the shell defines, with fallbacks for standalone use.
 *
 * The rules inside `.bp-draft` / `.bp-snapshot` also hide the controls of the
 * invoice editor (v2.0.1) that Billing replaces: its document toolbar, its
 * status select and the PDF-extraction import. Hiding is cosmetic; the
 * dispatch, network and attachment guards are what enforce the boundary.
 */
export const PRIVATE_CSS = `
.bp-private, .bp-draft-bar, .bp-notice {
  --bp-text: var(--bl-text, #1c2128);
  --bp-muted: var(--bl-muted, #5c6573);
  --bp-line: var(--bl-line, #e3e7ed);
  --bp-surface: var(--bl-surface, #ffffff);
  --bp-soft: var(--bl-soft, #f1f3f6);
  --bp-primary: var(--bl-primary, #32373b);
  --bp-on-primary: var(--bl-on-primary, #ffffff);
  --bp-ring: var(--bl-ring, #126acf);
  --bp-radius: var(--bl-radius, 10px);
  --bp-radius-sm: var(--bl-radius-sm, 6px);
  --bp-control: var(--bl-control, 40px);
  --bp-fast: var(--bl-fast, 140ms);
  color: var(--bp-text);
  font-family: var(--bl-font, inherit);
  font-size: var(--bl-body, 0.875rem);
  line-height: 1.5;
}
.bp-private { display: grid; gap: 20px; max-width: 46rem; }
.bp-private p { margin: 0; }
.bp-section { display: grid; gap: 12px; }
.bp-section-title { margin: 0; font-size: var(--bl-lead, 1rem); font-weight: 620; letter-spacing: -0.01em; }
.bp-muted { color: var(--bp-muted); font-size: var(--bl-small, 0.8125rem); }
.bp-row { display: flex; align-items: center; gap: 8px; }
.bp-between { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.bp-icon { width: 18px; height: 18px; flex: none; }
.bp-current { display: flex; align-items: center; gap: 10px; padding: 12px 14px; border: 1px solid var(--bp-line); border-radius: var(--bp-radius); background: var(--bp-soft); }
.bp-current strong { font-weight: 620; }
.bp-choices { display: grid; gap: 8px; border: 0; margin: 0; padding: 0; min-width: 0; }
.bp-choices legend { padding: 0; margin-bottom: 4px; font-weight: 600; }
.bp-choice { display: grid; grid-template-columns: auto 1fr; gap: 2px 10px; align-items: start; padding: 12px 14px; min-height: 44px; border: 1px solid var(--bp-line); border-radius: var(--bp-radius); background: var(--bp-surface); cursor: pointer; transition: border-color var(--bp-fast) ease; }
.bp-choice:hover { border-color: var(--bp-muted); }
.bp-choice:has(input:checked) { border-color: var(--bp-primary); box-shadow: inset 0 0 0 1px var(--bp-primary); }
.bp-choice:has(input:disabled) { cursor: not-allowed; opacity: 0.62; }
.bp-choice input { margin: 3px 0 0; accent-color: var(--bp-primary); width: 16px; height: 16px; }
.bp-choice-title { display: flex; align-items: center; gap: 8px; font-weight: 600; }
.bp-choice .bp-muted { grid-column: 2; }
.bp-field { display: grid; gap: 6px; }
.bp-field label { font-weight: 600; }
.bp-input { box-sizing: border-box; width: 100%; min-height: var(--bp-control); padding: 8px 12px; border: 1px solid var(--bl-field, #828b98); border-radius: var(--bp-radius-sm); background: var(--bp-surface); color: var(--bp-text); font: inherit; }
.bp-input[aria-invalid="true"] { border-color: var(--bl-red, #ac302c); }
.bp-field-error { color: var(--bl-red, #ac302c); font-size: var(--bl-small, 0.8125rem); }
.bp-private :focus-visible, .bp-draft-bar :focus-visible, .bp-notice :focus-visible { outline: 2px solid var(--bp-ring); outline-offset: 2px; }
.bp-button { display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-height: var(--bp-control); min-width: 44px; padding: 0 16px; border: 1px solid var(--bp-line); border-radius: var(--bp-radius-sm); background: var(--bp-surface); color: var(--bp-text); font: inherit; font-weight: 600; cursor: pointer; transition: background var(--bp-fast) ease, border-color var(--bp-fast) ease; }
.bp-button:hover:not(:disabled) { border-color: var(--bp-muted); background: var(--bp-soft); }
.bp-button[data-variant="primary"] { background: var(--bp-primary); border-color: var(--bp-primary); color: var(--bp-on-primary); }
.bp-button[data-variant="primary"]:hover:not(:disabled) { background: var(--bl-hover, #181d23); }
.bp-button[data-variant="danger"] { color: var(--bl-red, #ac302c); }
.bp-button[data-variant="quiet"] { border-color: transparent; background: transparent; padding: 0 10px; }
.bp-button:disabled { cursor: not-allowed; opacity: 0.55; }
.bp-callout { display: flex; gap: 10px; align-items: flex-start; padding: 12px 14px; border-radius: var(--bp-radius); font-size: var(--bl-small, 0.8125rem); }
.bp-callout[data-tone="blue"] { background: var(--bl-blue-bg, #e8f2ff); color: var(--bl-blue, #175bb5); }
.bp-callout[data-tone="amber"] { background: var(--bl-amber-bg, #fff2dc); color: var(--bl-amber, #8d5004); }
.bp-callout[data-tone="red"] { background: var(--bl-red-bg, #ffebe9); color: var(--bl-red, #ac302c); }
.bp-callout[data-tone="green"] { background: var(--bl-green-bg, #dff7e9); color: var(--bl-green, #12683f); }
.bp-callout .bp-icon { margin-top: 1px; }
.bp-trust { display: grid; gap: 10px; padding: 14px; border: 1px solid var(--bl-amber, #8d5004); border-radius: var(--bp-radius); background: var(--bl-amber-bg, #fff2dc); color: var(--bp-text); }
.bp-trust ul { margin: 0; padding-left: 18px; display: grid; gap: 4px; }
.bp-check { display: flex; gap: 10px; align-items: flex-start; min-height: 44px; cursor: pointer; font-weight: 600; }
.bp-check input { margin-top: 3px; width: 16px; height: 16px; accent-color: var(--bp-primary); flex: none; }
.bp-dl { display: grid; grid-template-columns: max-content 1fr; gap: 6px 16px; margin: 0; }
.bp-dl dt { color: var(--bp-muted); }
.bp-dl dd { margin: 0; overflow-wrap: anywhere; }
.bp-badge { display: inline-flex; align-items: center; gap: 6px; padding: 2px 10px; border-radius: 999px; font-size: var(--bl-caption, 0.75rem); font-weight: 600; background: var(--bl-slate-bg, #eef1f5); color: var(--bl-slate, #505b6a); }
.bp-badge[data-tone="green"] { background: var(--bl-green-bg, #dff7e9); color: var(--bl-green, #12683f); }
.bp-badge[data-tone="amber"] { background: var(--bl-amber-bg, #fff2dc); color: var(--bl-amber, #8d5004); }
.bp-badge[data-tone="blue"] { background: var(--bl-blue-bg, #e8f2ff); color: var(--bl-blue, #175bb5); }
.bp-details summary { cursor: pointer; color: var(--bp-muted); min-height: 32px; display: flex; align-items: center; }
.bp-spin { animation: bp-spin 1s linear infinite; }
@keyframes bp-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .bp-spin { animation: none; } .bp-choice, .bp-button { transition: none; } }

.bp-draft { display: flex; flex-direction: column; min-height: 100%; }
.bp-draft-bar { position: sticky; top: 0; z-index: 2; display: flex; align-items: center; gap: 12px; flex-wrap: wrap; padding: 10px 16px; border-bottom: 1px solid var(--bp-line); background: var(--bp-surface); }
.bp-draft-bar .bp-title { display: grid; gap: 2px; min-width: 0; flex: 1; }
.bp-draft-bar h2 { margin: 0; font-size: var(--bl-lead, 1rem); font-weight: 640; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bp-draft-bar .bp-actions { display: flex; align-items: center; gap: 8px; margin-left: auto; }
.bp-bar-note { flex-basis: 100%; margin: 0; }
.bp-lines { width: 100%; border-collapse: collapse; }
.bp-lines caption { text-align: left; padding-bottom: 6px; }
.bp-lines th, .bp-lines td { padding: 8px 10px; border-bottom: 1px solid var(--bp-line); text-align: left; }
.bp-lines th { font-weight: 600; color: var(--bp-muted); }
.bp-lines td:last-child, .bp-lines th:last-child { text-align: right; font-variant-numeric: tabular-nums; }
.bp-notice { display: grid; gap: 12px; justify-items: start; padding: 24px; }
.bp-notice h2 { margin: 0; font-size: var(--bl-title, 1.25rem); }

.bp-draft .invoice-editor > :first-child,
.bp-snapshot .invoice-editor > :first-child { display: none !important; }
.bp-draft #invoice-status,
.bp-snapshot #invoice-status { display: none !important; }
.bp-draft [role="menu"] div:has(> input[accept="application/pdf"]) { display: none !important; }
.bp-snapshot .invoice-editor [aria-haspopup="menu"] { display: none !important; }
.bp-snapshot[inert] { cursor: default; }
`;
