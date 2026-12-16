/**
 * "My profile" in the private workspace: one private legal entity and payment
 * routing record, saved as a document and used to prefill new drafts.
 */
import { useEffect, useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import {
  validateContributorProfile,
  type ContributorProfileValues,
  type NormalizedContributorProfile,
  type ProfileIssue,
} from "../../../billing/contributorProfile.js";
import type { ContributorProfileState } from "./contributor-profile-model.js";

interface FormState {
  name: string;
  taxId: string;
  corpRegId: string;
  country: string;
  streetAddress: string;
  extendedAddress: string;
  city: string;
  postalCode: string;
  stateProvince: string;
  addressCountry: string;
  email: string;
  tel: string;
  bankName: string;
  bankBeneficiary: string;
  accountNum: string;
  accountType: string;
  bankABA: string;
  bankBIC: string;
  bankSWIFT: string;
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
  intermediarySWIFT: string;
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
  country: "",
  streetAddress: "",
  extendedAddress: "",
  city: "",
  postalCode: "",
  stateProvince: "",
  addressCountry: "",
  email: "",
  tel: "",
  bankName: "",
  bankBeneficiary: "",
  accountNum: "",
  accountType: "",
  bankABA: "",
  bankBIC: "",
  bankSWIFT: "",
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
  intermediarySWIFT: "",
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

function formFromValues(
  profile: ContributorProfileValues | NormalizedContributorProfile | null,
): FormState {
  if (!profile) return EMPTY_FORM;
  return {
    name: text(profile.name),
    taxId: text(profile.id?.taxId),
    corpRegId: text(profile.id?.corpRegId),
    country: text(profile.country),
    streetAddress: text(profile.address?.streetAddress),
    extendedAddress: text(profile.address?.extendedAddress),
    city: text(profile.address?.city),
    postalCode: text(profile.address?.postalCode),
    stateProvince: text(profile.address?.stateProvince),
    addressCountry: text(profile.address?.country),
    email: text(profile.contactInfo?.email),
    tel: text(profile.contactInfo?.tel),
    bankName: text(profile.paymentRouting?.bank?.name),
    bankBeneficiary: text(profile.paymentRouting?.bank?.beneficiary),
    accountNum: text(profile.paymentRouting?.bank?.accountNum),
    accountType: text(profile.paymentRouting?.bank?.accountType),
    bankABA: text(profile.paymentRouting?.bank?.ABA),
    bankBIC: text(profile.paymentRouting?.bank?.BIC),
    bankSWIFT: text(profile.paymentRouting?.bank?.SWIFT),
    bankMemo: text(profile.paymentRouting?.bank?.memo),
    bankStreetAddress: text(
      profile.paymentRouting?.bank?.address?.streetAddress,
    ),
    bankExtendedAddress: text(
      profile.paymentRouting?.bank?.address?.extendedAddress,
    ),
    bankCity: text(profile.paymentRouting?.bank?.address?.city),
    bankPostalCode: text(profile.paymentRouting?.bank?.address?.postalCode),
    bankStateProvince: text(
      profile.paymentRouting?.bank?.address?.stateProvince,
    ),
    bankCountry: text(profile.paymentRouting?.bank?.address?.country),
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
    intermediaryBIC: text(profile.paymentRouting?.bank?.intermediaryBank?.BIC),
    intermediarySWIFT: text(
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
    intermediaryStateProvince: text(
      profile.paymentRouting?.bank?.intermediaryBank?.address?.stateProvince,
    ),
    intermediaryCountry: text(
      profile.paymentRouting?.bank?.intermediaryBank?.address?.country,
    ),
    walletChainName: text(profile.paymentRouting?.wallet?.chainName),
    walletChainId: text(profile.paymentRouting?.wallet?.chainId),
    walletAddress: text(profile.paymentRouting?.wallet?.address),
    walletRpc: text(profile.paymentRouting?.wallet?.rpc),
  };
}

function optional(value: string): string | null {
  return value === "" ? null : value;
}

function valuesFromForm(form: FormState): ContributorProfileValues {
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
      country: optional(form.addressCountry),
    },
    contactInfo: {
      email: optional(form.email),
      tel: optional(form.tel),
    },
    country: optional(form.country),
    paymentRouting: {
      bank: {
        name: optional(form.bankName),
        beneficiary: optional(form.bankBeneficiary),
        accountNum: optional(form.accountNum),
        accountType: optional(form.accountType),
        ABA: optional(form.bankABA),
        BIC: optional(form.bankBIC),
        SWIFT: optional(form.bankSWIFT),
        memo: optional(form.bankMemo),
        address: {
          streetAddress: optional(form.bankStreetAddress),
          extendedAddress: optional(form.bankExtendedAddress),
          city: optional(form.bankCity),
          postalCode: optional(form.bankPostalCode),
          stateProvince: optional(form.bankStateProvince),
          country: optional(form.bankCountry),
        },
        intermediaryBank: {
          name: optional(form.intermediaryName),
          beneficiary: optional(form.intermediaryBeneficiary),
          accountNum: optional(form.intermediaryAccountNum),
          accountType: optional(form.intermediaryAccountType),
          ABA: optional(form.intermediaryABA),
          BIC: optional(form.intermediaryBIC),
          SWIFT: optional(form.intermediarySWIFT),
          memo: optional(form.intermediaryMemo),
          address: {
            streetAddress: optional(form.intermediaryStreetAddress),
            extendedAddress: optional(form.intermediaryExtendedAddress),
            city: optional(form.intermediaryCity),
            postalCode: optional(form.intermediaryPostalCode),
            stateProvince: optional(form.intermediaryStateProvince),
            country: optional(form.intermediaryCountry),
          },
        },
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
    form.bankSWIFT ||
    form.bankMemo ||
    form.bankStreetAddress ||
    form.bankExtendedAddress ||
    form.bankCity ||
    form.bankPostalCode ||
    form.bankStateProvince ||
    form.bankCountry,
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
    form.intermediarySWIFT ||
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

function ProfileField({
  id,
  label,
  field,
  value,
  onChange,
  error,
  type = "text",
}: {
  id: string;
  label: string;
  field: keyof FormState;
  value: string;
  onChange: (field: keyof FormState, value: string) => void;
  error?: string;
  type?: string;
}) {
  return (
    <div className="bp-field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        className="bp-input"
        type={type}
        value={value}
        autoComplete="off"
        spellCheck={false}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(event) => onChange(field, event.target.value)}
      />
      {error ? (
        <span id={`${id}-error`} className="bp-field-error" role="alert">
          {error}
        </span>
      ) : null}
    </div>
  );
}

function AccountTypeField({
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
  return (
    <div className="bp-field">
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        className="bp-input"
        value={value}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(event) => onChange(field, event.target.value)}
      >
        <option value="">Not set</option>
        <option value="CHECKING">Checking</option>
        <option value="SAVINGS">Savings</option>
        <option value="TRUST">Trust</option>
        <option value="WALLET">Wallet</option>
      </select>
      {error ? (
        <span id={`${id}-error`} className="bp-field-error" role="alert">
          {error}
        </span>
      ) : null}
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
  const [issue, setIssue] = useState<ProfileIssue | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState("");
  const [saveError, setSaveError] = useState<string | null>(null);
  const stampRef = useRef(profile?.updatedAt ?? "");

  useEffect(() => {
    const stamp = profile?.updatedAt ?? "";
    if (stamp === stampRef.current) return;
    stampRef.current = stamp;
    setForm(formFromValues(profile));
  }, [profile]);

  const fieldId = (field: keyof FormState) => `${prefix}-${field}`;
  const errorFor = (field: keyof FormState) =>
    issue?.field === field ? issue.message : undefined;

  function change(field: keyof FormState, value: string) {
    setForm((prev) => ({ ...prev, [field]: value }));
    if (issue?.field === field) setIssue(null);
    if (saved) setSaved("");
    if (saveError) setSaveError(null);
  }

  async function save() {
    setSaved("");
    setSaveError(null);
    const checked = validateContributorProfile(valuesFromForm(form));
    if (!checked.ok) {
      setIssue(checked.issue);
      return;
    }
    setIssue(null);
    setSaving(true);
    try {
      await onSave(checked.value);
      setForm(formFromValues(checked.value));
      setSaved("Profile saved.");
    } catch (error) {
      setSaveError(messageOf(error));
    } finally {
      setSaving(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void save();
  }

  const field = (name: keyof FormState, label: string, type?: string) => (
    <ProfileField
      id={fieldId(name)}
      label={label}
      field={name}
      value={form[name]}
      onChange={change}
      error={errorFor(name)}
      type={type}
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
      <form className="bp-profile-form" onSubmit={submit} noValidate>
        <fieldset className="bp-profile-group">
          <legend>Legal entity</legend>
          <div className="bp-profile-grid">
            {field("name", "Legal entity name")}
            {field("taxId", "Tax ID")}
            {field("corpRegId", "Company registration")}
            {field("country", "Country")}
          </div>
        </fieldset>
        <fieldset className="bp-profile-group">
          <legend>Address</legend>
          <div className="bp-profile-grid">
            {field("streetAddress", "Street address")}
            {field("extendedAddress", "Address line 2")}
            {field("city", "City")}
            {field("postalCode", "Postal code")}
            {field("stateProvince", "State or province")}
            {field("addressCountry", "Address country")}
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
              <AccountTypeField
                id={fieldId("accountType")}
                label="Account type"
                field="accountType"
                value={form.accountType}
                onChange={change}
                error={errorFor("accountType")}
              />
              {field("bankABA", "ABA routing number")}
              {field("bankBIC", "BIC")}
              {field("bankSWIFT", "SWIFT")}
              {field("bankMemo", "Payment reference")}
            </div>
            <fieldset className="bp-profile-group">
              <legend>Bank address</legend>
              <div className="bp-profile-grid">
                {field("bankStreetAddress", "Street address")}
                {field("bankExtendedAddress", "Address line 2")}
                {field("bankCity", "City")}
                {field("bankPostalCode", "Postal code")}
                {field("bankStateProvince", "State or province")}
                {field("bankCountry", "Address country")}
              </div>
            </fieldset>
            <details
              className="bp-details"
              open={hasIntermediary(form) || undefined}
            >
              <summary>Intermediary bank (optional)</summary>
              <div className="bp-profile-form">
                <div className="bp-profile-grid">
                  {field("intermediaryName", "Bank name")}
                  {field("intermediaryBeneficiary", "Beneficiary")}
                  {field("intermediaryAccountNum", "Account number")}
                  <AccountTypeField
                    id={fieldId("intermediaryAccountType")}
                    label="Account type"
                    field="intermediaryAccountType"
                    value={form.intermediaryAccountType}
                    onChange={change}
                    error={errorFor("intermediaryAccountType")}
                  />
                  {field("intermediaryABA", "ABA routing number")}
                  {field("intermediaryBIC", "BIC")}
                  {field("intermediarySWIFT", "SWIFT")}
                  {field("intermediaryMemo", "Payment reference")}
                </div>
                <fieldset className="bp-profile-group">
                  <legend>Intermediary bank address</legend>
                  <div className="bp-profile-grid">
                    {field("intermediaryStreetAddress", "Street address")}
                    {field("intermediaryExtendedAddress", "Address line 2")}
                    {field("intermediaryCity", "City")}
                    {field("intermediaryPostalCode", "Postal code")}
                    {field("intermediaryStateProvince", "State or province")}
                    {field("intermediaryCountry", "Address country")}
                  </div>
                </fieldset>
              </div>
            </details>
          </div>
        </details>
        <details className="bp-details" open={hasWallet(form) || undefined}>
          <summary>Crypto wallet (optional)</summary>
          <div className="bp-profile-grid">
            {field("walletChainName", "Network")}
            {field("walletChainId", "Chain ID")}
            {field("walletAddress", "Wallet address")}
            {field("walletRpc", "RPC URL (optional)")}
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
      </form>
    </section>
  );
}
