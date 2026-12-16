/**
 * The Billing icon, shown on a Billing drive's Connect card and in the sidebar.
 * Must equal hosts/connect/branding/billing-icon.svg byte for byte (a test
 * guards it), and BILLING_DRIVE_ICON must equal the data URI
 * hosts/switchboard/host.js gives its declared drive.
 */
export const BILLING_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512" id="billing-app-icon">\n <title>Billing</title>\n <defs><linearGradient id="billing-tile" x1="0" y1="0" x2="1" y2="1">\n <stop stop-color="#5cb4ff"/><stop offset="1" stop-color="#1f6fe5"/>\n </linearGradient></defs>\n <rect width="512" height="512" rx="68" fill="url(#billing-tile)"/>\n <g fill="none" stroke-linecap="round" stroke-linejoin="round" stroke-width="22">\n <path stroke="#ffffff" d="M338 223V107H126V389L163 359 199 389 234 359M183 170H278M183 229H240"/>\n <path stroke="#ffd25c" d="M274 377 389 262M307 262H389V344"/>\n </g>\n</svg>\n';

/** `drive.state.global.icon` value: a data URI, so Connect shows it from any origin. */
export const BILLING_DRIVE_ICON = `data:image/svg+xml;base64,${btoa(
  String.fromCharCode(...new TextEncoder().encode(BILLING_ICON_SVG)),
)}`;
