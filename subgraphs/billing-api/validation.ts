/**
 * Parsing and sanitizing of everything a client sends. Every value is checked
 * against an allow-list and copied field by field: unknown keys are dropped,
 * strings are trimmed and stripped of control characters, and lengths are
 * bounded. Nothing from the client reaches storage without passing here.
 */
import {
  ROLES,
  isValidAddress,
  type Command,
  type Directory,
  type Evidence,
  type EvidenceKind,
  type InvoiceSnapshot,
  type Member,
  type OrganizationBillingDetails,
  type PoliciesInput,
  type Role,
  type ClosureReason,
} from "../../billing/protocol.js";
import { validateOrganizationBillingDetails } from "../../billing/organizationBillingDetails.js";
import { OPTIONAL_POLICY_NAMES } from "../../document-models/billing-workspace/v1/modules/rules.js";
import {
  HISTORY_LIMIT_DEFAULT,
  HISTORY_LIMIT_MAX,
} from "./directory-history.js";
import { invalid } from "./errors.js";

export const LIMITS = {
  commandBytes: 256 * 1024,
  members: 500,
  name: 70,
  lineItems: 200,
  evidence: 30,
  tags: 20,
  text: 200,
  longText: 1000,
  description: 500,
  changeNote: 200,
} as const;

type Json = Record<string, unknown>;

/**
 * Control characters (C0 and C1, keeping tab, line feed and carriage return)
 * and format characters: zero-width spaces and joiners, bidi overrides and
 * isolates, the BOM. They can hide differences in an invoice number or flip
 * how a description or amount reads on the reviewer's screen.
 */
const INVISIBLE = /(?![\t\n\r])[\p{Cc}\p{Cf}]/gu;

/** NFKC-normalized, invisible characters removed, trimmed. */
export function normalizeText(value: string): string {
  return value.normalize("NFKC").replace(INVISIBLE, "").trim();
}

export const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function record(value: unknown, field: string): Json {
  if (!isRecord(value)) invalid(field, `${field} must be an object.`);
  return value;
}

export function text(
  value: unknown,
  field: string,
  { max = LIMITS.text, min = 1 }: { max?: number; min?: number } = {},
): string {
  if (typeof value !== "string") invalid(field, `${field} must be text.`);
  const clean = normalizeText(value);
  if (clean.length < min || clean.length > max) {
    invalid(field, `${field} must be ${min}–${max} characters.`);
  }
  return clean;
}

/** Optional text: absent, null and "" all become null. */
export function optionalText(
  value: unknown,
  field: string,
  max: number = LIMITS.text,
): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "string" && normalizeText(value) === "") return null;
  return text(value, field, { max });
}

export function address(value: unknown, field: string): string {
  if (typeof value !== "string" || !isValidAddress(value.trim())) {
    invalid(field, `${field} must be a 0x wallet address.`);
  }
  return value.trim().toLowerCase();
}

export function finite(
  value: unknown,
  field: string,
  { min, max }: { min?: number; max?: number } = {},
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    invalid(field, `${field} must be a number.`);
  }
  const n = value;
  if ((min !== undefined && n < min) || (max !== undefined && n > max)) {
    invalid(field, `${field} is out of range.`);
  }
  return n;
}

export function receiptAmount(value: unknown, field: string): number {
  return finite(value, field, { min: Number.MIN_VALUE, max: 1e12 });
}

/**
 * Amounts are plain floats with no currency precision (`receiptAmount` above),
 * and the invoice model compares prices with an absolute tolerance of 1e-5
 * (`LINE_ITEM_PRICE_TOLERANCE`, @powerhousedao/invoice
 * dist/node/invoice-ldrzLByD.mjs:1951; v1 `EPSILON`, :904). A typed amount
 * matches a computed total within that tolerance, or a few float steps of the
 * total where those are larger (near the 1e12 cap one step is ~1e-4). Both
 * stay far below a cent, so a shortfall is still refused.
 */
export function sameAmount(typed: number, total: number): boolean {
  return (
    Math.abs(typed - total) <=
    Math.max(1e-5, 8 * Number.EPSILON * Math.abs(total))
  );
}

/** A computed total as a person reads it: no float noise past 15 digits. */
export function displayAmount(total: number): string {
  return String(Number(total.toPrecision(15)));
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

/** A YYYY-MM-DD date, or an ISO datetime; returned unchanged when valid. */
export function optionalDate(value: unknown, field: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (
    typeof value !== "string" ||
    !(DATE.test(value) || DATETIME.test(value)) ||
    Number.isNaN(Date.parse(value)) ||
    new Date(value.slice(0, 10)).toISOString().slice(0, 10) !==
      value.slice(0, 10)
  ) {
    invalid(field, `${field} must be a date (YYYY-MM-DD) or ISO datetime.`);
  }
  return value;
}

/** An ISO datetime, normalized to `toISOString()`. */
export function optionalDateTime(value: unknown, field: string): string | null {
  const date = optionalDate(value, field);
  return date === null ? null : new Date(date).toISOString();
}

export function id(value: unknown, field: string, max = 128): string {
  if (
    typeof value !== "string" ||
    !/^[A-Za-z0-9._:-]+$/.test(value) ||
    value.length > max
  ) {
    invalid(field, `${field} must be an identifier.`);
  }
  return value;
}

// ---------------------------------------------------------------------------
// Directory
// ---------------------------------------------------------------------------

export function roles(value: unknown, field: string): Role[] {
  if (!Array.isArray(value) || value.length === 0) {
    invalid(field, "Assign at least one role.");
  }
  const out: Role[] = [];
  for (const [index, role] of (value as unknown[]).entries()) {
    if (!(ROLES as readonly unknown[]).includes(role)) {
      invalid(`${field}.${index}`, "Unknown role.");
    }
    if (!out.includes(role as Role)) out.push(role as Role);
  }
  // Stable order, as listed in the protocol.
  return ROLES.filter((r) => out.includes(r));
}

export function member(value: unknown, field: string): Member {
  const input = record(value, field);
  return {
    address: address(input.address, `${field}.address`),
    name: text(input.name, `${field}.name`, { max: LIMITS.name }),
    roles: roles(input.roles, `${field}.roles`),
  };
}

export function directory(value: unknown, field = "directory"): Directory {
  const input = record(value, field);
  if (!Array.isArray(input.members) || input.members.length > LIMITS.members) {
    invalid(`${field}.members`, `Up to ${LIMITS.members} members.`);
  }
  const members: Member[] = [];
  for (const [index, entry] of (input.members as unknown[]).entries()) {
    const next = member(entry, `${field}.members.${index}`);
    if (members.some((m) => m.address === next.address)) {
      invalid(
        `${field}.members.${index}.address`,
        "This wallet is listed twice.",
      );
    }
    members.push(next);
  }
  if (typeof input.active !== "boolean") {
    invalid(`${field}.active`, "active must be true or false.");
  }
  if (!Number.isInteger(input.revision) || (input.revision as number) < 0) {
    invalid(`${field}.revision`, "revision must be a whole number.");
  }
  return {
    name: text(input.name, `${field}.name`, { max: LIMITS.name }),
    members,
    active: input.active,
    revision: input.revision as number,
  };
}

// ---------------------------------------------------------------------------
// Invoice snapshot
// ---------------------------------------------------------------------------

const ACCOUNT_TYPES = ["CHECKING", "SAVINGS", "TRUST", "WALLET"] as const;

function optionalObject<T>(
  value: unknown,
  field: string,
  build: (input: Json) => T,
): T | null {
  if (value === undefined || value === null) return null;
  return build(record(value, field));
}

function addressFields(input: Json, field: string) {
  return {
    streetAddress: optionalText(input.streetAddress, `${field}.streetAddress`),
    extendedAddress: optionalText(
      input.extendedAddress,
      `${field}.extendedAddress`,
    ),
    city: optionalText(input.city, `${field}.city`),
    postalCode: optionalText(input.postalCode, `${field}.postalCode`, 40),
    country: optionalText(input.country, `${field}.country`, 80),
    stateProvince: optionalText(input.stateProvince, `${field}.stateProvince`),
  };
}

function accountType(value: unknown, field: string) {
  if (value === undefined || value === null || value === "") return null;
  if (!(ACCOUNT_TYPES as readonly unknown[]).includes(value)) {
    invalid(field, "Unknown account type.");
  }
  return value as (typeof ACCOUNT_TYPES)[number];
}

function bankFields(input: Json, field: string) {
  return {
    name: optionalText(input.name, `${field}.name`) ?? "",
    address: addressFields(
      isRecord(input.address) ? input.address : {},
      `${field}.address`,
    ),
    ABA: optionalText(input.ABA, `${field}.ABA`, 40),
    BIC: optionalText(input.BIC, `${field}.BIC`, 40),
    SWIFT: optionalText(input.SWIFT, `${field}.SWIFT`, 40),
    accountNum: optionalText(input.accountNum, `${field}.accountNum`, 80) ?? "",
    accountType: accountType(input.accountType, `${field}.accountType`),
    beneficiary: optionalText(input.beneficiary, `${field}.beneficiary`),
    memo: optionalText(input.memo, `${field}.memo`),
  };
}

export function legalEntity(
  value: unknown,
  field: string,
): InvoiceSnapshot["issuer"] {
  const input = record(value, field);
  const routing = optionalObject(
    input.paymentRouting,
    `${field}.paymentRouting`,
    (r) => ({
      bank: optionalObject(r.bank, `${field}.paymentRouting.bank`, (b) => ({
        ...bankFields(b, `${field}.paymentRouting.bank`),
        intermediaryBank: optionalObject(
          b.intermediaryBank,
          `${field}.paymentRouting.bank.intermediaryBank`,
          (i) => bankFields(i, `${field}.paymentRouting.bank.intermediaryBank`),
        ),
      })),
      wallet: optionalObject(
        r.wallet,
        `${field}.paymentRouting.wallet`,
        (w) => ({
          // No `rpc`: an RPC URL often carries the contributor's API key, and
          // finance needs only the chain and the address (14 M3). It is not
          // read even when a direct caller sends it.
          chainName: optionalText(
            w.chainName,
            `${field}.paymentRouting.wallet.chainName`,
            80,
          ),
          chainId: optionalText(
            w.chainId,
            `${field}.paymentRouting.wallet.chainId`,
            40,
          ),
          address:
            optionalText(
              w.address,
              `${field}.paymentRouting.wallet.address`,
              128,
            ) === null
              ? null
              : address(w.address, `${field}.paymentRouting.wallet.address`),
        }),
      ),
    }),
  );
  return {
    id: optionalObject(input.id, `${field}.id`, (i) => ({
      taxId: optionalText(i.taxId, `${field}.id.taxId`, 80),
      corpRegId: optionalText(i.corpRegId, `${field}.id.corpRegId`, 80),
    })),
    name: optionalText(input.name, `${field}.name`),
    address: optionalObject(input.address, `${field}.address`, (a) =>
      addressFields(a, `${field}.address`),
    ),
    contactInfo: optionalObject(
      input.contactInfo,
      `${field}.contactInfo`,
      (c) => ({
        tel: optionalText(c.tel, `${field}.contactInfo.tel`, 40),
        email: optionalText(c.email, `${field}.contactInfo.email`, 254),
      }),
    ),
    country: optionalText(input.country, `${field}.country`, 80),
    paymentRouting: routing,
  };
}

export type Tag = { dimension: string; value: string; label: string | null };

export function tags(value: unknown, field: string): Tag[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > LIMITS.tags) {
    invalid(field, `Up to ${LIMITS.tags} tags.`);
  }
  return (value as unknown[]).map((entry, index) => {
    const tag = record(entry, `${field}.${index}`);
    return {
      dimension: text(tag.dimension, `${field}.${index}.dimension`, {
        max: 100,
      }),
      value: text(tag.value, `${field}.${index}.value`, { max: 100 }),
      label: optionalText(tag.label, `${field}.${index}.label`, 100),
    };
  });
}

export type LineItemInput = {
  id: string;
  description: string;
  quantity: number;
  taxPercent: number;
  /** Exactly one price; the model derives the others. */
  unitPriceTaxExcl: number | null;
  unitPriceTaxIncl: number | null;
  tags: Tag[];
};

export type SanitizedInvoice = {
  invoiceNo: string;
  dateIssued: string | null;
  dateDue: string | null;
  dateDelivered: string | null;
  issuer: InvoiceSnapshot["issuer"];
  payer: InvoiceSnapshot["payer"];
  currency: string;
  lineItems: LineItemInput[];
  invoiceTags: Tag[];
};

export function invoiceSnapshot(
  value: unknown,
  field = "invoice",
): SanitizedInvoice {
  const input = record(value, field);
  const currency = text(input.currency, `${field}.currency`, {
    max: 10,
  }).toUpperCase();
  if (!/^[A-Z0-9]{2,10}$/.test(currency)) {
    invalid(
      `${field}.currency`,
      "Currency must be a code such as USD or USDC.",
    );
  }
  if (
    !Array.isArray(input.lineItems) ||
    input.lineItems.length === 0 ||
    input.lineItems.length > LIMITS.lineItems
  ) {
    invalid(`${field}.lineItems`, `Add 1–${LIMITS.lineItems} line items.`);
  }
  const lineItems: LineItemInput[] = [];
  for (const [index, entry] of (input.lineItems as unknown[]).entries()) {
    const path = `${field}.lineItems.${index}`;
    const item = record(entry, path);
    const itemId = id(item.id, `${path}.id`, 64);
    if (lineItems.some((l) => l.id === itemId))
      invalid(`${path}.id`, "Duplicate line item id.");
    const itemCurrency = text(item.currency ?? currency, `${path}.currency`, {
      max: 10,
    }).toUpperCase();
    if (itemCurrency !== currency) {
      invalid(
        `${path}.currency`,
        "Every line item must use the invoice currency.",
      );
    }
    const excl = item.unitPriceTaxExcl;
    const incl = item.unitPriceTaxIncl;
    const hasExcl = typeof excl === "number";
    lineItems.push({
      id: itemId,
      description: text(item.description, `${path}.description`, {
        max: LIMITS.description,
      }),
      quantity: finite(item.quantity, `${path}.quantity`, {
        min: Number.MIN_VALUE,
        max: 1e9,
      }),
      taxPercent:
        item.taxPercent === undefined || item.taxPercent === null
          ? 0
          : finite(item.taxPercent, `${path}.taxPercent`, { min: 0, max: 100 }),
      unitPriceTaxExcl: hasExcl
        ? finite(excl, `${path}.unitPriceTaxExcl`, { min: 0, max: 1e12 })
        : null,
      unitPriceTaxIncl: hasExcl
        ? null
        : finite(incl, `${path}.unitPriceTaxIncl`, { min: 0, max: 1e12 }),
      tags: tags(item.lineItemTag, `${path}.lineItemTag`),
    });
  }
  return {
    invoiceNo: text(input.invoiceNo, `${field}.invoiceNo`, { max: 64 }),
    dateIssued: optionalDate(input.dateIssued, `${field}.dateIssued`),
    dateDue: optionalDate(input.dateDue, `${field}.dateDue`),
    dateDelivered: optionalDate(input.dateDelivered, `${field}.dateDelivered`),
    issuer: legalEntity(input.issuer, `${field}.issuer`),
    payer: legalEntity(input.payer, `${field}.payer`),
    currency,
    lineItems,
    invoiceTags: tags(input.invoiceTags, `${field}.invoiceTags`),
  };
}

// Only v1 refs (architecture: `attachment://v1:<sha256>`); documents.ts relies on it.
const ATTACHMENT = /^attachment:\/\/v1:[0-9a-f]{64}$/;
const EVIDENCE_KINDS: readonly EvidenceKind[] = [
  "baseInvoice",
  "timeTrackingReport",
  "receipt",
];

export function evidence(
  value: unknown,
  lineItemIds: readonly string[],
  field = "evidence",
): Evidence[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > LIMITS.evidence) {
    invalid(field, `Up to ${LIMITS.evidence} attachments.`);
  }
  const out: Evidence[] = [];
  for (const [index, entry] of (value as unknown[]).entries()) {
    const path = `${field}.${index}`;
    const item = record(entry, path);
    if (typeof item.ref !== "string" || !ATTACHMENT.test(item.ref)) {
      invalid(`${path}.ref`, "ref must be an attachment:// reference.");
    }
    if (!EVIDENCE_KINDS.includes(item.kind as EvidenceKind)) {
      invalid(`${path}.kind`, "Unknown evidence kind.");
    }
    const kind = item.kind as EvidenceKind;
    const next: Evidence = {
      ref: item.ref,
      kind,
      label: text(item.label, `${path}.label`, { max: 120 }),
    };
    if (kind === "receipt") {
      const lineItemId = id(item.lineItemId, `${path}.lineItemId`, 64);
      if (!lineItemIds.includes(lineItemId)) {
        invalid(`${path}.lineItemId`, "Receipt names an unknown line item.");
      }
      next.lineItemId = lineItemId;
    } else if (out.some((e) => e.kind === kind)) {
      invalid(`${path}.kind`, `Only one ${kind} attachment.`);
    }
    if (
      out.some(
        (e) =>
          e.ref === next.ref &&
          e.kind === next.kind &&
          e.lineItemId === next.lineItemId,
      )
    ) {
      invalid(`${path}.ref`, "Duplicate attachment.");
    }
    out.push(next);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

const TYPES = [
  "bootstrap",
  "saveDirectory",
  "submit",
  "getSubmission",
  "accept",
  "reject",
  "schedulePayment",
  "recordPayment",
  "reportPaymentIssue",
  "confirmReceipt",
  "payAgain",
  "closePayment",
  "setPolicies",
  "setBillingDetails",
  "directoryHistory",
  "requestPolicyOff",
  "confirmPolicyOff",
  "cancelPolicyOff",
  "reanchorWorkspace",
] as const satisfies readonly Command["type"][];

function flag(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    invalid(field, `${field} must be true or false.`);
  }
  return value;
}

/**
 * Each policy true or false (07i); those of ADR 0026 and 0027 may be left
 * out by a client older than them.
 */
export function policies(value: unknown, field = "policies"): PoliciesInput {
  const input = record(value, field);
  const out: PoliciesInput = {
    separateApproverAndPayer: flag(
      input.separateApproverAndPayer,
      `${field}.separateApproverAndPayer`,
    ),
    adminRoleChangesNeedAnotherAdmin: flag(
      input.adminRoleChangesNeedAnotherAdmin,
      `${field}.adminRoleChangesNeedAnotherAdmin`,
    ),
  };
  for (const policy of OPTIONAL_POLICY_NAMES) {
    const value = input[policy];
    if (value !== undefined && value !== null) {
      out[policy] = flag(value, `${field}.${policy}`);
    }
  }
  return out;
}

function optionalRawString(
  value: unknown,
  field: string,
): string | null | undefined {
  if (value === undefined || value === null) return value;
  if (typeof value !== "string") invalid(field, `${field} must be text.`);
  return value;
}

/** Shared organization billing details (ADR 0022). */
export function organizationBillingDetails(
  value: unknown,
  field = "billingDetails",
): OrganizationBillingDetails {
  const input = record(value, field);
  const rawAddress =
    input.address === undefined || input.address === null
      ? null
      : (() => {
          const addr = record(input.address, `${field}.address`);
          return {
            streetAddress: optionalRawString(
              addr.streetAddress,
              `${field}.address.streetAddress`,
            ),
            extendedAddress: optionalRawString(
              addr.extendedAddress,
              `${field}.address.extendedAddress`,
            ),
            city: optionalRawString(addr.city, `${field}.address.city`),
            stateProvince: optionalRawString(
              addr.stateProvince,
              `${field}.address.stateProvince`,
            ),
            postalCode: optionalRawString(
              addr.postalCode,
              `${field}.address.postalCode`,
            ),
            country: optionalRawString(
              addr.country,
              `${field}.address.country`,
            ),
          };
        })();
  const checked = validateOrganizationBillingDetails({
    legalName: optionalRawString(input.legalName, `${field}.legalName`),
    taxId: optionalRawString(input.taxId, `${field}.taxId`),
    corpRegId: optionalRawString(input.corpRegId, `${field}.corpRegId`),
    address: rawAddress,
    email: optionalRawString(input.email, `${field}.email`),
    tel: optionalRawString(input.tel, `${field}.tel`),
  });
  if (!checked.ok) {
    invalid(`${field}.${checked.issue.field}`, checked.issue.message);
  }
  return checked.value;
}

/** A directory history page request (07i): an entry id, and 1–200 entries. */
function historyPaging(input: Json): { before: string | null; limit: number } {
  const before = input.before;
  if (
    before !== undefined &&
    before !== null &&
    (typeof before !== "string" || !/^[A-Za-z0-9#_-]{1,128}$/.test(before))
  ) {
    invalid("before", "before must be an entry id from this history.");
  }
  const limit =
    input.limit === undefined || input.limit === null
      ? HISTORY_LIMIT_DEFAULT
      : input.limit;
  if (
    !Number.isInteger(limit) ||
    (limit as number) < 1 ||
    (limit as number) > HISTORY_LIMIT_MAX
  ) {
    invalid(
      "limit",
      `limit must be a whole number from 1 to ${HISTORY_LIMIT_MAX}.`,
    );
  }
  return {
    before: typeof before === "string" ? before : null,
    limit: limit as number,
  };
}

const CLOSURE_REASONS: readonly ClosureReason[] = [
  "UNDERPAID",
  "OVERPAID",
  "CANCELLED",
];

/** A correction's note (ADR 0007): one line; null when absent. */
function changeNote(value: unknown): string | null {
  const note = optionalText(value, "changeNote", LIMITS.changeNote);
  if (note !== null && /[\r\n]/.test(note)) {
    invalid("changeNote", "Describe what the correction changed in one line.");
  }
  return note;
}

/** Its size as JSON, or Infinity when it is not JSON. */
function jsonSize(value: unknown): number {
  try {
    // JSON.stringify answers undefined (typed string) for undefined; reading
    // its length then throws, which is the Infinity below.
    return JSON.stringify(value).length;
  } catch {
    return Infinity;
  }
}

/**
 * Parsed command (`{ type, ...input }` of a `billing<Command>` mutation);
 * payload validation of `submit` happens in the service.
 */
export function parseCommand(value: unknown): Command {
  if (jsonSize(value) > LIMITS.commandBytes) {
    invalid("command", "Command is missing or too large.");
  }
  const input = record(value, "command");
  if (!(TYPES as readonly unknown[]).includes(input.type)) {
    invalid("command.type", "Unknown command.");
  }
  const type = input.type as Command["type"];
  const submissionId = () => id(input.submissionId, "submissionId");
  switch (type) {
    case "bootstrap": {
      const admin = record(input.admin, "admin");
      return {
        type,
        name: text(input.name, "name", { max: LIMITS.name }),
        admin: {
          name: text(admin.name, "admin.name", { max: LIMITS.name }),
          address: address(admin.address, "admin.address"),
        },
      };
    }
    case "saveDirectory":
      return { type, directory: directory(input.directory) };
    case "submit":
      return {
        type,
        submissionKey: id(input.submissionKey, "submissionKey"),
        invoice: input.invoice as InvoiceSnapshot,
        evidence: input.evidence as Evidence[],
        replaces:
          input.replaces === undefined || input.replaces === null
            ? null
            : id(input.replaces, "replaces"),
        changeNote: changeNote(input.changeNote),
      };
    case "getSubmission":
      return { type, submissionId: submissionId() };
    case "accept":
      return {
        type,
        submissionId: submissionId(),
        payAfter: optionalDateTime(input.payAfter, "payAfter"),
      };
    case "reject":
      if (typeof input.final !== "boolean")
        invalid("final", "final must be true or false.");
      return {
        type,
        submissionId: submissionId(),
        reason: text(input.reason, "reason", { max: LIMITS.longText }),
        final: input.final,
      };
    case "schedulePayment":
      return {
        type,
        submissionId: submissionId(),
        processorRef: text(input.processorRef, "processorRef"),
        paymentDate: optionalDateTime(input.paymentDate, "paymentDate"),
      };
    case "recordPayment":
      return {
        type,
        submissionId: submissionId(),
        paymentId: id(input.paymentId, "paymentId"),
        txRef: text(input.txRef, "txRef"),
        timestamp: optionalDateTime(input.timestamp, "timestamp"),
      };
    case "reportPaymentIssue":
      return {
        type,
        submissionId: submissionId(),
        paymentId: id(input.paymentId, "paymentId"),
        issue: text(input.issue, "issue", { max: LIMITS.longText }),
      };
    case "confirmReceipt":
      return {
        type,
        submissionId: submissionId(),
        paymentId: id(input.paymentId, "paymentId"),
        amount: receiptAmount(input.amount, "amount"),
      };
    case "payAgain":
      return { type, submissionId: submissionId() };
    case "closePayment":
      if (!CLOSURE_REASONS.includes(input.reason as ClosureReason)) {
        invalid("reason", "Choose UNDERPAID, OVERPAID or CANCELLED.");
      }
      return {
        type,
        submissionId: submissionId(),
        reason: input.reason as ClosureReason,
      };
    case "setPolicies":
      if (!Number.isInteger(input.revision) || (input.revision as number) < 0) {
        invalid("revision", "revision must be a whole number.");
      }
      return {
        type,
        revision: input.revision as number,
        policies: policies(input.policies),
      };
    case "setBillingDetails":
      if (!Number.isInteger(input.revision) || (input.revision as number) < 0) {
        invalid("revision", "revision must be a whole number.");
      }
      return {
        type,
        revision: input.revision as number,
        billingDetails: organizationBillingDetails(input.billingDetails),
      };
    case "directoryHistory":
      return { type, ...historyPaging(input) };
    case "requestPolicyOff":
      return { type, turnOff: policies(input.turnOff, "turnOff") };
    case "confirmPolicyOff":
    case "cancelPolicyOff":
      return { type, requestId: id(input.requestId, "requestId") };
    case "reanchorWorkspace":
      return {
        type,
        name: text(input.name, "name", { max: LIMITS.name }),
        workspaceId:
          input.workspaceId === undefined || input.workspaceId === null
            ? null
            : id(input.workspaceId, "workspaceId", 255),
      };
  }
}
