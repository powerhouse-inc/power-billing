import { BillingPrivateIndexV1 } from "../../index.js";

export const { actions, reducer, utils } = BillingPrivateIndexV1;

export type PrivateIndexDocument = ReturnType<typeof utils.createDocument>;

export const ACCOUNT = "eip155:1:0x1111111111111111111111111111111111111111";
export const AT = "2026-12-15T12:00:00.000Z";
export const LATER = "2026-12-15T13:00:00.000Z";

export function apply(
  document: PrivateIndexDocument,
  ...list: Parameters<typeof reducer>[1][]
): PrivateIndexDocument {
  return list.reduce((doc, action) => reducer(doc, action), document);
}

export function lastOperation(document: PrivateIndexDocument) {
  return document.operations.global.at(-1);
}

export function deviceIndex(): PrivateIndexDocument {
  return apply(
    utils.createDocument(),
    actions.initializeIndex({ account: ACCOUNT, at: AT }),
  );
}

export const PERSONAL = {
  driveId: "personal-drive",
  name: "Alice private billing",
  url: "https://alice.example/d/personal-drive",
  origin: "https://alice.example",
  graphqlEndpoint: "https://alice.example/graphql",
  confirmedAt: AT,
};

export function link(
  overrides: Partial<Parameters<typeof actions.recordSubmission>[0]> = {},
) {
  return actions.recordSubmission({
    id: "link-1",
    organizationDriveId: "app-drive",
    draftId: "draft-1",
    submissionId: "sub-1",
    submissionKey: "sub-key-1",
    submittedAt: AT,
    revision: 3,
    at: AT,
    ...overrides,
  });
}
