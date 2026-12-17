import { describe, expect, it } from "vitest";
import {
  ACCOUNT,
  AT,
  actions,
  apply,
  deviceIndex,
  lastOperation,
  link,
  utils,
} from "./fixtures.js";

describe("Billing Private Index v1 documents (ADR 0021)", () => {
  it("starts a new index with no drafts and no profiles", () => {
    expect(utils.createDocument().state.global).toMatchObject({
      draftIds: [],
      profileIds: [],
    });
  });

  it("records drafts and profiles once each, in order", () => {
    const document = apply(
      deviceIndex(),
      actions.recordDraft({ draftId: "draft-1", at: AT }),
      actions.recordDraft({ draftId: "draft-2", at: AT }),
      actions.recordDraft({ draftId: "draft-1", at: AT }),
      actions.recordProfile({ profileId: "profile-1", at: AT }),
      actions.recordProfile({ profileId: "profile-1", at: AT }),
    );
    expect(lastOperation(document)?.error).toBeUndefined();
    expect(document.state.global.draftIds).toEqual(["draft-1", "draft-2"]);
    expect(document.state.global.profileIds).toEqual(["profile-1"]);
  });

  it("keeps working on an index made before the lists existed", () => {
    const old = deviceIndex();
    const {
      draftIds: _drafts,
      profileIds: _profiles,
      ...before
    } = old.state.global;
    const document = apply(
      { ...old, state: { ...old.state, global: before } } as typeof old,
      actions.recordDraft({ draftId: "draft-1", at: AT }),
      actions.recordProfile({ profileId: "profile-1", at: AT }),
    );
    expect(lastOperation(document)?.error).toBeUndefined();
    expect(document.state.global.draftIds).toEqual(["draft-1"]);
    expect(document.state.global.profileIds).toEqual(["profile-1"]);
    expect(document.state.global.account).toBe(ACCOUNT);
  });

  it("refuses to record into an index that has no account", () => {
    const draft = apply(
      utils.createDocument(),
      actions.recordDraft({ draftId: "draft-1", at: AT }),
    );
    expect(lastOperation(draft)?.error).toMatch(/^NOT_INITIALIZED/);
    const profile = apply(
      utils.createDocument(),
      actions.recordProfile({ profileId: "profile-1", at: AT }),
    );
    expect(lastOperation(profile)?.error).toMatch(/^NOT_INITIALIZED/);
    expect(profile.state.global.profileIds).toEqual([]);
  });

  it("refuses a blank id", () => {
    const document = apply(
      deviceIndex(),
      actions.recordDraft({ draftId: " ", at: AT }),
    );
    expect(lastOperation(document)?.error).toMatch(
      /^INVALID_INPUT \[draftId\]/,
    );
    const profile = apply(
      deviceIndex(),
      actions.recordProfile({ profileId: " ", at: AT }),
    );
    expect(lastOperation(profile)?.error).toMatch(
      /^INVALID_INPUT \[profileId\]/,
    );
  });

  describe("forgetDraft (ticket 41)", () => {
    it("forgets the draft's id and its links, and nothing else", () => {
      const document = apply(
        deviceIndex(),
        actions.recordDraft({ draftId: "draft-1", at: AT }),
        actions.recordDraft({ draftId: "draft-2", at: AT }),
        actions.recordProfile({ profileId: "profile-1", at: AT }),
        link(),
        link({ id: "link-2", organizationDriveId: "other-drive" }),
        link({ id: "link-3", draftId: "draft-2", submissionId: "sub-2" }),
        actions.forgetDraft({ draftId: "draft-1", at: AT }),
      );
      expect(lastOperation(document)?.error).toBeUndefined();
      expect(document.state.global.draftIds).toEqual(["draft-2"]);
      expect(document.state.global.profileIds).toEqual(["profile-1"]);
      expect(document.state.global.links.map((l) => l.id)).toEqual(["link-3"]);
      expect(document.state.global.account).toBe(ACCOUNT);
    });

    it("can run again, and on an id it never had, without an error", () => {
      const once = apply(
        deviceIndex(),
        actions.recordDraft({ draftId: "draft-1", at: AT }),
        actions.forgetDraft({ draftId: "draft-1", at: AT }),
      );
      const twice = apply(
        once,
        actions.forgetDraft({ draftId: "draft-1", at: AT }),
        actions.forgetDraft({ draftId: "never-there", at: AT }),
      );
      expect(lastOperation(twice)?.error).toBeUndefined();
      expect(twice.state.global).toEqual(once.state.global);
    });

    it("forgets only the links of a personal draft, which has no listed id", () => {
      const document = apply(
        deviceIndex(),
        actions.recordDraft({ draftId: "device-draft", at: AT }),
        link({ draftId: "personal-draft" }),
        actions.forgetDraft({ draftId: "personal-draft", at: AT }),
      );
      expect(lastOperation(document)?.error).toBeUndefined();
      expect(document.state.global.draftIds).toEqual(["device-draft"]);
      expect(document.state.global.links).toEqual([]);
    });

    it("keeps working on an index made before the lists existed", () => {
      const old = deviceIndex();
      const { draftIds: _drafts, ...before } = old.state.global;
      const document = apply(
        { ...old, state: { ...old.state, global: before } } as typeof old,
        actions.forgetDraft({ draftId: "draft-1", at: AT }),
      );
      expect(lastOperation(document)?.error).toBeUndefined();
      expect(document.state.global.draftIds).toBeUndefined();
    });

    it("refuses an index that has no account", () => {
      const document = apply(
        utils.createDocument(),
        actions.forgetDraft({ draftId: "draft-1", at: AT }),
      );
      expect(lastOperation(document)?.error).toMatch(/^NOT_INITIALIZED/);
    });

    it("refuses a blank id", () => {
      const document = apply(
        deviceIndex(),
        actions.recordDraft({ draftId: "draft-1", at: AT }),
        actions.forgetDraft({ draftId: " ", at: AT }),
      );
      expect(lastOperation(document)?.error).toMatch(
        /^INVALID_INPUT \[draftId\]/,
      );
      expect(document.state.global.draftIds).toEqual(["draft-1"]);
    });
  });
});
