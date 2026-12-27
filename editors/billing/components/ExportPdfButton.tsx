import { useState } from "react";
import { FileDown, Loader2 } from "lucide-react";
import type { InvoiceState } from "../private/index.js";
import {
  downloadBlob,
  invoicePdfFileName,
  isFiatCurrency,
} from "../lib/invoicePdf.js";
import { lendActQueue } from "../lib/reactForPdf.js";
import { Button } from "./Primitives.js";

/**
 * Export PDF for a submitted invoice (ticket 40). The PDF is drawn in this
 * browser from the published invoice the detail view already holds and saved
 * as `invoice-<number>.pdf`, like the invoice editor's draft export. Nothing
 * is sent anywhere. The PDF renderer loads only when the button is pressed.
 */
export function ExportPdfButton({ invoice }: { invoice: InvoiceState }) {
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState("");

  async function handleExport() {
    if (exporting) return;
    setExporting(true);
    setError("");
    try {
      const [{ pdf }, { invoicePdfDocument }] = await Promise.all([
        import("@react-pdf/renderer"),
        import("./InvoicePdfDocument.js"),
      ]);
      lendActQueue();
      const blob = await pdf(
        invoicePdfDocument(invoice, isFiatCurrency(invoice.currency)),
      ).toBlob();
      downloadBlob(blob, invoicePdfFileName(invoice.invoiceNo));
    } catch (err) {
      console.error("Could not export the invoice PDF:", err);
      setError("Could not export the PDF. Try again.");
    } finally {
      setExporting(false);
    }
  }

  return (
    <>
      <Button
        disabled={exporting}
        aria-busy={exporting || undefined}
        onClick={() => void handleExport()}
      >
        {exporting ? (
          <span className="bl-spin" aria-hidden="true">
            <Loader2 aria-hidden="true" />
          </span>
        ) : (
          <FileDown aria-hidden="true" />
        )}
        {exporting ? "Exporting PDF…" : "Export PDF"}
      </Button>
      {error ? (
        <p role="alert" className="bl-field-error">
          {error}
        </p>
      ) : null}
    </>
  );
}
