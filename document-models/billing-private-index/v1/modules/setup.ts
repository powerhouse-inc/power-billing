/** Setup: give a new index its account, once. */
import { ph } from "document-model";
import { billingPrivateIndexModel } from "../definition.js";
import { AlreadyInitialized, InvalidInput } from "../errors.js";

const ACCOUNT = /^eip155:[1-9][0-9]*:0x[0-9a-f]{40}$/;

export const InitializeIndexInput = ph.input({
  fields: {
    account: ph.String({ required: true }),
    at: ph.DateTime({ required: true }),
  },
});

export const billingPrivateIndexSetup = billingPrivateIndexModel.module(
  "setup",
  {
    description: "Give a new index its account, once.",
    operations: ({ global }) => ({
      initializeIndex: global({
        description: "Bind the index to one account.",
        input: InitializeIndexInput,
        errors: [AlreadyInitialized, InvalidInput],
        reduce(state, input, { errors }) {
          if (state.account) {
            throw new errors.AlreadyInitialized(
              "ALREADY_INITIALIZED: This index already belongs to an account.",
            );
          }
          if (!ACCOUNT.test(input.account)) {
            throw new errors.InvalidInput(
              "INVALID_INPUT [account]: must be eip155:<chain id>:<lowercase 0x address>.",
            );
          }
          state.account = input.account;
          state.initializedAt = input.at;
        },
      }),
    }),
  },
);
