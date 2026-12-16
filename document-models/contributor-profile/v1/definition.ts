/**
 * Version 1 of the Contributor Profile model: one contributor's private
 * legal entity and payment routing details, kept in their private workspace
 * to prefill new invoice drafts (ADR 0016).
 *
 * The shapes mirror the Invoice v2 issuer LegalEntity and PaymentRouting.
 */
import { defineDocumentModel, ph } from "document-model";

export const ProfileAccountType = ph.enum("ProfileAccountType", {
  values: ["CHECKING", "SAVINGS", "TRUST", "WALLET"],
});

export const ContributorProfileLegalEntityId = ph.object(
  "ContributorProfileLegalEntityId",
  {
    fields: {
      taxId: ph.String(),
      corpRegId: ph.String(),
    },
  },
);

export const ContributorProfileAddress = ph.object(
  "ContributorProfileAddress",
  {
    fields: {
      streetAddress: ph.String(),
      extendedAddress: ph.String(),
      city: ph.String(),
      postalCode: ph.String(),
      country: ph.String(),
      stateProvince: ph.String(),
    },
  },
);

export const ContributorProfileContactInfo = ph.object(
  "ContributorProfileContactInfo",
  {
    fields: {
      tel: ph.String(),
      email: ph.String(),
    },
  },
);

export const ContributorProfileIntermediaryBank = ph.object(
  "ContributorProfileIntermediaryBank",
  {
    fields: {
      name: ph.String(),
      address: ph.ref(ContributorProfileAddress),
      ABA: ph.String(),
      BIC: ph.String(),
      SWIFT: ph.String(),
      accountNum: ph.String(),
      accountType: ph.ref(ProfileAccountType),
      beneficiary: ph.String(),
      memo: ph.String(),
    },
  },
);

export const ContributorProfileBank = ph.object("ContributorProfileBank", {
  fields: {
    name: ph.String(),
    address: ph.ref(ContributorProfileAddress),
    ABA: ph.String(),
    BIC: ph.String(),
    SWIFT: ph.String(),
    accountNum: ph.String(),
    accountType: ph.ref(ProfileAccountType),
    beneficiary: ph.String(),
    intermediaryBank: ph.ref(ContributorProfileIntermediaryBank),
    memo: ph.String(),
  },
});

export const ContributorProfileWallet = ph.object("ContributorProfileWallet", {
  fields: {
    rpc: ph.String(),
    chainName: ph.String(),
    chainId: ph.String(),
    address: ph.String(),
  },
});

export const ContributorProfilePaymentRouting = ph.object(
  "ContributorProfilePaymentRouting",
  {
    fields: {
      bank: ph.ref(ContributorProfileBank),
      wallet: ph.ref(ContributorProfileWallet),
    },
  },
);

export const contributorProfileModel = defineDocumentModel({
  id: "billing/contributor-profile",
  name: "Contributor Profile",
  description:
    "One contributor's private legal entity and payment routing details. Prefills new private drafts and never leaves the private workspace except as an invoice the contributor submits.",
  extension: ".bcp",
  version: 1,
  author: {
    name: "billing",
    website: null,
  },
  scopes: {
    global: {
      schema: ph.object("ContributorProfileState", {
        fields: {
          id: ph.ref(ContributorProfileLegalEntityId),
          name: ph.String(),
          address: ph.ref(ContributorProfileAddress),
          contactInfo: ph.ref(ContributorProfileContactInfo),
          country: ph.String(),
          currency: ph.String(),
          paymentRouting: ph.ref(ContributorProfilePaymentRouting),
          updatedAt: ph.DateTime(),
        },
      }),
      initialValue: {
        id: null,
        name: null,
        address: null,
        contactInfo: null,
        country: null,
        currency: null,
        paymentRouting: null,
        updatedAt: null,
      },
    },
  },
});
