import { describe, expect, it } from "vitest";
import {
  ACCOUNT,
  AT,
  actions,
  apply,
  deviceIndex,
  lastOperation,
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
});
