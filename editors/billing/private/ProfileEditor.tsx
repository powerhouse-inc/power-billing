/**
 * "My profile" in the private workspace: one private legal entity and payment
 * routing record, saved as a document and used to prefill new drafts.
 *
 * The fields follow the Invoice v2 editor's issuer form: the country is the
 * shared CountryCodeField (ISO alpha-2 code), US states use the same Select,
 * bank and wallet choices use the invoice editor's option lists, and the
 * default currency uses the same tickers.
 */
import {
  CountryCodeField,
  Form,
} from "@powerhousedao/document-engineering/scalars";
import { Select, TextInput } from "@powerhousedao/document-engineering/ui";
import { useEffect, useId, useRef, useState } from "react";
import {
  validateContributorProfile,
  type ContributorProfileValues,
  type NormalizedContributorProfile,
  type ProfileIssue,
} from "../../../billing/contributorProfile.js";
import {
  ACCOUNT_TYPE_OPTIONS,
  CHAIN_OPTIONS,
  CURRENCY_OPTIONS,
  STATE_PROVINCE_OPTIONS,
  chainPresetFor,
  normalizeUsStateProvince,
} from "../../../billing/invoiceEditorOptions.js";
import {
  isCountryCode,
  normalizeCountryValue,
} from "../../../billing/profileCountry.js";
import type { ContributorProfileState } from "./contributor-profile-model.js";

interface FormState {
  name: string;
  taxId: string;
  corpRegId: string;
  currency: string;
  country: string;
  streetAddress: string;
  extendedAddress: string;
  city: string;
  stateProvince: string;
  postalCode: string;
  email: string;
  tel: string;
  bankName: string;
  bankBeneficiary: string;
  accountNum: string;
  accountType: string;
  bankABA: string;
  bankBIC: string;
  bankMemo: string;
  bankStreetAddress: string;
  bankExtendedAddress: string;
  bankCity: string;
  bankPostalCode: string;
  bankStateProvince: string;
  bankCountry: string;
  intermediaryName: string;
  intermediaryBeneficiary: string;
  intermediaryAccountNum: string;
  intermediaryAccountType: string;
  intermediaryABA: string;
  intermediaryBIC: string;
  intermediaryMemo: string;
  intermediaryStreetAddress: string;
  intermediaryExtendedAddress: string;
  intermediaryCity: string;
  intermediaryPostalCode: string;
  intermediaryStateProvince: string;
  intermediaryCountry: string;
  walletChainName: string;
  walletChainId: string;
  walletAddress: string;
  walletRpc: string;
}

const EMPTY_FORM: FormState = {
  name: "",
  taxId: "",
  corpRegId: "",
  currency: "",
  country: "",
  streetAddress: "",
  extendedAddress: "",
  city: "",
  stateProvince: "",
  postalCode: "",
  email: "",
  tel: "",
  bankName: "",
  bankBeneficiary: "",
  accountNum: "",
  accountType: "",
  bankABA: "",
  bankBIC: "",
  bankMemo: "",
  bankStreetAddress: "",
  bankExtendedAddress: "",
  bankCity: "",
  bankPostalCode: "",
  bankStateProvince: "",
  bankCountry: "",
  intermediaryName: "",
  intermediaryBeneficiary: "",
  intermediaryAccountNum: "",
  intermediaryAccountType: "",
  intermediaryABA: "",
  intermediaryBIC: "",
  intermediaryMemo: "",
  intermediaryStreetAddress: "",
  intermediaryExtendedAddress: "",
  intermediaryCity: "",
  intermediaryPostalCode: "",
  intermediaryStateProvince: "",
  intermediaryCountry: "",
  walletChainName: "",
  walletChainId: "",
  walletAddress: "",
  walletRpc: "",
};

function text(value: string | null | undefined): string {
  return value ?? "";
}

function mergedCountry(
  addressValue: string | null | undefined,
  topValue: string | null | undefined,
): string {
  const address = normalizeCountryValue(addressValue);
  const top = normalizeCountryValue(topValue);
  if (isCountryCode(address)) return address;
  if (isCountryCode(top)) return top;
  return address || top;
}

function formFromValues(
  profile: ContributorProfileValues | NormalizedContributorProfile | null,
): FormState {
  if (!profile) return EMPTY_FORM;
  const country = mergedCountry(profile.address?.country, profile.country);
  const bankCountry = normalizeCountryValue(
    profile.paymentRouting?.bank?.address?.country,
  );
  const intermediaryCountry = normalizeCountryValue(
    profile.paymentRouting?.bank?.intermediaryBank?.address?.country,
  );
  const wallet = profile.paymentRouting?.wallet;
  const chain = chainPresetFor(wallet?.chainId, wallet?.chainName);
  const usState = (value: string | null | undefined) =>
    country === "US" ? normalizeUsStateProvince(value) : text(value);
  const usBankState = (value: string | null | undefined) =>
    bankCountry === "US" ? normalizeUsStateProvince(value) : text(value);
  const usIntermediaryState = (value: string | null | undefined) =>
    intermediaryCountry === "US"
      ? normalizeUsStateProvince(value)
      : text(value);
  return {
    name: text(profile.name),
    taxId: text(profile.id?.taxId),
    corpRegId: text(profile.id?.corpRegId),
    currency: text(profile.currency),
    country,
    streetAddress: text(profile.address?.streetAddress),
    extendedAddress: text(profile.address?.extendedAddress),
    city: text(profile.address?.city),
    stateProvince: usState(profile.address?.stateProvince),
    postalCode: text(profile.address?.postalCode),
    email: text(profile.contactInfo?.email),
    tel: text(profile.contactInfo?.tel),
    bankName: text(profile.paymentRouting?.bank?.name),
    bankBeneficiary: text(profile.paymentRouting?.bank?.beneficiary),
    accountNum: text(profile.paymentRouting?.bank?.accountNum),
    accountType: text(profile.paymentRouting?.bank?.accountType),
    bankABA: text(profile.paymentRouting?.bank?.ABA),
    bankBIC: text(
      profile.paymentRouting?.bank?.BIC ?? profile.paymentRouting?.bank?.SWIFT,
    ),
    bankMemo: text(profile.paymentRouting?.bank?.memo),
    bankStreetAddress: text(
      profile.paymentRouting?.bank?.address?.streetAddress,
    ),
    bankExtendedAddress: text(
      profile.paymentRouting?.bank?.address?.extendedAddress,
    ),
    bankCity: text(profile.paymentRouting?.bank?.address?.city),
    bankPostalCode: text(profile.paymentRouting?.bank?.address?.postalCode),
    bankStateProvince: usBankState(
      profile.paymentRouting?.bank?.address?.stateProvince,
    ),
    bankCountry,
    intermediaryName: text(
      profile.paymentRouting?.bank?.intermediaryBank?.name,
    ),
    intermediaryBeneficiary: text(
      profile.paymentRouting?.bank?.intermediaryBank?.beneficiary,
    ),
    intermediaryAccountNum: text(
      profile.paymentRouting?.bank?.intermediaryBank?.accountNum,
    ),
    intermediaryAccountType: text(
      profile.paymentRouting?.bank?.intermediaryBank?.accountType,
    ),
    intermediaryABA: text(profile.paymentRouting?.bank?.intermediaryBank?.ABA),
    intermediaryBIC: text(
      profile.paymentRouting?.bank?.intermediaryBank?.BIC ??
        profile.paymentRouting?.bank?.intermediaryBank?.SWIFT,
    ),
    intermediaryMemo: text(
      profile.paymentRouting?.bank?.intermediaryBank?.memo,
    ),
    intermediaryStreetAddress: text(
      profile.paymentRouting?.bank?.intermediaryBank?.address?.streetAddress,
    ),
    intermediaryExtendedAddress: text(
      profile.paymentRouting?.bank?.intermediaryBank?.address?.extendedAddress,
    ),
    intermediaryCity: text(
      profile.paymentRouting?.bank?.intermediaryBank?.address?.city,
    ),
    intermediaryPostalCode: text(
      profile.paymentRouting?.bank?.intermediaryBank?.address?.postalCode,
    ),
    intermediaryStateProvince: usIntermediaryState(
      profile.paymentRouting?.bank?.intermediaryBank?.address?.stateProvince,
    ),
    intermediaryCountry,
    walletChainName: chain ? chain.chainName : text(wallet?.chainName),
    walletChainId: chain ? chain.chainId : text(wallet?.chainId),
    walletAddress: text(wallet?.address),
    walletRpc: chain ? chain.rpc : text(wallet?.rpc),
  };
}

function optional(value: string): string | null {
  return value === "" ? null : value;
}

function valuesFromForm(
  form: FormState,
  includeIntermediary: boolean,
): ContributorProfileValues {
  return {
    name: optional(form.name),
    id: {
      taxId: optional(form.taxId),
      corpRegId: optional(form.corpRegId),
    },
    address: {
      streetAddress: optional(form.streetAddress),
      extendedAddress: optional(form.extendedAddress),
      city: optional(form.city),
      postalCode: optional(form.postalCode),
      stateProvince: optional(form.stateProvince),
      country: optional(form.country),
    },
    contactInfo: {
      email: optional(form.email),
      tel: optional(form.tel),
    },
    country: optional(form.country),
    currency: optional(form.currency),
    paymentRouting: {
      bank: {
        name: optional(form.bankName),
        beneficiary: optional(form.bankBeneficiary),
        accountNum: optional(form.accountNum),
        accountType: optional(form.accountType),
        ABA: optional(form.bankABA),
        BIC: optional(form.bankBIC),
        SWIFT: optional(form.bankBIC),
        memo: optional(form.bankMemo),
        address: {
          streetAddress: optional(form.bankStreetAddress),
          extendedAddress: optional(form.bankExtendedAddress),
          city: optional(form.bankCity),
          postalCode: optional(form.bankPostalCode),
          stateProvince: optional(form.bankStateProvince),
          country: optional(form.bankCountry),
        },
        intermediaryBank: includeIntermediary
          ? {
              name: optional(form.intermediaryName),
              beneficiary: optional(form.intermediaryBeneficiary),
              accountNum: optional(form.intermediaryAccountNum),
              accountType: optional(form.intermediaryAccountType),
              ABA: optional(form.intermediaryABA),
              BIC: optional(form.intermediaryBIC),
              SWIFT: optional(form.intermediaryBIC),
              memo: optional(form.intermediaryMemo),
              address: {
                streetAddress: optional(form.intermediaryStreetAddress),
                extendedAddress: optional(form.intermediaryExtendedAddress),
                city: optional(form.intermediaryCity),
                postalCode: optional(form.intermediaryPostalCode),
                stateProvince: optional(form.intermediaryStateProvince),
                country: optional(form.intermediaryCountry),
              },
            }
          : null,
      },
      wallet: {
        chainName: optional(form.walletChainName),
        chainId: optional(form.walletChainId),
        address: optional(form.walletAddress),
        rpc: optional(form.walletRpc),
      },
    },
  };
}

function hasBank(form: FormState): boolean {
  return Boolean(
    form.bankName ||
    form.bankBeneficiary ||
    form.accountNum ||
    form.accountType ||
    form.bankABA ||
    form.bankBIC ||
    form.bankMemo ||
    form.bankStreetAddress ||
    form.bankExtendedAddress ||
    form.bankCity ||
    form.bankPostalCode ||
    form.bankStateProvince ||
    form.bankCountry ||
    hasIntermediary(form),
  );
}

function hasIntermediary(form: FormState): boolean {
  return Boolean(
    form.intermediaryName ||
    form.intermediaryBeneficiary ||
    form.intermediaryAccountNum ||
    form.intermediaryAccountType ||
    form.intermediaryABA ||
    form.intermediaryBIC ||
    form.intermediaryMemo ||
    form.intermediaryStreetAddress ||
    form.intermediaryExtendedAddress ||
    form.intermediaryCity ||
    form.intermediaryPostalCode ||
    form.intermediaryStateProvince ||
    form.intermediaryCountry,
  );
}

function hasWallet(form: FormState): boolean {
  return Boolean(
    form.walletChainName ||
    form.walletChainId ||
    form.walletAddress ||
    form.walletRpc,
  );
}

function messageOf(error: unknown): string {
  return error instanceof Error
    ? error.message
    : "Could not save your profile.";
}

function issueMatches(
  field: keyof FormState,
  issueField: string | undefined,
): boolean {
  if (!issueField) return false;
  if (field === issueField) return true;
  if (
    field === "country" &&
    (issueField === "addressCountry" || issueField === "country")
  ) {
    return true;
  }
  if (
    field === "bankBIC" &&
    (issueField === "bankBIC" || issueField === "bankSWIFT")
  ) {
    return true;
  }
  if (
    field === "intermediaryBIC" &&
    (issueField === "intermediaryBIC" || issueField === "intermediarySWIFT")
  ) {
    return true;
  }
  return false;
}

function FieldError({ id, error }: { id: string; error?: string }) {
  if (!error) return null;
  return (
    <span id={`${id}-error`} className="bp-field-error" role="alert">
      {error}
    </span>
  );
}

function ProfileText({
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

function ProfileSelect({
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

/**
 * CountryCodeField's types omit `contentClassName`, but CountryCodePicker spreads
 * unknown props into Select, which applies it to the dropdown panel.
 */
const PANEL_PROPS = { contentClassName: "bp-select-panel" };

function ProfileCountry({
  id,
  label,
  field,
  value,
  onChange,
  error,
}: {
  id: string;
  label: string;
  field: keyof FormState;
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
        name={field}
        label={label}
        value={value}
        placeholder={label}
        enableSearch
        includeDependentAreas
        onChange={(selected) => onChange(field, selected)}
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

export function ProfileEditor({
  profile,
  onSave,
}: {
  profile: ContributorProfileState | null;
  onSave: (values: ContributorProfileValues) => Promise<void>;
}) {
  const prefix = useId();
  const [form, setForm] = useState<FormState>(() => formFromValues(profile));
  const [showIntermediary, setShowIntermediary] = useState(() =>
    hasIntermediary(formFromValues(profile)),
  );
  const [issue, setIssue] = useState<ProfileIssue | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState("");
  const [saveError, setSaveError] = useState<string | null>(null);
  const stampRef = useRef(profile?.updatedAt ?? "");

  useEffect(() => {
    const stamp = profile?.updatedAt ?? "";
    if (stamp === stampRef.current) return;
    stampRef.current = stamp;
    const next = formFromValues(profile);
    setForm(next);
    setShowIntermediary(hasIntermediary(next));
  }, [profile]);

  const fieldId = (field: string) => `${prefix}-${field}`;
  const errorFor = (field: keyof FormState) =>
    issue && issueMatches(field, issue.field) ? issue.message : undefined;

  function clearFeedback(fields: (keyof FormState)[]) {
    if (issue && fields.some((name) => issueMatches(name, issue.field))) {
      setIssue(null);
    }
    if (saved) setSaved("");
    if (saveError) setSaveError(null);
  }

  function change(field: keyof FormState, value: string) {
    setForm((prev) => {
      const next = { ...prev, [field]: value };
      if (field === "country" && value === "US") {
        next.stateProvince = normalizeUsStateProvince(prev.stateProvince);
      }
      if (field === "bankCountry" && value === "US") {
        next.bankStateProvince = normalizeUsStateProvince(
          prev.bankStateProvince,
        );
      }
      if (field === "intermediaryCountry" && value === "US") {
        next.intermediaryStateProvince = normalizeUsStateProvince(
          prev.intermediaryStateProvince,
        );
      }
      return next;
    });
    clearFeedback([field]);
  }

  function updateFields(updates: Partial<FormState>) {
    setForm((prev) => ({ ...prev, ...updates }));
    clearFeedback(Object.keys(updates) as (keyof FormState)[]);
  }

  function changeChain(chainId: string) {
    if (!chainId) {
      updateFields({
        walletChainId: "",
        walletChainName: "",
        walletRpc: "",
      });
      return;
    }
    const preset = chainPresetFor(chainId, null);
    if (!preset) return;
    updateFields({
      walletChainId: preset.chainId,
      walletChainName: preset.chainName,
      walletRpc: preset.rpc,
    });
  }

  async function save() {
    setSaved("");
    setSaveError(null);
    const checked = validateContributorProfile(
      valuesFromForm(form, showIntermediary),
    );
    if (!checked.ok) {
      setIssue(checked.issue);
      return;
    }
    setIssue(null);
    setSaving(true);
    try {
      await onSave(checked.value);
      const next = formFromValues(checked.value);
      setForm(next);
      setShowIntermediary(
        Boolean(checked.value.paymentRouting?.bank?.intermediaryBank),
      );
      setSaved("Profile saved.");
    } catch (error) {
      setSaveError(messageOf(error));
    } finally {
      setSaving(false);
    }
  }

  const field = (name: keyof FormState, label: string, type?: string) => (
    <ProfileText
      id={fieldId(name)}
      label={label}
      field={name}
      value={form[name]}
      onChange={change}
      error={errorFor(name)}
      type={type}
    />
  );

  const countryField = (
    name: "country" | "bankCountry" | "intermediaryCountry",
    label = "Country",
  ) => (
    <ProfileCountry
      id={fieldId(name)}
      label={label}
      field={name}
      value={form[name]}
      onChange={change}
      error={errorFor(name)}
    />
  );

  const stateField = (
    countryFieldName: "country" | "bankCountry" | "intermediaryCountry",
    name: "stateProvince" | "bankStateProvince" | "intermediaryStateProvince",
  ) =>
    form[countryFieldName] === "US" ? (
      <ProfileSelect
        id={fieldId(name)}
        label="State/Province"
        field={name}
        value={form[name]}
        options={STATE_PROVINCE_OPTIONS}
        onChange={change}
        error={errorFor(name)}
        placeholder="State/Province"
        searchable
      />
    ) : (
      <ProfileText
        id={fieldId(name)}
        label="State/Province"
        field={name}
        value={form[name]}
        onChange={change}
        error={errorFor(name)}
        placeholder="State/Province"
      />
    );

  const accountTypeField = (
    name: "accountType" | "intermediaryAccountType",
  ) => (
    <ProfileSelect
      id={fieldId(name)}
      label="Account type"
      field={name}
      value={form[name]}
      options={ACCOUNT_TYPE_OPTIONS}
      onChange={change}
      error={errorFor(name)}
      placeholder="Not set"
    />
  );

  return (
    <section className="bp-section" aria-labelledby={`${prefix}-title`}>
      <h3 id={`${prefix}-title`} className="bp-section-title">
        My profile
      </h3>
      <p className="bp-muted">
        Prefills new drafts. It stays in your private workspace and reaches your
        organization only as your business and payment details on an invoice you
        submit.
      </p>
      <Form
        className="bp-profile-form"
        defaultValues={{
          country: form.country || "",
          bankCountry: form.bankCountry || "",
          intermediaryCountry: form.intermediaryCountry || "",
        }}
        onSubmit={() => {
          void save();
        }}
      >
        <fieldset className="bp-profile-group">
          <legend>Legal entity</legend>
          <div className="bp-profile-grid">
            {field("name", "Legal entity name")}
            {field("taxId", "Tax ID")}
            {field("corpRegId", "Company registration")}
            <ProfileSelect
              id={fieldId("currency")}
              label="Default currency"
              field="currency"
              value={form.currency}
              options={CURRENCY_OPTIONS}
              onChange={change}
              error={errorFor("currency")}
              placeholder="Not set"
            />
          </div>
        </fieldset>
        <fieldset className="bp-profile-group">
          <legend>Address</legend>
          <div className="bp-profile-grid">
            {field("streetAddress", "Street address")}
            {field("extendedAddress", "Address line 2")}
            {field("city", "City")}
            {stateField("country", "stateProvince")}
            {field("postalCode", "Postal code")}
            {countryField("country")}
          </div>
        </fieldset>
        <fieldset className="bp-profile-group">
          <legend>Contact</legend>
          <div className="bp-profile-grid">
            {field("email", "Email", "email")}
            {field("tel", "Phone", "tel")}
          </div>
        </fieldset>
        <details className="bp-details" open={hasBank(form) || undefined}>
          <summary>Bank account (optional)</summary>
          <div className="bp-profile-form">
            <div className="bp-profile-grid">
              {field("bankName", "Bank name")}
              {field("bankBeneficiary", "Beneficiary")}
              {field("accountNum", "Account number")}
              {accountTypeField("accountType")}
              {field("bankABA", "Routing number (ABA/ACH)")}
              {field("bankBIC", "SWIFT/BIC")}
              {field("bankMemo", "Memo")}
            </div>
            <fieldset className="bp-profile-group">
              <legend>Bank address</legend>
              <div className="bp-profile-grid">
                {field("bankStreetAddress", "Street address")}
                {field("bankExtendedAddress", "Address line 2")}
                {field("bankCity", "City")}
                {stateField("bankCountry", "bankStateProvince")}
                {field("bankPostalCode", "Postal code")}
                {countryField("bankCountry")}
              </div>
            </fieldset>
            <label
              className="bp-check"
              htmlFor={fieldId("includeIntermediary")}
            >
              <input
                id={fieldId("includeIntermediary")}
                type="checkbox"
                checked={showIntermediary}
                onChange={(event) => {
                  setShowIntermediary(event.target.checked);
                  if (saved) setSaved("");
                  if (saveError) setSaveError(null);
                }}
              />
              Include Intermediary Bank
            </label>
            {showIntermediary ? (
              <fieldset className="bp-profile-group">
                <legend>Intermediary bank</legend>
                <div className="bp-profile-grid">
                  {field("intermediaryName", "Bank name")}
                  {field("intermediaryBeneficiary", "Beneficiary")}
                  {field("intermediaryAccountNum", "Account number")}
                  {accountTypeField("intermediaryAccountType")}
                  {field("intermediaryABA", "Routing number (ABA/ACH)")}
                  {field("intermediaryBIC", "SWIFT/BIC")}
                  {field("intermediaryMemo", "Memo")}
                </div>
                <fieldset className="bp-profile-group">
                  <legend>Intermediary bank address</legend>
                  <div className="bp-profile-grid">
                    {field("intermediaryStreetAddress", "Street address")}
                    {field("intermediaryExtendedAddress", "Address line 2")}
                    {field("intermediaryCity", "City")}
                    {stateField(
                      "intermediaryCountry",
                      "intermediaryStateProvince",
                    )}
                    {field("intermediaryPostalCode", "Postal code")}
                    {countryField("intermediaryCountry")}
                  </div>
                </fieldset>
              </fieldset>
            ) : null}
          </div>
        </details>
        <details className="bp-details" open={hasWallet(form) || undefined}>
          <summary>Crypto wallet (optional)</summary>
          <div className="bp-profile-grid">
            <ProfileSelect
              id={fieldId("walletChainId")}
              label="Network"
              field="walletChainId"
              value={form.walletChainId}
              options={CHAIN_OPTIONS}
              onChange={(_, selected) => changeChain(selected)}
              error={errorFor("walletChainId")}
              placeholder="Select chain"
            />
            <ProfileText
              id={fieldId("walletAddress")}
              label="Wallet address"
              field="walletAddress"
              value={form.walletAddress}
              onChange={change}
              error={errorFor("walletAddress")}
              placeholder="0x..."
            />
          </div>
        </details>
        <div className="bp-row">
          <button
            type="submit"
            className="bp-button"
            data-variant="primary"
            disabled={saving}
            onClick={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            {saving ? "Saving…" : "Save profile"}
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
    </section>
  );
}
