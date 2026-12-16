/**
 * The PDF of a submitted invoice, drawn with @react-pdf (ticket 40).
 *
 * A copy of the invoice package's `InvoicePDF` (@powerhousedao/invoice 2.0.1,
 * editors/invoice-editor/InvoicePDF.tsx): same page, sections, labels and
 * number formats, so a submitted invoice exports like a draft does. The
 * package does not export `InvoicePDF` from a public entry, and Billing never
 * deep-imports its dist files, so the layout lives here.
 *
 * Loaded only when someone presses Export PDF.
 */
import { Document, Page, StyleSheet, Text, View } from "@react-pdf/renderer";
import type { DocumentProps } from "@react-pdf/renderer";
import type { ReactElement } from "react";
import type { InvoiceState } from "../private/index.js";
import {
  countryName,
  formatPdfCurrency,
  formatPdfDate,
  formatPdfDecimal,
  formatPdfMoney,
  formatPdfQuantity,
  formatPdfUnitPrice,
  invoicePdfTotals,
  joinParts,
} from "../lib/invoicePdf.js";

type Party = InvoiceState["issuer"];
type PaymentRouting = Party["paymentRouting"];
type LineItem = InvoiceState["lineItems"][number];

/** Keeps names and ids whole instead of hyphenating them across lines. */
const noHyphenation = (word: string) => [word];

const PAGE_PADDING_X = 30;

const styles = StyleSheet.create({
  page: {
    fontFamily: "Helvetica",
    fontSize: 10,
    color: "#111827",
    backgroundColor: "#FFFFFF",
    paddingTop: 40,
    paddingBottom: 56,
    paddingHorizontal: PAGE_PADDING_X,
  },
  runningHeader: {
    position: "absolute",
    top: 16,
    left: PAGE_PADDING_X,
    right: PAGE_PADDING_X,
    fontSize: 8,
    color: "#9ea0a2",
    textAlign: "right",
  },
  footer: {
    position: "absolute",
    bottom: 22,
    left: PAGE_PADDING_X,
    right: PAGE_PADDING_X,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    borderTopWidth: 0.5,
    borderTopColor: "#E5E7EB",
    paddingTop: 6,
  },
  footerText: { fontSize: 9, color: "#374151" },
  pageNumber: { fontSize: 9, color: "#6B7280", textAlign: "right" },
  issuerName: {
    fontSize: 18,
    fontWeight: "bold",
    marginBottom: 20,
    paddingRight: 100,
  },
  metaRow: { flexDirection: "row", gap: 10, alignItems: "flex-start" },
  metaLabel: { fontSize: 11, marginBottom: 4, color: "#9ea0a2" },
  metaValue: { fontSize: 11 },
  parties: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginTop: 20,
  },
  partyColumn: { width: "48%", minWidth: 0, flexDirection: "column" },
  sectionTitle: { marginBottom: 5, fontSize: 12, color: "#9ea0a2" },
  row: { flexDirection: "row" },
  infoLabel: { color: "#9ea0a2", fontSize: 9, marginRight: 5, width: 62 },
  infoValue: {
    fontSize: 9,
    color: "#4B5563",
    marginBottom: 4,
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
  },
  paymentSection: { marginTop: 16 },
  paymentColumns: { flexDirection: "row", gap: 12 },
  paymentColumn: { flex: 1 },
  table: { marginTop: 20 },
  tableHeader: {
    flexDirection: "row",
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: "#E5E7EB",
    fontSize: 9,
    textTransform: "uppercase",
    color: "#9ea0a2",
    letterSpacing: 1,
  },
  tableRow: {
    flexDirection: "row",
    paddingVertical: 6,
    borderBottomWidth: 0.5,
    borderBottomColor: "#F3F4F6",
    alignItems: "flex-start",
  },
  itemDescription: { fontWeight: "bold", color: "#374151" },
  colDescription: { width: "36%", paddingRight: 8 },
  colQuantity: { width: "10%", textAlign: "right" },
  colUnitPrice: { width: "18%", textAlign: "right" },
  colTax: { width: "12%", textAlign: "right" },
  colTotal: { width: "24%", textAlign: "right" },
  summary: { flexDirection: "row", gap: 20, marginTop: 20 },
  notes: { flex: 1 },
  notesText: { fontSize: 9, color: "#4B5563" },
  totals: { flex: 1, alignItems: "flex-end" },
  totalRow: {
    flexDirection: "row",
    justifyContent: "flex-end",
    marginBottom: 8,
    width: "100%",
  },
  totalLabel: {
    marginRight: 8,
    color: "#6B7280",
    width: 120,
    textAlign: "right",
  },
  totalValue: { width: 160, textAlign: "right", color: "#374151" },
  totalRowBold: {
    flexDirection: "row",
    justifyContent: "flex-end",
    borderTopWidth: 1,
    borderTopColor: "#E5E7EB",
    paddingTop: 8,
    width: "100%",
  },
  totalLabelBold: {
    marginRight: 8,
    fontWeight: "bold",
    width: 120,
    textAlign: "right",
  },
  totalValueBold: { width: 160, textAlign: "right", fontWeight: "bold" },
});

/** A label and its value; nothing when the value is empty. */
function InfoRow({
  label,
  value,
}: {
  label: string;
  value: string | null | undefined;
}) {
  if (!value) return null;
  return (
    <View style={styles.row}>
      <Text style={styles.infoLabel}>{label}</Text>
      <Text style={styles.infoValue} hyphenationCallback={noHyphenation}>
        {value}
      </Text>
    </View>
  );
}

/** Address lines under one "Address:" label. */
function AddressRows({ lines }: { lines: string[] }) {
  return (
    <>
      {lines.map((line, index) => (
        <InfoRow
          key={`${index}-${line}`}
          label={index === 0 ? "Address:" : ""}
          value={line}
        />
      ))}
    </>
  );
}

function PartySection({ title, party }: { title: string; party: Party }) {
  const address = party.address;
  const addressLines = [
    address?.streetAddress?.trim() ?? "",
    address?.extendedAddress?.trim() ?? "",
    joinParts([
      address?.city,
      address?.stateProvince,
      countryName(address?.country || party.country),
    ]),
  ].filter(Boolean);
  return (
    <View style={styles.partyColumn}>
      <Text style={styles.sectionTitle}>{title}</Text>
      <InfoRow label="Name:" value={party.name} />
      <InfoRow
        label="Tax/Corp ID:"
        value={party.id?.taxId || party.id?.corpRegId}
      />
      <AddressRows lines={addressLines} />
      <InfoRow label="Postcode:" value={address?.postalCode} />
      <InfoRow label="Email:" value={party.contactInfo?.email} />
    </View>
  );
}

function PaymentSectionFiat({
  paymentRouting,
}: {
  paymentRouting: PaymentRouting;
}) {
  const bank = paymentRouting?.bank;
  if (!bank) return null;
  const intermediary = bank.intermediaryBank;
  const addressLines = [
    bank.address.streetAddress?.trim() ?? "",
    bank.address.extendedAddress?.trim() ?? "",
    joinParts([
      bank.address.city,
      bank.address.stateProvince,
      countryName(bank.address.country),
    ]),
  ].filter(Boolean);
  return (
    <View style={styles.paymentColumns}>
      <View style={styles.paymentColumn}>
        <InfoRow label="Bank Name:" value={bank.name} />
        <AddressRows lines={addressLines} />
        <InfoRow label="Postcode:" value={bank.address.postalCode} />
      </View>
      <View style={styles.paymentColumn}>
        <InfoRow label="Beneficiary:" value={bank.beneficiary} />
        <InfoRow label="Acct No:" value={bank.accountNum} />
        <InfoRow label="ABA/ACH:" value={bank.ABA} />
        <InfoRow label="BIC/SWIFT:" value={bank.BIC || bank.SWIFT} />
        <InfoRow label="Acct Type:" value={bank.accountType} />
        <InfoRow label="Memo:" value={bank.memo} />
        {intermediary?.accountNum ? (
          <>
            <InfoRow label="Intermediary Bank:" value={intermediary.name} />
            <InfoRow
              label="Intermediary Acct:"
              value={intermediary.accountNum}
            />
            <InfoRow
              label="Intermediary Type:"
              value={intermediary.accountType}
            />
            <InfoRow
              label="Intermediary Beneficiary:"
              value={intermediary.beneficiary}
            />
            <InfoRow label="Intermediary ABA:" value={intermediary.ABA} />
            <InfoRow
              label="Intermediary BIC/SWIFT:"
              value={intermediary.BIC || intermediary.SWIFT}
            />
            <InfoRow
              label="Intermediary Address:"
              value={joinParts([
                intermediary.address.streetAddress,
                intermediary.address.extendedAddress,
              ])}
            />
            <InfoRow
              label="Intermediary Location:"
              value={joinParts([
                intermediary.address.city,
                intermediary.address.stateProvince,
                intermediary.address.postalCode,
              ])}
            />
            <InfoRow
              label="Intermediary Country:"
              value={countryName(intermediary.address.country)}
            />
            <InfoRow label="Intermediary Memo:" value={intermediary.memo} />
          </>
        ) : null}
      </View>
    </View>
  );
}

function PaymentSectionCrypto({
  paymentRouting,
}: {
  paymentRouting: PaymentRouting;
}) {
  const wallet = paymentRouting?.wallet;
  if (!wallet) return null;
  return (
    <View>
      <InfoRow label="Chain:" value={wallet.chainName} />
      <InfoRow label="Address:" value={wallet.address} />
    </View>
  );
}

/** One table row; never split across pages. */
function InvoiceLineItem({
  item,
  currency,
}: {
  item: LineItem;
  currency: string;
}) {
  return (
    <View style={styles.tableRow} wrap={false}>
      <View style={styles.colDescription}>
        <Text
          style={styles.itemDescription}
          hyphenationCallback={noHyphenation}
        >
          {item.description}
        </Text>
      </View>
      <Text style={styles.colQuantity}>{formatPdfQuantity(item.quantity)}</Text>
      <Text style={styles.colUnitPrice}>
        {formatPdfUnitPrice(item.unitPriceTaxExcl, currency)}
      </Text>
      <Text style={styles.colTax}>
        {`${formatPdfDecimal(item.taxPercent, 2)}%`}
      </Text>
      <Text style={styles.colTotal}>
        {formatPdfCurrency(item.quantity * item.unitPriceTaxIncl, currency)}
      </Text>
    </View>
  );
}

function MetaCell({
  grow,
  label,
  value,
  bold = false,
}: {
  grow: number;
  label: string;
  value: string;
  bold?: boolean;
}) {
  return (
    <View style={{ flexGrow: grow, flexBasis: 0 }}>
      <Text style={styles.metaLabel}>{label}</Text>
      <Text
        style={
          bold ? [styles.metaValue, { fontWeight: "bold" }] : styles.metaValue
        }
      >
        {value}
      </Text>
    </View>
  );
}

/**
 * The PDF document for `invoice`. `fiatMode` picks the bank account (fiat) or
 * the wallet (token) for the payment section, as the package does.
 */
export function invoicePdfDocument(
  invoice: InvoiceState,
  fiatMode: boolean,
): ReactElement<DocumentProps> {
  const totals = invoicePdfTotals(invoice);
  const dueDate = formatPdfDate(invoice.dateDue);
  const deliveryDate = formatPdfDate(invoice.dateDelivered);
  const runningTitle = joinParts([
    invoice.issuer.name,
    invoice.invoiceNo ? `Invoice ${invoice.invoiceNo}` : null,
  ]);

  return (
    <Document>
      <Page size="A4" style={styles.page} wrap>
        <Text
          fixed
          style={styles.runningHeader}
          render={({ pageNumber }) => (pageNumber > 1 ? runningTitle : "")}
        />
        <View wrap={false}>
          <Text style={styles.issuerName} hyphenationCallback={noHyphenation}>
            {invoice.issuer.name}
          </Text>
          <View style={styles.metaRow}>
            <MetaCell
              grow={1.6}
              label="Invoice number"
              value={invoice.invoiceNo}
            />
            <MetaCell
              grow={1}
              label="Invoice date"
              value={formatPdfDate(invoice.dateIssued)}
            />
            {deliveryDate ? (
              <MetaCell grow={1} label="Delivery date" value={deliveryDate} />
            ) : null}
            {dueDate ? (
              <MetaCell grow={1} label="Due date" value={dueDate} />
            ) : null}
            <MetaCell
              grow={1.2}
              label={`Invoice of ${invoice.currency}`}
              value={formatPdfMoney(totals.total, invoice.currency)}
              bold
            />
          </View>
        </View>

        <View style={styles.parties} wrap={false}>
          <PartySection title="Issuer" party={invoice.issuer} />
          <PartySection title="Payer" party={invoice.payer} />
        </View>

        <View style={styles.paymentSection} wrap={false}>
          <Text style={styles.sectionTitle}>Payment Information</Text>
          {fiatMode ? (
            <PaymentSectionFiat
              paymentRouting={invoice.issuer.paymentRouting}
            />
          ) : (
            <PaymentSectionCrypto
              paymentRouting={invoice.issuer.paymentRouting}
            />
          )}
        </View>

        <View style={styles.table}>
          <View style={styles.tableHeader} fixed>
            <Text style={styles.colDescription}>Description</Text>
            <Text style={styles.colQuantity}>Qty</Text>
            <Text style={styles.colUnitPrice}>Unit price</Text>
            <Text style={styles.colTax}>Tax %</Text>
            <Text style={styles.colTotal}>Total</Text>
          </View>
          {invoice.lineItems.map((item) => (
            <InvoiceLineItem
              key={item.id}
              item={item}
              currency={invoice.currency}
            />
          ))}
        </View>

        <View style={styles.summary} wrap={false}>
          <View style={styles.notes}>
            {invoice.notes ? (
              <>
                <Text style={[styles.sectionTitle, { marginBottom: 10 }]}>
                  Notes
                </Text>
                <Text style={styles.notesText}>{invoice.notes}</Text>
              </>
            ) : null}
          </View>
          <View style={styles.totals}>
            <View style={styles.totalRow}>
              <Text style={styles.totalLabel}>Subtotal</Text>
              <Text style={styles.totalValue}>
                {formatPdfCurrency(totals.subtotal, invoice.currency)}
              </Text>
            </View>
            <View style={styles.totalRow}>
              <Text style={styles.totalLabel}>Tax</Text>
              <Text style={styles.totalValue}>
                {formatPdfCurrency(totals.tax, invoice.currency)}
              </Text>
            </View>
            <View style={styles.totalRowBold}>
              <Text style={styles.totalLabelBold}>Total</Text>
              <Text style={styles.totalValueBold}>
                {formatPdfCurrency(totals.total, invoice.currency)}
              </Text>
            </View>
          </View>
        </View>

        <View style={styles.footer} fixed>
          <Text style={styles.footerText}>
            {dueDate ? `Please pay by ${dueDate}.` : ""}
          </Text>
          <Text
            style={styles.pageNumber}
            render={({ pageNumber, totalPages }) =>
              `${pageNumber}/${totalPages}`
            }
          />
        </View>
      </Page>
    </Document>
  );
}
