/**
 * Organization billing details under Settings -> Organization (ADR 0022).
 *
 * Administrators see an editable form using the same components, classes and
 * spacing as My profile in Private workspace (light and dark theme). Other
 * organization members see a read-only view. Former members and non-members
 * do not render this panel at all.
 */
import {
  CountryCodeField,
  Form,
} from "@powerhousedao/document-engineering/scalars";
import { Select, TextInput } from "@powerhousedao/document-engineering/ui";
import { useEffect, useId, useRef, useState } from "react";
import {
  validateOrganizationBillingDetails,
  type OrganizationBillingDetails,
  type OrganizationBillingDetailsInput,
  type OrganizationBillingDetailsIssue,
} from "../../../billing/organizationBillingDetails.js";
import {
  STATE_PROVINCE_OPTIONS,
  normalizeUsStateProvince,
} from "../../../billing/invoiceEditorOptions.js";
import {
  countryNameFromCode,
  isCountryCode,
  normalizeCountryValue,
} from "../../../billing/profileCountry.js";
import { BillingCommandError } from "../lib/billingClient.js";

interface FormState {
  legalName: string;
  taxId: string;
  corpRegId: string;
  streetAddress: string;
  extendedAddress: string;
  city: string;
  stateProvince: string;
  postalCode: string;
  country: string;
  email: string;
  tel: string;
}

const EMPTY_FORM: FormState = {
  legalName: "",
  taxId: "",
  corpRegId: "",
  streetAddress: "",
  extendedAddress: "",
  city: "",
  stateProvince: "",
  postalCode: "",
  country: "",
  email: "",
  tel: "",
};

function text(value: string | null | undefined): string {
  return value ?? "";
}

function optional(value: string): string | null {
  return value === "" ? null : value;
}

function formFromDetails(
  details: OrganizationBillingDetails | null,
): FormState {
  if (!details) return EMPTY_FORM;
  const country = normalizeCountryValue(details.address?.country);
  const stateProvince =
    country === "US"
      ? normalizeUsStateProvince(details.address?.stateProvince)
      : text(details.address?.stateProvince);
  return {
    legalName: text(details.legalName),
    taxId: text(details.taxId),
    corpRegId: text(details.corpRegId),
    streetAddress: text(details.address?.streetAddress),
    extendedAddress: text(details.address?.extendedAddress),
    city: text(details.address?.city),
    stateProvince,
    postalCode: text(details.address?.postalCode),
    country,
    email: text(details.email),
    tel: text(details.tel),
  };
}

function inputFromForm(form: FormState): OrganizationBillingDetailsInput {
  return {
    legalName: optional(form.legalName),
    taxId: optional(form.taxId),
    corpRegId: optional(form.corpRegId),
    address: {
      streetAddress: optional(form.streetAddress),
      extendedAddress: optional(form.extendedAddress),
      city: optional(form.city),
      stateProvince: optional(form.stateProvince),
      postalCode: optional(form.postalCode),
      country: optional(form.country),
    },
    email: optional(form.email),
    tel: optional(form.tel),
  };
}

const ISSUE_TO_FIELD: Readonly<Record<string, keyof FormState>> = {
  legalName: "legalName",
  taxId: "taxId",
  corpRegId: "corpRegId",
  "address.streetAddress": "streetAddress",
  "address.extendedAddress": "extendedAddress",
  "address.city": "city",
  "address.stateProvince": "stateProvince",
  "address.postalCode": "postalCode",
  "address.country": "country",
  email: "email",
  tel: "tel",
};

function issueMatches(
  field: keyof FormState,
  issueField: string | undefined,
): boolean {
  if (!issueField) return false;
  const normalized = issueField.replace(/^billingDetails\./, "");
  return ISSUE_TO_FIELD[normalized] === field || normalized === field;
}

function FieldError({ id, error }: { id: string; error?: string }) {
  if (!error) return null;
  return (
    <span id={`${id}-error`} className="bp-field-error" role="alert">
      {error}
    </span>
  );
}

function DetailsText({
  id,
  label,
  field,
  value,
  onChange,
  error,
  type = "text",
  placeholder,
}: {
  id: string;
  label: string;
  field: keyof FormState;
  value: string;
  onChange: (field: keyof FormState, value: string) => void;
  error?: string;
  type?: string;
  placeholder?: string;
}) {
  return (
    <div className="bp-field">
      <TextInput
        id={id}
        label={label}
        type={type}
        value={value}
        placeholder={placeholder}
        autoComplete={false}
        spellCheck={false}
        onChange={(event) => onChange(field, event.target.value)}
        className="bp-input"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
      />
      <FieldError id={id} error={error} />
    </div>
  );
}

function DetailsSelect({
  id,
  label,
  field,
  value,
  options,
  onChange,
  error,
  placeholder,
  searchable = false,
}: {
  id: string;
  label: string;
  field: keyof FormState;
  value: string;
  options: { label: string; value: string }[];
  onChange: (field: keyof FormState, value: string) => void;
  error?: string;
  placeholder?: string;
  searchable?: boolean;
}) {
  return (
    <div className="bp-field">
      <Select
        id={id}
        label={label}
        options={options}
        value={value}
        placeholder={placeholder}
        searchable={searchable}
        onChange={(selected) =>
          onChange(
            field,
            Array.isArray(selected) ? (selected[0] ?? "") : selected,
          )
        }
        className="bp-input"
        contentClassName="bp-select-panel"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
      />
      <FieldError id={id} error={error} />
    </div>
  );
}

const PANEL_PROPS = { contentClassName: "bp-select-panel" };

function DetailsCountry({
  id,
  value,
  onChange,
  error,
}: {
  id: string;
  value: string;
  onChange: (field: keyof FormState, value: string) => void;
  error?: string;
}) {
  const legacy = value !== "" && !isCountryCode(value);
  const describedBy =
    [legacy ? `${id}-saved` : null, error ? `${id}-error` : null]
      .filter(Boolean)
      .join(" ") || undefined;
  return (
    <div className="bp-field">
      <CountryCodeField
        id={id}
        name="country"
        label="Country"
        value={value}
        placeholder="Country"
        enableSearch
        includeDependentAreas
        onChange={(selected) => onChange("country", selected)}
        className="bp-input"
        {...PANEL_PROPS}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
      />
      {legacy ? (
        <span id={`${id}-saved`} className="bp-muted">
          Saved value: {value}. Choose a country from the list.
        </span>
      ) : null}
      <FieldError id={id} error={error} />
    </div>
  );
}

function formatCountryDisplay(code: string | null | undefined): string | null {
  if (!code) return null;
  const name = countryNameFromCode(code);
  return name ? `${name} (${code})` : code;
}

function formatSaveError(error: unknown): {
  issue?: OrganizationBillingDetailsIssue;
  banner?: string;
} {
  if (error instanceof BillingCommandError) {
    if (error.code === "INVALID_INPUT" && error.field) {
      return { issue: { field: error.field, message: error.message } };
    }
    if (error.code === "STALE_REVISION") {
      return {
        banner:
          "Settings or access changed since you loaded them. The latest settings have been reloaded — review and try again.",
      };
    }
    return { banner: error.message || "Could not save billing details." };
  }
  return {
    banner:
      error instanceof Error
        ? error.message
        : "Could not save billing details.",
  };
}

export function OrganizationBillingDetailsPanel({
  billingDetails,
  revision,
  canEdit,
  onSave,
}: {
  billingDetails: OrganizationBillingDetails | null;
  revision: number | null;
  canEdit: boolean;
  onSave?: (
    revision: number,
    details: OrganizationBillingDetails,
  ) => Promise<void>;
}) {
  const prefix = useId();
  const editable = canEdit && revision !== null && Boolean(onSave);
  const detailsKey = JSON.stringify(billingDetails);
  const [form, setForm] = useState<FormState>(() =>
    formFromDetails(billingDetails),
  );
  const [issue, setIssue] = useState<OrganizationBillingDetailsIssue | null>(
    null,
  );
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState("");
  const [saveError, setSaveError] = useState<string | null>(null);
  const keyRef = useRef(detailsKey);

  useEffect(() => {
    if (detailsKey === keyRef.current) return;
    keyRef.current = detailsKey;
    setForm(formFromDetails(billingDetails));
  }, [detailsKey, billingDetails]);

  const fieldId = (field: keyof FormState) => `${prefix}-${field}`;
  const errorFor = (field: keyof FormState) =>
    issue && issueMatches(field, issue.field) ? issue.message : undefined;

  function change(field: keyof FormState, value: string) {
    setForm((prev) => {
      const next = { ...prev, [field]: value };
      if (field === "country" && value === "US") {
        next.stateProvince = normalizeUsStateProvince(prev.stateProvince);
      }
      return next;
    });
    if (issue && issueMatches(field, issue.field)) setIssue(null);
    if (saved) setSaved("");
    if (saveError) setSaveError(null);
  }

  async function handleSave() {
    if (!canEdit || revision === null || !onSave) return;
    setSaved("");
    setSaveError(null);
    const checked = validateOrganizationBillingDetails(inputFromForm(form));
    if (!checked.ok) {
      setIssue(checked.issue);
      return;
    }
    setIssue(null);
    setSaving(true);
    try {
      await onSave(revision, checked.value);
      setForm(formFromDetails(checked.value));
      setSaved("Billing details saved.");
    } catch (error) {
      const formatted = formatSaveError(error);
      if (formatted.issue) setIssue(formatted.issue);
      if (formatted.banner) setSaveError(formatted.banner);
    } finally {
      setSaving(false);
    }
  }

  if (!editable) {
    const addr = billingDetails?.address ?? null;
    const countryDisplay = formatCountryDisplay(addr?.country);
    const rows: Array<[string, string]> = [];
    if (billingDetails) {
      rows.push(["Legal name", billingDetails.legalName]);
      if (billingDetails.taxId) rows.push(["Tax ID", billingDetails.taxId]);
      if (billingDetails.corpRegId) {
        rows.push(["Company registration", billingDetails.corpRegId]);
      }
      if (addr?.streetAddress) {
        rows.push(["Street address", addr.streetAddress]);
      }
      if (addr?.extendedAddress) {
        rows.push(["Address line 2", addr.extendedAddress]);
      }
      if (addr?.city) rows.push(["City", addr.city]);
      if (addr?.stateProvince) {
        rows.push(["State/Province", addr.stateProvince]);
      }
      if (addr?.postalCode) rows.push(["Postal code", addr.postalCode]);
      if (countryDisplay) rows.push(["Country", countryDisplay]);
      if (billingDetails.email) {
        rows.push(["Billing email", billingDetails.email]);
      }
      if (billingDetails.tel) rows.push(["Phone", billingDetails.tel]);
    }

    return (
      <section
        className="bl-panel bl-stack"
        aria-labelledby={`${prefix}-title`}
      >
        <h2 id={`${prefix}-title`}>Billing details</h2>
        <p className="bl-note">
          Shared with organization members and used to prefill the bill-to party
          on new drafts. Only an administrator can change these details.
        </p>
        {billingDetails ? (
          <dl className="bl-properties">
            {rows.map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="bl-note">
            No billing details have been set by an administrator yet.
          </p>
        )}
      </section>
    );
  }

  const field = (
    name: keyof FormState,
    label: string,
    type?: string,
    placeholder?: string,
  ) => (
    <DetailsText
      id={fieldId(name)}
      label={label}
      field={name}
      value={form[name]}
      onChange={change}
      error={errorFor(name)}
      type={type}
      placeholder={placeholder}
    />
  );

  return (
    <section className="bl-panel bl-stack" aria-labelledby={`${prefix}-title`}>
      <h2 id={`${prefix}-title`}>Billing details</h2>
      <p className="bl-note">
        Prefills the bill-to party on new drafts created by contributors.
        Existing drafts are not changed.
      </p>
      <div className="bp-private">
        <Form
          className="bp-profile-form"
          defaultValues={{ country: form.country || "" }}
          onSubmit={() => {
            void handleSave();
          }}
        >
          <fieldset className="bp-profile-group">
            <legend>Legal entity</legend>
            <div className="bp-profile-grid">
              {field("legalName", "Legal name")}
              {field("taxId", "Tax ID")}
              {field("corpRegId", "Company registration")}
            </div>
          </fieldset>
          <fieldset className="bp-profile-group">
            <legend>Address</legend>
            <div className="bp-profile-grid">
              {field("streetAddress", "Street address")}
              {field("extendedAddress", "Address line 2")}
              {field("city", "City")}
              {form.country === "US" ? (
                <DetailsSelect
                  id={fieldId("stateProvince")}
                  label="State/Province"
                  field="stateProvince"
                  value={form.stateProvince}
                  options={STATE_PROVINCE_OPTIONS}
                  onChange={change}
                  error={errorFor("stateProvince")}
                  placeholder="State/Province"
                  searchable
                />
              ) : (
                field(
                  "stateProvince",
                  "State/Province",
                  "text",
                  "State/Province",
                )
              )}
              {field("postalCode", "Postal code")}
              <DetailsCountry
                id={fieldId("country")}
                value={form.country}
                onChange={change}
                error={errorFor("country")}
              />
            </div>
          </fieldset>
          <fieldset className="bp-profile-group">
            <legend>Contact</legend>
            <div className="bp-profile-grid">
              {field("email", "Billing email", "email")}
              {field("tel", "Phone (optional)", "tel")}
            </div>
          </fieldset>
          <div className="bp-row">
            <button
              type="submit"
              className="bp-button"
              data-variant="primary"
              disabled={saving}
              onClick={(event) => {
                event.preventDefault();
                void handleSave();
              }}
            >
              {saving ? "Saving…" : "Save billing details"}
            </button>
            {saved ? (
              <span className="bp-badge" data-tone="green" role="status">
                {saved}
              </span>
            ) : null}
          </div>
          {saveError ? (
            <p className="bp-field-error" role="alert">
              {saveError}
            </p>
          ) : null}
        </Form>
      </div>
    </section>
  );
}
