import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { Role, SubmissionDetail } from "../../../billing/protocol.js";
import { BillingAssistant } from "../components/BillingAssistant.js";
import {
  ALICE,
  BOB,
  makeWorkspace,
  makeDetail,
  mount,
  findByLabel,
  findButton,
} from "../components/test-fixtures.js";
import {
  automatic,
  defaultModel,
  preferences,
  redact,
  turn,
} from "./openrouter.js";
import { billingTools, type AgentContext } from "./tools.js";

function context(roles: Role[] = ["contributor"], detail = makeDetail()) {
  const ws = makeWorkspace();
  ws.me.roles = roles;
  const fake = {
    account: ALICE,
    unsubmitted: new Set(["one"]),
    billing: {
      workspace: ws,
      readWorkspace: vi.fn().mockResolvedValue(ws),
      runCommand: vi.fn().mockResolvedValue({
        ok: true,
        data: { workspace: ws, submission: detail },
      }),
    },
    space: {
      profile: null,
      locations: { one: "device" },
      drafts: [
        {
          header: { id: "one", revision: { global: 1 } },
          state: { global: detail.invoice },
        },
      ],
      saveProfile: vi.fn(),
      create: vi.fn().mockResolvedValue("new-id"),
      editDraft: vi.fn(),
    },
    submit: vi.fn(),
  };
  return fake as unknown as AgentContext;
}
const allow = () => Promise.resolve(true);
const deny = () => Promise.resolve(false);
afterEach(() => vi.unstubAllGlobals());
it("isolates settings by person and removes keys", () => {
  const data = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (k: string) => data.get(k),
      setItem: (k: string, v: string) => data.set(k, v),
      removeItem: (k: string) => data.delete(k),
    },
  });
  const store = preferences("a");
  expect(automatic("a")).toBe(false);
  automatic("a", true);
  expect(automatic("b")).toBe(false);
  expect(automatic("a")).toBe(true);
  expect(store.save({ key: "dummy", model: defaultModel })).toBe(true);
  expect(store.read()?.model).toBe(defaultModel);
  expect(preferences("b").read()).toBeNull();
  store.save(null);
  expect(store.read()).toBeNull();
});
it("redacts nested confidential and bank fields", () => {
  const value = [
    {
      confidentialItems: ["hidden"],
      paymentRouting: { bank: { accountNum: "123" } },
    },
  ];
  expect(redact(value, false)).not.toMatch(/hidden|123/);
  expect(redact({ text: JSON.stringify(value) }, false)).not.toMatch(
    /hidden|123/,
  );
  expect(redact(value, true)).toContain("123");
  expect(redact(value, true)).not.toContain("hidden");
});
it("limits tools to the current role and opt-in", () => {
  expect([...billingTools(context(), false).keys()]).toEqual([
    "workspace",
    "getSubmission",
    "confirmReceipt",
    "reportPaymentIssue",
  ]);
  expect([...billingTools(context(["reviewer"]), true).keys()]).toEqual([
    "workspace",
    "getSubmission",
    "accept",
    "reject",
  ]);
  expect(billingTools(context(["payments"]), true).has("accept")).toBe(false);
  expect(billingTools(context(["admin"]), false).size).toBe(0);
  const former = context([]);
  if (former.billing.workspace) former.billing.workspace.me.former = true;
  expect(billingTools(former, true).has("submit")).toBe(false);
});
const payment = { paymentId: "p" };
const policies = {
  separateApproverAndPayer: true,
  adminRoleChangesNeedAnotherAdmin: true,
};
const cases: [string, object, SubmissionDetail["status"]?, boolean?][] = [
  ["accept", {}, "ISSUED"],
  ["reject", { reason: "fix", final: false }, "ISSUED"],
  ["schedulePayment", { processorRef: "ref" }, "ACCEPTED"],
  ["recordPayment", { ...payment, txRef: "tx" }, "PAYMENTSCHEDULED"],
  ["confirmReceipt", { ...payment, amount: 1 }, "PAYMENTSENT", true],
  ["reportPaymentIssue", { ...payment, issue: "late" }, "PAYMENTSENT"],
  ["payAgain", {}, "PAYMENTISSUE"],
  ["closePayment", { reason: "UNDERPAID" }, "PAYMENTISSUE"],
  ["setPolicies", { revision: 1, policies }],
  ["requestPolicyOff", { turnOff: policies }],
  ["confirmPolicyOff", { requestId: "r" }],
  ["cancelPolicyOff", { requestId: "r" }],
  [
    "saveDirectory",
    { directory: { name: "Org", revision: 1, active: true, members: [] } },
  ],
  [
    "setBillingDetails",
    {
      revision: 1,
      billingDetails: {
        legalName: "Org",
        address: null,
        taxId: null,
        corpRegId: null,
        email: null,
        tel: null,
      },
    },
  ],
];
it.each(cases)(
  "gates %s and sends the exact command",
  async (name, fields, status, owner) => {
    const detail = makeDetail({
      status: status ?? "ISSUED",
      contributor: { name: "member", address: owner ? ALICE : BOB },
    });
    if (name === "payAgain" || name === "closePayment")
      detail.problemActions = [name];
    else if (status) detail.can = [name] as SubmissionDetail["can"];
    const c = context(["contributor", "admin", "reviewer", "payments"], detail);
    const args = status ? { ...fields, submissionId: detail.id } : fields;
    const t = billingTools(c, false).get(name);
    expect(await t?.run(args, deny)).toBe("Declined");
    expect(c.billing.runCommand).not.toHaveBeenCalledWith({
      type: name,
      ...args,
    });
    await t?.run(args, allow);
    expect(c.billing.runCommand).toHaveBeenLastCalledWith({
      type: name,
      ...args,
    });
  },
);
it("reads from the client and only calls private methods after approval", async () => {
  const c = context(["admin", "contributor"]);
  const tools = billingTools(c, true);
  for (const name of [
    "workspace",
    "directoryHistory",
    "getSubmission",
    "privateWorkspace",
    "readDraft",
  ]) {
    expect(
      await tools
        .get(name)
        ?.run(
          name === "readDraft"
            ? { draftId: "one" }
            : name === "getSubmission"
              ? { submissionId: "s" }
              : {},
          deny,
        ),
    ).toBeDefined();
  }
  expect(c.billing.readWorkspace).toHaveBeenCalledOnce();
  for (const [name, args, spy] of [
    [
      "editDraft",
      { draftId: "one", changes: { invoiceNo: "2" } },
      c.space.editDraft,
    ],
    ["createDraft", {}, c.space.create],
    ["editProfile", { name: "Alice" }, c.space.saveProfile],
    ["submit", { draftId: "one" }, c.submit],
  ] as const) {
    const t = tools.get(name);
    await t?.run(args, deny);
    expect(spy).not.toHaveBeenCalled();
    await t?.run(args, allow);
    expect(spy).toHaveBeenCalledOnce();
  }
});
function stream(...parts: unknown[]) {
  return new Response(
    parts
      .map(
        (delta) => "data: " + JSON.stringify({ choices: [{ delta }] }) + "\r\n",
      )
      .join("") + "data: [DONE]\n",
  );
}
function call(name: string) {
  return stream(
    { tool_calls: [{ index: 0, id: "c", function: { name, arguments: "{" } }] },
    { tool_calls: [{ index: 0, function: { arguments: "}" } }] },
  );
}
it("streams a tool round trip with credentials only on OpenRouter requests", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(call("workspace"))
    .mockResolvedValueOnce(stream({ content: "Hi" }, { content: "!" }));
  vi.stubGlobal("fetch", fetch);
  const parts: string[] = [];
  await turn(
    { model: "custom", key: "dummy" },
    [],
    billingTools(context(), false),
    deny,
    false,
    new AbortController().signal,
    (t) => parts.push(t),
  );
  expect(parts.join("")).toBe("Hi!");
  const [url, init] = fetch.mock.calls[1] as [string, RequestInit];
  expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
  expect(init.redirect).toBe("error");
  expect(new Headers(init.headers).has("Authorization")).toBe(true);
  expect(init.body).not.toContain("dummy");
  expect(init.body).toContain('"role":"tool"');
});
it("connects, picks a model, gates writes, refuses unknown tools and handles errors", async () => {
  const c = context();
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response())
    .mockResolvedValueOnce(call("createDraft"))
    .mockResolvedValueOnce(stream({ content: "Declined" }))
    .mockResolvedValueOnce(call("createDraft"))
    .mockResolvedValueOnce(stream({ content: "Created" }))
    .mockResolvedValueOnce(call("unknown"))
    .mockResolvedValueOnce(stream({ content: "No" }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  vi.stubGlobal("fetch", fetch);
  const tree = mount(
    <BillingAssistant
      access={c}
      scopeLabel="Test"
      full={false}
      onClose={() => {}}
      onToggleFull={() => {}}
    />,
  );
  const label = (name: string) => findByLabel(tree, name);
  const click = async (name: string) => {
    await act(async () => {
      (label(name) ?? findButton(tree, name))?.click();
      await new Promise((r) => setTimeout(r, 5));
    });
  };
  const type = (name: string, value: string) =>
    act(() => {
      label(name)?.setInputValue(value);
    });
  expect(label("Model ID")?.value).toBe(defaultModel);
  type("Model ID", "custom");
  type("OpenRouter API key", "dummy");
  await click("Connect");
  expect(tree.container.textContent).toContain("custom");
  await click("Chat settings");
  await click("Private space");
  const send = async () => {
    type("Message Billing agent", "please");
    await click("Send message");
  };
  await send();
  expect(tree.container.textContent).toContain("Allow this change?");
  await click("Decline");
  expect(c.space.create).not.toHaveBeenCalled();
  await click("Auto-approve");
  await send();
  expect(c.space.create).toHaveBeenCalledOnce();
  await send();
  expect(tree.container.textContent).toContain("Refused");
  await send();
  expect(tree.container.textContent).toContain("could not finish");
  fetch.mockResolvedValueOnce(new Response());
  type("OpenRouter API key", "replacement");
  await click("Save changes");
  await click("Chat settings");
  expect(label("Private space")?.checked).toBe(false);
  expect(label("Auto-approve")?.checked).toBe(true);
  expect(tree.container.textContent).not.toContain("Created");
  await click("Remove key");
  expect(label("Private space")).toBeNull();
});

it("separates retained private copies from unsubmitted drafts", async () => {
  const c = context();
  c.unsubmitted = new Set();
  expect(
    await billingTools(c, true).get("privateWorkspace")?.run({}, deny),
  ).toMatchObject({ drafts: [], linkedCopies: [{ draftId: "one" }] });
});
