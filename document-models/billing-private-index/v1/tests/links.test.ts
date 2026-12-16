import { describe, expect, it } from "vitest";
import {
  AT,
  LATER,
  apply,
  deviceIndex,
  lastOperation,
  link,
  utils,
} from "./fixtures.js";

describe("Billing Private Index v1 links", () => {
  it("links a draft to its submission", () => {
    const document = apply(deviceIndex(), link());
    expect(lastOperation(document)?.error).toBeUndefined();
    expect(document.state.global.links).toStrictEqual([
      {
        id: "link-1",
        organizationDriveId: "app-drive",
        draftId: "draft-1",
        submissionId: "sub-1",
        submissionKey: "sub-key-1",
        submittedAt: AT,
        revision: 3,
        recordedAt: AT,
      },
    ]);
  });

  it("replaces the link with a later or equal revision, keeping its id", () => {
    const document = apply(
      deviceIndex(),
      link(),
      link({ id: "link-2", submissionId: "sub-1", revision: 3, at: AT }),
      link({ id: "link-3", submissionId: "sub-2", revision: 4, at: LATER }),
    );
    expect(lastOperation(document)?.error).toBeUndefined();
    expect(document.state.global.links).toHaveLength(1);
    expect(document.state.global.links[0]).toMatchObject({
      id: "link-1",
      submissionId: "sub-2",
      revision: 4,
      recordedAt: LATER,
    });
  });

  it("keeps one link per app drive and draft", () => {
    const document = apply(
      deviceIndex(),
      link(),
      link({ id: "link-2", organizationDriveId: "other-app-drive" }),
      link({ id: "link-3", draftId: "draft-2" }),
    );
    expect(document.state.global.links.map((l) => l.id)).toEqual([
      "link-1",
      "link-2",
      "link-3",
    ]);
  });

  it("refuses an older revision than the linked one", () => {
    const document = apply(
      deviceIndex(),
      link({ revision: 4 }),
      link({ id: "link-2", submissionId: "sub-0", revision: 2 }),
    );
    expect(lastOperation(document)?.errorCode).toBe("OLDER_REVISION");
    expect(lastOperation(document)?.error).toMatch(/^OLDER_REVISION: /);
    expect(document.state.global.links[0].submissionId).toBe("sub-1");
  });

  it("refuses links before the index is initialized", () => {
    const document = apply(utils.createDocument(), link());
    expect(lastOperation(document)?.errorCode).toBe("NOT_INITIALIZED");
    expect(lastOperation(document)?.error).toMatch(/^NOT_INITIALIZED: /);
    expect(document.state.global.links).toEqual([]);
  });

  it.each([
    ["submissionId", { submissionId: " " }],
    ["submissionKey", { submissionKey: "" }],
    ["draftId", { draftId: "" }],
  ] as const)("refuses an empty %s", (field, overrides) => {
    const document = apply(deviceIndex(), link(overrides));
    expect(lastOperation(document)?.errorCode).toBe("INVALID_INPUT");
    expect(lastOperation(document)?.error).toMatch(
      new RegExp(`^INVALID_INPUT \\[${field}\\]: `),
    );
    expect(document.state.global.links).toEqual([]);
  });

  it.each([-1, 1.5])("refuses the revision %s", (revision) => {
    const document = apply(deviceIndex(), link({ revision }));
    expect(lastOperation(document)?.errorCode).toBe("INVALID_INPUT");
    expect(document.state.global.links).toEqual([]);
  });
});
