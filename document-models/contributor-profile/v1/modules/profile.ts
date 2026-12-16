/** Profile: save the contributor's private profile in one operation. */
import { ph } from "document-model";
import { validateContributorProfile } from "../../../../billing/contributorProfile.js";
import { contributorProfileModel, ProfileAccountType } from "../definition.js";
import { errorsOf } from "../errors.js";

const ProfileAddressInput = ph.input("ContributorProfileAddressInput", {
  fields: {
    streetAddress: ph.String(),
    extendedAddress: ph.String(),
    city: ph.String(),
    postalCode: ph.String(),
    country: ph.String(),
    stateProvince: ph.String(),
  },
});

const ProfileLegalEntityIdInput = ph.input(
  "ContributorProfileLegalEntityIdInput",
  {
    fields: {
      taxId: ph.String(),
      corpRegId: ph.String(),
    },
  },
);

const ProfileContactInfoInput = ph.input("ContributorProfileContactInfoInput", {
  fields: {
    tel: ph.String(),
    email: ph.String(),
  },
});

const ProfileIntermediaryBankInput = ph.input(
  "ContributorProfileIntermediaryBankInput",
  {
    fields: {
      name: ph.String(),
      address: ph.ref(ProfileAddressInput),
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

const ProfileBankInput = ph.input("ContributorProfileBankInput", {
  fields: {
    name: ph.String(),
    address: ph.ref(ProfileAddressInput),
    ABA: ph.String(),
    BIC: ph.String(),
    SWIFT: ph.String(),
    accountNum: ph.String(),
    accountType: ph.ref(ProfileAccountType),
    beneficiary: ph.String(),
    intermediaryBank: ph.ref(ProfileIntermediaryBankInput),
    memo: ph.String(),
  },
});

const ProfileWalletInput = ph.input("ContributorProfileWalletInput", {
  fields: {
    rpc: ph.String(),
    chainName: ph.String(),
    chainId: ph.String(),
    address: ph.String(),
  },
});

const ProfilePaymentRoutingInput = ph.input(
  "ContributorProfilePaymentRoutingInput",
  {
    fields: {
      bank: ph.ref(ProfileBankInput),
      wallet: ph.ref(ProfileWalletInput),
    },
  },
);

export const SaveProfileInput = ph.input("SaveProfileInput", {
  fields: {
    id: ph.ref(ProfileLegalEntityIdInput),
    name: ph.String(),
    address: ph.ref(ProfileAddressInput),
    contactInfo: ph.ref(ProfileContactInfoInput),
    country: ph.String(),
    currency: ph.String(),
    paymentRouting: ph.ref(ProfilePaymentRoutingInput),
    at: ph.DateTime({ required: true }),
  },
});

export const contributorProfile = contributorProfileModel.module("profile", {
  description: "Save the contributor's private profile used to prefill drafts.",
  operations: ({ global }) => ({
    saveProfile: global({
      description:
        "Replace the contributor's private legal entity and payment routing details.",
      input: SaveProfileInput,
      errors: errorsOf("InvalidInput"),
      reduce(state, input, { errors }) {
        const checked = validateContributorProfile(input);
        if (!checked.ok) {
          throw new errors.InvalidInput(
            `INVALID_INPUT [${checked.issue.field}]: ${checked.issue.message}`,
          );
        }
        const value = checked.value;
        state.id = value.id;
        state.name = value.name;
        state.address = value.address;
        state.contactInfo = value.contactInfo;
        state.country = value.country;
        state.currency = value.currency;
        state.paymentRouting = value.paymentRouting;
        state.updatedAt = input.at;
      },
    }),
  }),
});
